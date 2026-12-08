import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { db } from '../db.ts';

export class GeminiServiceError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

function buildLiveDatabaseSnapshot(): string {
  const inventory = db.prepare(`
    SELECT p.sku, p.name, c.name AS category, p.unit, p.current_quantity, p.reorder_point,
           p.safety_stock, p.target_stock_level, p.avg_daily_consumption, p.unit_cost,
           p.lead_time_days, s.company_name AS preferred_supplier
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id
    WHERE p.is_active = 1
    ORDER BY (p.current_quantity <= p.reorder_point) DESC, p.current_quantity ASC
  `).all();

  const outOfStock = (inventory as Array<{ current_quantity: number; name: string; sku: string }>).filter(
    (i) => i.current_quantity <= 0
  );
  const lowStock = (inventory as Array<{ current_quantity: number; reorder_point: number; name: string; sku: string }>).filter(
    (i) => i.current_quantity > 0 && i.current_quantity <= i.reorder_point
  );

  const pendingProposals = db.prepare(`
    SELECT pr.request_number, p.name AS material, p.sku, pr.requested_qty, pr.status, pr.priority,
           sq.quotation_number, s.company_name AS supplier, sq.unit_price, sq.total_price, sq.delivery_lead_days
    FROM purchase_requests pr
    JOIN products p ON p.id = pr.product_id
    LEFT JOIN supplier_quotations sq ON sq.purchase_request_id = pr.id AND sq.is_selected = 1
    LEFT JOIN suppliers s ON s.id = sq.supplier_id
    WHERE pr.status IN ('DETECTED', 'RFQ_SENT', 'QUOTED', 'PROPOSAL_PENDING', 'MODIFICATION_REQUESTED')
  `).all();

  const lowestQuotes = db.prepare(`
    SELECT p.name AS material, s.company_name AS supplier, sq.quotation_number,
           sq.unit_price, sq.total_price, sq.delivery_lead_days, sq.is_selected
    FROM supplier_quotations sq
    JOIN products p ON p.id = sq.product_id
    JOIN suppliers s ON s.id = sq.supplier_id
    ORDER BY p.name ASC, sq.unit_price ASC
  `).all();

  const topConsumed30d = db.prepare(`
    SELECT p.sku, p.name, p.unit, SUM(st.quantity) AS consumed_30d
    FROM stock_transactions st
    JOIN products p ON p.id = st.product_id
    WHERE st.transaction_type = 'STOCK_OUT'
      AND st.created_at >= datetime('now', '-30 days')
    GROUP BY p.id
    ORDER BY consumed_30d DESC
    LIMIT 8
  `).all();

  const expiringBatches = db.prepare(`
    SELECT p.sku, p.name, ib.batch_number, ib.remaining_quantity, p.unit, ib.expiry_date
    FROM inventory_batches ib
    JOIN products p ON p.id = ib.product_id
    WHERE ib.status = 'ACTIVE' AND ib.remaining_quantity > 0 AND ib.expiry_date IS NOT NULL
    ORDER BY ib.expiry_date ASC
    LIMIT 10
  `).all();

  const recentWastage = db.prepare(`
    SELECT p.name AS material, w.wastage_type, w.quantity, p.unit, w.total_cost, w.reason, w.created_at
    FROM wastage_records w
    JOIN products p ON p.id = w.product_id
    ORDER BY w.created_at DESC
    LIMIT 10
  `).all();

  const poSummary = db.prepare(`
    SELECT po.po_number, s.company_name AS supplier, po.grand_total, po.delivery_status,
           po.expected_delivery_date, u.full_name AS approved_by_manager
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN users u ON u.id = po.approved_by
    ORDER BY po.created_at DESC
    LIMIT 10
  `).all();

  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    outOfStockCount: outOfStock.length,
    lowStockCount: lowStock.length,
    inventoryItems: inventory,
    activeProcurementAndProposals: pendingProposals,
    supplierQuotations: lowestQuotes,
    topConsumedLast30Days: topConsumed30d,
    batchesWithExpiry: expiringBatches,
    recentWastageRecords: recentWastage,
    purchaseOrders: poSummary,
  });
}

