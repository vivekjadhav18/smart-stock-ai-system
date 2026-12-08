import { db, runInTransaction } from '../db.ts';
import { logAudit } from '../auth.ts';
import { escapeHtml } from '../validation.ts';
import { sendSupplierEmail } from './email.ts';

export type StockStatus = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'SUFFICIENT_STOCK';

export interface ProductRow {
  id: number;
  sku: string;
  name: string;
  category_id: number;
  description: string;
  unit: string;
  current_quantity: number;
  min_stock_level: number;
  target_stock_level: number;
  safety_stock: number;
  reorder_point: number;
  avg_daily_consumption: number;
  preferred_supplier_id: number | null;
  unit_cost: number;
  lead_time_days: number;
  is_perishable: number;
  is_active: number;
}

const ACTIVE_PR_STATUSES = [
  'DETECTED',
  'RFQ_SENT',
  'QUOTED',
  'PROPOSAL_PENDING',
  'MODIFICATION_REQUESTED',
  'APPROVED',
  'PO_ISSUED',
];

function generateCode(prefix: string): string {
  const now = new Date();
  const y = now.getFullYear();
  const rand = Math.floor(1000 + Math.random() * 9000);
  const ts = String(Date.now()).slice(-4);
  return `${prefix}-${y}-${ts}${rand}`;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function calculateReorderPoint(avgDailyConsumption: number, leadTimeDays: number, safetyStock: number): number {
  return Math.ceil(avgDailyConsumption * leadTimeDays + safetyStock);
}

export function getStockStatus(currentQty: number, reorderPoint: number): StockStatus {
  if (currentQty <= 0) return 'OUT_OF_STOCK';
  if (currentQty <= reorderPoint) return 'LOW_STOCK';
  return 'SUFFICIENT_STOCK';
}

export function getConfirmedIncomingStock(productId: number): number {
  const row = db.prepare(`
    SELECT COALESCE(SUM(MAX(0, poi.ordered_qty - poi.received_qty)), 0) AS incoming
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.purchase_order_id
    WHERE poi.product_id = ?
      AND po.delivery_status NOT IN ('FULLY_RECEIVED', 'CANCELLED')
  `).get(productId) as { incoming: number } | undefined;
  return Number(row?.incoming || 0);
}

export function calculateRecommendedQty(product: ProductRow): {
  confirmedIncoming: number;
  recommendedQty: number;
} {
  const confirmedIncoming = getConfirmedIncomingStock(product.id);
  const raw = product.target_stock_level - product.current_quantity - confirmedIncoming;
  return {
    confirmedIncoming,
    recommendedQty: Math.max(0, Math.ceil(raw)),
  };
}

export function getConfirmedIncomingMap(): Map<number, number> {
  const rows = db.prepare(`
    SELECT poi.product_id, COALESCE(SUM(MAX(0, poi.ordered_qty - poi.received_qty)), 0) AS incoming
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.purchase_order_id
    WHERE po.delivery_status NOT IN ('FULLY_RECEIVED', 'CANCELLED')
    GROUP BY poi.product_id
  `).all() as Array<{ product_id: number; incoming: number }>;

  const map = new Map<number, number>();
  for (const r of rows) {
    map.set(r.product_id, Number(r.incoming || 0));
  }
  return map;
}

export function getActivePurchaseRequest(productId: number): { id: number; request_number: string; status: string } | undefined {
  const placeholders = ACTIVE_PR_STATUSES.map(() => '?').join(', ');
  return db.prepare(`
    SELECT id, request_number, status
    FROM purchase_requests
    WHERE product_id = ? AND status IN (${placeholders})
    ORDER BY id DESC
    LIMIT 1
  `).get(productId, ...ACTIVE_PR_STATUSES) as { id: number; request_number: string; status: string } | undefined;
}

export function getActivePurchaseRequestMap(): Map<number, { id: number; request_number: string; status: string }> {
  const placeholders = ACTIVE_PR_STATUSES.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT id, product_id, request_number, status
    FROM purchase_requests
    WHERE status IN (${placeholders})
    ORDER BY id DESC
  `).all(...ACTIVE_PR_STATUSES) as Array<{ id: number; product_id: number; request_number: string; status: string }>;

  const map = new Map<number, { id: number; request_number: string; status: string }>();
  for (const r of rows) {
    if (!map.has(r.product_id)) {
      map.set(r.product_id, { id: r.id, request_number: r.request_number, status: r.status });
    }
  }
  return map;
}

export function evaluateStockMonitoringForProduct(
  productId: number,
  actorUserId: number | null,
  autoDispatchRfq = true
): {
  status: StockStatus;
  createdRequestId: number | null;
  existingActiveRequest: string | null;
  alertsCreated: string[];
} {
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId) as ProductRow | undefined;
  if (!product) {
    throw new Error('Active inventory item not found.');
  }

  const rop = calculateReorderPoint(product.avg_daily_consumption, product.lead_time_days, product.safety_stock);
  if (rop !== product.reorder_point) {
    db.prepare('UPDATE products SET reorder_point = ?, updated_at = datetime(\'now\') WHERE id = ?').run(rop, product.id);
    product.reorder_point = rop;
  }

  const status = getStockStatus(product.current_quantity, rop);
  const alertsCreated: string[] = [];

  if (status === 'OUT_OF_STOCK') {
    db.prepare(`
      INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
      VALUES ('Inventory Manager', ?, ?, 'CRITICAL', 'product', ?)
    `).run(
      `Out of Stock: ${product.name}`,
      `${product.sku} reached 0 ${product.unit}. Immediate procurement required.`,
      product.id
    );
    alertsCreated.push('OUT_OF_STOCK');
  } else if (product.current_quantity < product.safety_stock) {
    db.prepare(`
      INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
      VALUES ('Inventory Manager', ?, ?, 'CRITICAL', 'product', ?)
    `).run(
      `Below Safety Stock: ${product.name}`,
      `${product.sku} is at ${product.current_quantity} ${product.unit}, below safety threshold (${product.safety_stock} ${product.unit}).`,
      product.id
    );
    alertsCreated.push('BELOW_SAFETY_STOCK');
  } else if (status === 'LOW_STOCK') {
    db.prepare(`
      INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
      VALUES ('Inventory Manager', ?, ?, 'WARNING', 'product', ?)
    `).run(
      `Low Stock Reorder Triggered: ${product.name}`,
      `${product.sku} is at ${product.current_quantity} ${product.unit} (Reorder Point: ${rop} ${product.unit}).`,
      product.id
    );
    alertsCreated.push('REORDER_POINT_REACHED');
  }

  if (status === 'SUFFICIENT_STOCK') {
    return { status, createdRequestId: null, existingActiveRequest: null, alertsCreated };
  }

  // Duplicate procurement prevention
  const existing = getActivePurchaseRequest(product.id);
  if (existing) {
    return {
      status,
      createdRequestId: null,
      existingActiveRequest: existing.request_number,
      alertsCreated,
    };
  }

  const { recommendedQty } = calculateRecommendedQty(product);
  const orderQty = recommendedQty > 0 ? recommendedQty : Math.max(1, Math.ceil(product.target_stock_level - product.current_quantity));
  const priority = status === 'OUT_OF_STOCK' || product.current_quantity < product.safety_stock ? 'CRITICAL' : 'HIGH';
  const reqNumber = generateCode('PR');

  const prId = Number(
    db.prepare(`
      INSERT INTO purchase_requests (
        request_number, product_id, requested_qty, current_stock_snapshot,
        reorder_point_snapshot, recommended_qty, priority, status, trigger_source, justification, requested_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DETECTED', 'AUTO_MONITOR', ?, ?)
    `).run(
      reqNumber,
      product.id,
      orderQty,
      product.current_quantity,
      rop,
      orderQty,
      priority,
      `Automated stock monitoring triggered at ${product.current_quantity} ${product.unit} (Reorder Point: ${rop} ${product.unit}).`,
      actorUserId
    ).lastInsertRowid
  );

  // If preferred supplier exists and autoDispatchRfq is enabled, prepare RFQ immediately (note: email sending is async outside sync transaction)
  if (autoDispatchRfq && product.preferred_supplier_id) {
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(product.preferred_supplier_id) as {
      id: number;
      company_name: string;
      email: string;
    } | undefined;

    if (sup) {
      const rfqNum = generateCode('RFQ');
      const requestedDate = addDaysIso(product.lead_time_days);
      db.prepare(`
        INSERT INTO rfqs (
          rfq_number, purchase_request_id, supplier_id, product_id, required_qty,
          material_spec, requested_delivery_date, email_recipient, email_status, response_status, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_MANUAL', 'AWAITING', datetime('now'))
      `).run(
        rfqNum,
        prId,
        sup.id,
        product.id,
        orderQty,
        product.description || product.name,
        requestedDate,
        sup.email,
        
      );
      db.prepare(`UPDATE purchase_requests SET status = 'RFQ_SENT', updated_at = datetime('now') WHERE id = ?`).run(prId);
    }
  }

  return {
    status,
    createdRequestId: prId,
    existingActiveRequest: null,
    alertsCreated,
  };
}

export function recordStockMovement(params: {
  productId: number;
  transactionType: 'STOCK_IN' | 'STOCK_OUT';
  subType: string;
  quantity: number;
  reason: string;
  referenceId?: string;
  batchNumber?: string;
  expiryDate?: string | null;
  allowNegativeOverride?: boolean;
  userId: number;
  userEmail: string;
  userRole: string;
}): {
  transactionCode: string;
  previousStock: number;
  resultingStock: number;
  monitoring: ReturnType<typeof evaluateStockMonitoringForProduct>;
} {
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
    throw new Error('Transaction quantity must be greater than zero.');
  }

  return runInTransaction(() => {
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(params.productId) as ProductRow | undefined;
    if (!product) {
      throw new Error('Active material not found.');
    }

    const prevStock = Number(product.current_quantity);
    let nextStock = prevStock;
    if (params.transactionType === 'STOCK_IN') {
      nextStock = Number((prevStock + params.quantity).toFixed(4));
    } else {
      nextStock = Number((prevStock - params.quantity).toFixed(4));
      if (nextStock < 0 && !params.allowNegativeOverride) {
        throw new Error(`Insufficient stock: cannot deduct ${params.quantity} ${product.unit} from ${prevStock} ${product.unit} available.`);
      }
      if (nextStock < 0) nextStock = 0;
    }

    let batchId: number | null = null;
    if (params.transactionType === 'STOCK_IN') {
      const bNum = params.batchNumber?.trim() || generateCode('BCH');
      const existingBatch = db.prepare('SELECT id, quantity, remaining_quantity FROM inventory_batches WHERE product_id = ? AND batch_number = ?')
        .get(product.id, bNum) as { id: number; quantity: number; remaining_quantity: number } | undefined;
      if (existingBatch) {
        db.prepare('UPDATE inventory_batches SET quantity = quantity + ?, remaining_quantity = remaining_quantity + ?, status = \'ACTIVE\' WHERE id = ?')
          .run(params.quantity, params.quantity, existingBatch.id);
        batchId = existingBatch.id;
      } else {
        batchId = Number(
          db.prepare(`
            INSERT INTO inventory_batches (product_id, batch_number, quantity, remaining_quantity, unit_cost, received_date, expiry_date, status)
            VALUES (?, ?, ?, ?, ?, date('now'), ?, 'ACTIVE')
          `).run(product.id, bNum, params.quantity, params.quantity, product.unit_cost, params.expiryDate || null).lastInsertRowid
        );
      }
    } else {
      // FEFO/FIFO batch deduction: earliest expiry first (non-null expiry first), then oldest received date
      let remainingToDeduct = params.quantity;
      const activeBatches = db.prepare(`
        SELECT id, remaining_quantity
        FROM inventory_batches
        WHERE product_id = ? AND status = 'ACTIVE' AND remaining_quantity > 0
        ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, received_date ASC, id ASC
      `).all(product.id) as Array<{ id: number; remaining_quantity: number }>;

      for (const batch of activeBatches) {
        if (remainingToDeduct <= 0) break;
        if (!batchId) batchId = batch.id;
        const deduct = Math.min(remainingToDeduct, batch.remaining_quantity);
        const newRem = Number((batch.remaining_quantity - deduct).toFixed(4));
        const newStatus = newRem <= 0 ? 'DEPLETED' : 'ACTIVE';
        db.prepare('UPDATE inventory_batches SET remaining_quantity = ?, status = ? WHERE id = ?')
          .run(newRem, newStatus, batch.id);
        remainingToDeduct = Number((remainingToDeduct - deduct).toFixed(4));
      }

      // If damaged or discarded, also log in wastage_records
      if (['DAMAGED', 'EXPIRED', 'DISCARDED'].includes(params.subType)) {
        const wType = params.subType === 'EXPIRED' ? 'EXPIRED' : params.subType === 'DAMAGED' ? 'DAMAGED' : 'DISCARDED';
        const totalCost = Number((params.quantity * product.unit_cost).toFixed(2));
        db.prepare(`
          INSERT INTO wastage_records (product_id, batch_id, wastage_type, quantity, unit_cost, total_cost, reason, reported_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(product.id, batchId, wType, params.quantity, product.unit_cost, totalCost, params.reason || `${wType} stock-out`, params.userId);
      }
    }

    // Unusual consumption spike alert (> 2x average daily consumption)
    if (params.transactionType === 'STOCK_OUT' && product.avg_daily_consumption > 0 && params.quantity > product.avg_daily_consumption * 2) {
      db.prepare(`
        INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
        VALUES ('Inventory Manager', ?, ?, 'WARNING', 'product', ?)
      `).run(
        `Unusual Consumption Spike: ${product.name}`,
        `Single stock-out of ${params.quantity} ${product.unit} exceeds 2x daily average (${product.avg_daily_consumption} ${product.unit}/day).`,
        product.id
      );
    }

    db.prepare('UPDATE products SET current_quantity = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(nextStock, product.id);

    const txnCode = generateCode('TXN');
    db.prepare(`
      INSERT INTO stock_transactions (
        transaction_code, product_id, batch_id, transaction_type, sub_type,
        quantity, previous_stock, resulting_stock, unit_cost, reference_id, reason, performed_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      txnCode,
      product.id,
      batchId,
      params.transactionType,
      params.subType,
      params.quantity,
      prevStock,
      nextStock,
      product.unit_cost,
      params.referenceId || '',
      params.reason || '',
      params.userId
    );

    const monitoring = evaluateStockMonitoringForProduct(product.id, params.userId, true);

    logAudit({
      userId: params.userId,
      userEmail: params.userEmail,
      userRole: params.userRole,
      action: params.transactionType,
      entityType: 'PRODUCT',
      entityId: product.id,
      details: {
        transactionCode: txnCode,
        subType: params.subType,
        quantity: params.quantity,
        previousStock: prevStock,
        resultingStock: nextStock,
        autoPrCreated: monitoring.createdRequestId,
      },
    });

    return {
      transactionCode: txnCode,
      previousStock: prevStock,
      resultingStock: nextStock,
      monitoring,
    };
  });
}

export async function dispatchRfqEmailAndRecord(params: {
  purchaseRequestId: number;
  supplierId?: number;
  requestedDeliveryDate?: string;
  userId: number;
  userEmail: string;
  userRole: string;
}): Promise<{
  rfqNumber: string;
  emailStatus: string;
  emailDetail: string;
}> {
  const pr = db.prepare(`
    SELECT pr.*, p.name AS product_name, p.sku, p.unit, p.description, p.preferred_supplier_id, p.lead_time_days
    FROM purchase_requests pr
    JOIN products p ON p.id = pr.product_id
    WHERE pr.id = ?
  `).get(params.purchaseRequestId) as {
    id: number;
    request_number: string;
    product_id: number;
    requested_qty: number;
    product_name: string;
    sku: string;
    unit: string;
    description: string;
    preferred_supplier_id: number | null;
    lead_time_days: number;
  } | undefined;

  if (!pr) throw new Error('Purchase request not found.');

  const targetSupplierId = params.supplierId || pr.preferred_supplier_id;
  if (!targetSupplierId) throw new Error('No preferred or selected supplier available for this material.');

  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(targetSupplierId) as {
    id: number;
    company_name: string;
    email: string;
    contact_person: string;
  } | undefined;
  if (!supplier) throw new Error('Supplier not found.');

  const rfqNumber = generateCode('RFQ');
  const deliveryDate = params.requestedDeliveryDate || addDaysIso(pr.lead_time_days);
  const companyName = process.env.COMPANY_NAME || 'SmartStock Industrial Manufacturing Pvt. Ltd.';
  const companyEmail = process.env.COMPANY_CONTACT_EMAIL || 'procurement@smartstock-plant.example';
  const companyPhone = process.env.COMPANY_CONTACT_PHONE || '+1-555-0140';

  const emailResult = await sendSupplierEmail({
    to: supplier.email,
    subject: `Request for Quotation (${rfqNumber}) — ${pr.product_name} (${pr.requested_qty} ${pr.unit})`,
    text: [
      `Dear ${supplier.contact_person || supplier.company_name},`,
      '',
      `${companyName} requests a formal quotation for:`,
      `- Reference Number: ${rfqNumber} (PR: ${pr.request_number})`,
      `- Material: ${pr.product_name} (${pr.sku})`,
      `- Specification: ${pr.description}`,
      `- Required Quantity: ${pr.requested_qty} ${pr.unit}`,
      `- Requested Delivery Date: ${deliveryDate}`,
      '',
      `Please reply with unit pricing, taxes, validity, and confirmed lead time.`,
      `Contact: ${companyEmail} | ${companyPhone}`,
    ].join('\n'),
    html: `<p>Dear ${escapeHtml(supplier.contact_person || supplier.company_name)},</p>
      <p><strong>${escapeHtml(companyName)}</strong> invites a formal quotation:</p>
      <ul>
        <li><strong>RFQ Reference:</strong> ${escapeHtml(rfqNumber)} (Request ${escapeHtml(pr.request_number)})</li>
        <li><strong>Material:</strong> ${escapeHtml(pr.product_name)} (${escapeHtml(pr.sku)})</li>
        <li><strong>Specification:</strong> ${escapeHtml(pr.description)}</li>
        <li><strong>Required Quantity:</strong> ${escapeHtml(pr.requested_qty)} ${escapeHtml(pr.unit)}</li>
        <li><strong>Requested Delivery Date:</strong> ${escapeHtml(deliveryDate)}</li>
      </ul>
      <p>Contact: ${escapeHtml(companyEmail)} · ${escapeHtml(companyPhone)}</p>`,
  });

  runInTransaction(() => {
    db.prepare(`
      INSERT INTO rfqs (
        rfq_number, purchase_request_id, supplier_id, product_id, required_qty,
        material_spec, requested_delivery_date, email_recipient, email_status, email_message_id, response_status, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING', datetime('now'))
    `).run(
      rfqNumber,
      pr.id,
      supplier.id,
      pr.product_id,
      pr.requested_qty,
      pr.description || pr.product_name,
      deliveryDate,
      supplier.email,
      emailResult.status,
      emailResult.messageId
    );

    db.prepare(`
      UPDATE purchase_requests
      SET status = CASE WHEN status = 'DETECTED' THEN 'RFQ_SENT' ELSE status END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(pr.id);

    logAudit({
      userId: params.userId,
      userEmail: params.userEmail,
      userRole: params.userRole,
      action: 'RFQ_GENERATED',
      entityType: 'RFQ',
      entityId: rfqNumber,
      details: { purchaseRequestId: pr.id, supplierId: supplier.id, emailStatus: emailResult.status },
    });
  });

  return {
    rfqNumber,
    emailStatus: emailResult.status,
    emailDetail: emailResult.detail,
  };
}
