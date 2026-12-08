import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.ts';
import { requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import { recordStockMovement } from '../services/procurement.ts';
import { generateProductForecast } from '../services/forecasting.ts';
import { askGeminiInventoryAssistant, GeminiServiceError } from '../services/gemini.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { cleanString, parsePositiveInt, parsePositiveNumber } from '../validation.ts';

export const analyticsRouter = Router();

const aiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  message: 'AI Analyst query rate limit reached. Please wait a few seconds before sending another question.',
});

analyticsRouter.get('/forecasting/:productId', requireAuth, (req: AuthRequest, res: Response) => {
  try {
    const productId = parsePositiveInt(req.params.productId, 'productId');
    const forecast = generateProductForecast(productId);
    res.json(forecast);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Forecast generation failed.' });
  }
});

analyticsRouter.get('/wastage', requireAuth, (_req: AuthRequest, res: Response) => {
  const records = db.prepare(`
    SELECT w.*, p.sku, p.name AS product_name, p.unit, u.full_name AS reported_by_name
    FROM wastage_records w
    JOIN products p ON p.id = w.product_id
    LEFT JOIN users u ON u.id = w.reported_by
    ORDER BY w.created_at DESC
  `).all();

  const expiringBatches = db.prepare(`
    SELECT ib.*, p.sku, p.name AS product_name, p.unit,
           CAST(julianday(ib.expiry_date) - julianday('now') AS INTEGER) AS days_until_expiry
    FROM inventory_batches ib
    JOIN products p ON p.id = ib.product_id
    WHERE ib.status = 'ACTIVE' AND ib.remaining_quantity > 0 AND ib.expiry_date IS NOT NULL
    ORDER BY ib.expiry_date ASC
  `).all();

  const summary = db.prepare(`
    SELECT wastage_type, COUNT(*) AS incidents, COALESCE(SUM(quantity), 0) AS total_qty, COALESCE(SUM(total_cost), 0) AS total_cost
    FROM wastage_records
    GROUP BY wastage_type
  `).all();

  res.json({ records, expiringBatches, summary });
});

analyticsRouter.post('/wastage', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
  try {
    const { product_id, wastage_type, quantity, reason, deduct_from_stock } = req.body as {
      product_id?: number;
      wastage_type?: 'DAMAGED' | 'EXPIRED' | 'UNUSED' | 'DISCARDED';
      quantity?: number;
      reason?: string;
      deduct_from_stock?: boolean;
    };

    const prodId = parsePositiveInt(product_id, 'product_id');
    if (!wastage_type || !['DAMAGED', 'EXPIRED', 'UNUSED', 'DISCARDED'].includes(wastage_type)) {
      res.status(400).json({ error: 'Valid product_id and wastage_type are required.' });
      return;
    }

    const qty = parsePositiveNumber(quantity, 'quantity');
    const cleanReason = cleanString(reason, 300);

    if (deduct_from_stock !== false) {
      const result = recordStockMovement({
        productId: prodId,
        transactionType: 'STOCK_OUT',
        subType: wastage_type,
        quantity: qty,
        reason: cleanReason || `${wastage_type} reported`,
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
      });
      res.status(201).json({ ok: true, result });
      return;
    }

    const prod = db.prepare('SELECT id, unit_cost FROM products WHERE id = ?').get(prodId) as { id: number; unit_cost: number } | undefined;
    if (!prod) {
      res.status(404).json({ error: 'Material not found.' });
      return;
    }

    const totalCost = Number((qty * prod.unit_cost).toFixed(2));
    db.prepare(`
      INSERT INTO wastage_records (product_id, wastage_type, quantity, unit_cost, total_cost, reason, reported_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(prod.id, wastage_type, qty, prod.unit_cost, totalCost, cleanReason, req.user!.id);

    res.status(201).json({ ok: true, totalCost });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to log wastage.' });
  }
});

analyticsRouter.post('/ai/ask', requireAuth, aiRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const { question } = req.body as { question?: string };
    const cleanQuestion = cleanString(question, 1000);
    if (cleanQuestion.length < 2) {
      res.status(400).json({ error: 'Please enter a valid inventory or procurement question.' });
      return;
    }

    const result = await askGeminiInventoryAssistant({
      question: cleanQuestion,
      userRole: req.user!.role,
      userName: req.user!.full_name,
    });

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'AI_ASSISTANT_QUERY',
      entityType: 'GEMINI_AI',
      details: { questionLength: cleanQuestion.length },
    });

    res.json(result);
  } catch (err) {
    console.error('Gemini AI error:', err);
    const statusCode = err instanceof GeminiServiceError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Gemini AI query failed.' });
  }
});