function parseUpstreamGeminiError(err: unknown): { statusCode: number; message: string; isTransient: boolean } {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const errObj = err as { status?: number; code?: number } | null;
  let code = Number(errObj?.status || errObj?.code || 500);
  let status = '';
  let msg = raw;

  try {
    const parsed = JSON.parse(raw) as { error?: { code?: number; message?: string; status?: string } };
    if (parsed?.error) {
      code = Number(parsed.error.code || code || 500);
      status = String(parsed.error.status || '');
      msg = String(parsed.error.message || raw);
    }
  } catch {
    if (raw.includes('503') || raw.includes('UNAVAILABLE')) code = 503;
    else if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) code = 429;
    else if (raw.includes('403') || raw.includes('PERMISSION_DENIED')) code = 403;
    else if (raw.includes('API_KEY_INVALID') || raw.includes('400')) code = 400;
  }

  if (code === 503 || status === 'UNAVAILABLE') {
    return {
      statusCode: 503,
      message: 'The Gemini model is temporarily busy due to high demand. Please retry your question in a few seconds.',
      isTransient: true,
    };
  }
  if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
    return {
      statusCode: 429,
      message: 'Gemini API rate limit or quota reached. Please wait a moment or check your billing/API key in Settings > Secrets.',
      isTransient: true,
    };
  }
  if (code === 403 || code === 400 || status === 'PERMISSION_DENIED') {
    return {
      statusCode: code,
      message: 'Gemini API key rejected or missing permissions. Please verify GEMINI_API_KEY in Settings > Secrets.',
      isTransient: false,
    };
  }

  return { statusCode: code >= 400 && code < 600 ? code : 500, message: msg, isTransient: code >= 500 };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function askGeminiInventoryAssistant(params: {
  question: string;
  userRole: string;
  userName: string;
}): Promise<{ answer: string; model: string }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiServiceError(
      'GEMINI_API_KEY is not configured in Settings > Secrets. Please configure your Gemini API key to enable the AI Assistant.',
      400
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const liveFacts = buildLiveDatabaseSnapshot();

  const systemInstruction = `You are the SmartStock AI Industrial Inventory & Procurement Analyst.
You are answering a question from ${params.userName} (Role: ${params.userRole}).

STRICT RULES:
1. Base EVERY number, SKU, supplier name, quotation price, expiry date, and stock status strictly on the LIVE DATABASE SNAPSHOT provided below. Never fabricate figures.
2. If the user enters only a material name or SKU (such as "Plastic Granules (HDPE Grade)"), provide a clear operational breakdown for that material: current stock, reorder point, stock status, preferred supplier, active RFQs/quotations/proposals/POs, 30-day consumption, and recommended next workflow step.
3. You are strictly READ-ONLY. You cannot modify stock, approve purchase proposals, or issue purchase orders. If the user asks you to approve a PO or adjust stock, explain clearly that financial approvals and stock mutations must be executed through the authenticated application workflows (Approvals & POs or Inventory & Stock) with role authorization.
4. Keep answers clear, structured, concise, and actionable for manufacturing operations. Use exact units (kg, liters, sheets, units) and currency ($).`;

  const contents = `LIVE DATABASE SNAPSHOT:\n${liveFacts}\n\nUSER QUERY:\n${params.question}`;

  const attempts: Array<{ model: string; thinkingLevel?: ThinkingLevel; delayMs: number }> = [
    { model: 'gemini-4-hydrogen', delayMs: 0 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 650 },
    { model: 'gemini-3.1-flash-lite', delayMs: 900 },
  ];

  let lastParsed: { statusCode: number; message: string; isTransient: boolean } | null = null;

  for (const attempt of attempts) {
    if (attempt.delayMs > 0) {
      await sleep(attempt.delayMs + Math.floor(Math.random() * 200));
    }
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents,
        config: {
          systemInstruction,
          ...(attempt.thinkingLevel ? { thinkingConfig: { thinkingLevel: attempt.thinkingLevel } } : {}),
        },
      });

      let directText = '';
      try {
        directText = (response.text ?? '').trim();
      } catch {
        directText = '';
      }

      const parts = response.candidates?.[0]?.content?.parts ?? [];
      const nonThoughtText = parts
        .map((p) => ('text' in p && typeof p.text === 'string' && !('thought' in p && p.thought) ? p.text : ''))
        .join('')
        .trim();

      const answer = directText || nonThoughtText;
      if (!answer) {
        const finishReason = response.candidates?.[0]?.finishReason || 'UNKNOWN';
        const blockReason = response.promptFeedback?.blockReason || 'NONE';
        console.warn(
          `Empty Gemini response: model=${attempt.model} finishReason=${finishReason} blockReason=${blockReason} parts=${parts.length}`
        );
        lastParsed = {
          statusCode: 503,
          message: `The AI model (${attempt.model}) returned an empty response (${finishReason}). Please try rephrasing or retrying.`,
          isTransient: true,
        };
        continue;
      }

      return {
        answer,
        model: attempt.model,
      };
    } catch (err) {
      const parsed = parseUpstreamGeminiError(err);
      lastParsed = parsed;
      if (!parsed.isTransient) {
        throw new GeminiServiceError(parsed.message, parsed.statusCode);
      }
    }
  }

  throw new GeminiServiceError(
    lastParsed?.message || 'Gemini AI service is temporarily unavailable. Please try again shortly.',
    lastParsed?.statusCode || 503
  );
}
