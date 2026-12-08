import { Router } from 'express';
import type { Response } from 'express';
import { db, runInTransaction } from '../db.ts';
import { requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import {
  calculateRecommendedQty,
  dispatchRfqEmailAndRecord,
  evaluateStockMonitoringForProduct,
  getActivePurchaseRequest,
} from '../services/procurement.ts';
import type { ProductRow } from '../services/procurement.ts';
import { getEmailIntegrationStatus } from '../services/email.ts';
import {
  cleanString,
  futureDateIso,
  generateDocNumber,
  isValidIsoDate,
  parseNonNegativeNumber,
  parsePositiveInt,
  parsePositiveNumber,
} from '../validation.ts';

export const procurementRouter = Router();

procurementRouter.get('/procurement/overview', requireAuth, (_req: AuthRequest, res: Response) => {
  const requests = db.prepare(`
    SELECT pr.*, p.sku, p.name AS product_name, p.unit, p.current_quantity, p.reorder_point,
           p.target_stock_level, p.avg_daily_consumption, p.lead_time_days,
           s.id AS preferred_supplier_id, s.company_name AS preferred_supplier_name, s.email AS preferred_supplier_email
    FROM purchase_requests pr
    JOIN products p ON p.id = pr.product_id
    LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id
    ORDER BY
      CASE pr.status
        WHEN 'PROPOSAL_PENDING' THEN 1
        WHEN 'MODIFICATION_REQUESTED' THEN 2
        WHEN 'QUOTED' THEN 3
        WHEN 'RFQ_SENT' THEN 4
        WHEN 'DETECTED' THEN 5
        WHEN 'PO_ISSUED' THEN 6
        ELSE 7
      END,
      pr.created_at DESC
  `).all();

  const rfqs = db.prepare(`
    SELECT r.*, s.company_name AS supplier_name, p.name AS product_name, p.sku, p.unit
    FROM rfqs r
    JOIN suppliers s ON s.id = r.supplier_id
    JOIN products p ON p.id = r.product_id
    ORDER BY r.created_at DESC
  `).all();

  const quotations = db.prepare(`
    SELECT sq.*, s.company_name AS supplier_name, s.email AS supplier_email,
           p.name AS product_name, p.sku, p.unit, u.full_name AS entered_by_name
    FROM supplier_quotations sq
    JOIN suppliers s ON s.id = sq.supplier_id
    JOIN products p ON p.id = sq.product_id
    LEFT JOIN users u ON u.id = sq.entered_by
    ORDER BY sq.created_at DESC
  `).all();

  const approvalHistory = db.prepare(`
    SELECT ah.*, u.full_name AS manager_name, u.email AS manager_email
    FROM approval_history ah
    JOIN users u ON u.id = ah.manager_id
    ORDER BY ah.created_at DESC
  `).all();

  res.json({
    requests,
    rfqs,
    quotations,
    approvalHistory,
    emailIntegration: getEmailIntegrationStatus(),
  });
});

procurementRouter.post('/procurement/scan', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const activeProducts = db.prepare('SELECT id FROM products WHERE is_active = 1').all() as Array<{ id: number }>;
    let createdCount = 0;
    let skippedDuplicates = 0;

    runInTransaction(() => {
      for (const row of activeProducts) {
        const resScan = evaluateStockMonitoringForProduct(row.id, req.user!.id, true);
        if (resScan.createdRequestId) createdCount += 1;
        if (resScan.existingActiveRequest) skippedDuplicates += 1;
      }
    });

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'STOCK_MONITOR_SCAN',
      entityType: 'PROCUREMENT',
      details: { createdCount, skippedDuplicates },
    });

    res.json({ createdCount, skippedDuplicates });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Stock monitoring scan failed.' });
  }
});

procurementRouter.post('/procurement/requests', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const { product_id, requested_qty, justification, priority } = req.body as {
      product_id?: number;
      requested_qty?: number;
      justification?: string;
      priority?: string;
    };

    const prodId = parsePositiveInt(product_id, 'product_id');
    const prod = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(prodId) as ProductRow | undefined;
    if (!prod) {
      res.status(404).json({ error: 'Active product not found.' });
      return;
    }

    const active = getActivePurchaseRequest(prod.id);
    if (active) {
      res.status(409).json({
        error: `Duplicate procurement prevented: active request ${active.request_number} (${active.status}) already exists for ${prod.name}.`,
      });
      return;
    }

    const { recommendedQty } = calculateRecommendedQty(prod);
    const finalQty = requested_qty !== undefined
      ? parsePositiveNumber(requested_qty, 'requested_qty')
      : Math.max(1, recommendedQty);
    const validPriority = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(String(priority)) ? String(priority) : 'MEDIUM';
    const reqNum = generateDocNumber('PR');

    const info = db.prepare(`
      INSERT INTO purchase_requests (
        request_number, product_id, requested_qty, current_stock_snapshot,
        reorder_point_snapshot, recommended_qty, priority, status, trigger_source, justification, requested_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DETECTED', 'MANUAL', ?, ?)
    `).run(
      reqNum,
      prod.id,
      finalQty,
      prod.current_quantity,
      prod.reorder_point,
      recommendedQty,
      validPriority,
      cleanString(justification || 'Manual replenishment request', 500),
      req.user!.id
    );

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'PURCHASE_REQUEST_CREATED',
      entityType: 'PURCHASE_REQUEST',
      entityId: reqNum,
      details: { productId: prod.id, finalQty },
    });

    res.status(201).json({ id: Number(info.lastInsertRowid), request_number: reqNum });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create purchase request.' });
  }
});

procurementRouter.post('/procurement/requests/:id/send-rfq', requireAuth, requireRoles('Administrator', 'Inventory Manager'), async (req: AuthRequest, res: Response) => {
  try {
    const requestId = parsePositiveInt(req.params.id, 'request id');
    const { supplier_id, requested_delivery_date } = req.body as {
      supplier_id?: number;
      requested_delivery_date?: string;
    };

    const cleanDate = requested_delivery_date ? cleanString(requested_delivery_date, 10) : undefined;
    if (cleanDate && !isValidIsoDate(cleanDate)) {
      res.status(400).json({ error: 'Requested delivery date must use YYYY-MM-DD format.' });
      return;
    }

    const result = await dispatchRfqEmailAndRecord({
      purchaseRequestId: requestId,
      supplierId: supplier_id ? parsePositiveInt(supplier_id, 'supplier_id') : undefined,
      requestedDeliveryDate: cleanDate,
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to dispatch RFQ.' });
  }
});

procurementRouter.post('/procurement/quotations', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const {
      purchase_request_id,
      rfq_id,
      supplier_id,
      quoted_qty,
      unit_price,
      tax_rate,
      delivery_lead_days,
      valid_until,
      notes,
    } = req.body as Record<string, unknown>;

    const prId = parsePositiveInt(purchase_request_id, 'purchase_request_id');
    const pr = db.prepare('SELECT id, product_id, requested_qty FROM purchase_requests WHERE id = ?').get(prId) as {
      id: number;
      product_id: number;
      requested_qty: number;
    } | undefined;
    if (!pr) {
      res.status(404).json({ error: 'Purchase request not found.' });
      return;
    }

    const supId = parsePositiveInt(supplier_id, 'supplier_id');
    const qty = parsePositiveNumber(quoted_qty ?? pr.requested_qty, 'quoted_qty');
    const price = parseNonNegativeNumber(unit_price, 'unit_price');
    const tax = parseNonNegativeNumber(tax_rate ?? 18, 'tax_rate', 100);
    const leadDays = Math.max(1, Math.min(365, Math.round(parsePositiveNumber(delivery_lead_days ?? 7, 'delivery_lead_days', 365))));

    const totalPrice = Number((qty * price * (1 + tax / 100)).toFixed(2));
    const qNum = generateDocNumber('QT');
    const validUntilDate = valid_until && isValidIsoDate(String(valid_until)) ? String(valid_until) : futureDateIso(14);
    const parsedRfqId = rfq_id ? parsePositiveInt(rfq_id, 'rfq_id') : null;

    const quoteId = runInTransaction(() => {
      const info = db.prepare(`
        INSERT INTO supplier_quotations (
          quotation_number, rfq_id, purchase_request_id, supplier_id, product_id,
          quoted_qty, unit_price, tax_rate, total_price, delivery_lead_days, valid_until, notes, entered_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        qNum,
        parsedRfqId,
        pr.id,
        supId,
        pr.product_id,
        qty,
        price,
        tax,
        totalPrice,
        leadDays,
        validUntilDate,
        cleanString(notes, 400),
        req.user!.id
      );

      if (parsedRfqId) {
        db.prepare(`UPDATE rfqs SET response_status = 'QUOTED' WHERE id = ?`).run(parsedRfqId);
      }

      db.prepare(`
        UPDATE purchase_requests
        SET status = CASE WHEN status IN ('DETECTED', 'RFQ_SENT') THEN 'QUOTED' ELSE status END,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(pr.id);

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'QUOTATION_RECORDED',
        entityType: 'QUOTATION',
        entityId: qNum,
        details: { purchaseRequestId: pr.id, supplierId: supId, unitPrice: price, totalPrice },
      });

      return Number(info.lastInsertRowid);
    });

    res.status(201).json({ id: quoteId, quotation_number: qNum, total_price: totalPrice });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record supplier quotation.' });
  }
});

procurementRouter.post('/procurement/requests/:id/submit-proposal', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const requestId = parsePositiveInt(req.params.id, 'request id');
    const { quotation_id, justification } = req.body as { quotation_id?: number; justification?: string };
    const quoteId = parsePositiveInt(quotation_id, 'quotation_id');

    const pr = db.prepare(`
      SELECT pr.*, p.name AS product_name
      FROM purchase_requests pr
      JOIN products p ON p.id = pr.product_id
      WHERE pr.id = ?
    `).get(requestId) as { id: number; request_number: string; product_name: string; status: string } | undefined;

    if (!pr) {
      res.status(404).json({ error: 'Purchase request not found.' });
      return;
    }

    if (['PO_ISSUED', 'COMPLETED', 'CANCELLED'].includes(pr.status)) {
      res.status(400).json({ error: `Cannot submit proposal for request in status ${pr.status}.` });
      return;
    }

    const quote = db.prepare(`
      SELECT sq.*, s.company_name AS supplier_name
      FROM supplier_quotations sq
      JOIN suppliers s ON s.id = sq.supplier_id
      WHERE sq.id = ? AND sq.purchase_request_id = ?
    `).get(quoteId, requestId) as {
      id: number;
      quotation_number: string;
      quoted_qty: number;
      total_price: number;
      supplier_name: string;
    } | undefined;

    if (!quote) {
      res.status(400).json({ error: 'A valid supplier quotation linked to this request must be selected.' });
      return;
    }

    const cleanJust = cleanString(justification, 800);

    runInTransaction(() => {
      db.prepare('UPDATE supplier_quotations SET is_selected = 0 WHERE purchase_request_id = ?').run(requestId);
      db.prepare('UPDATE supplier_quotations SET is_selected = 1 WHERE id = ?').run(quote.id);

      db.prepare(`
        UPDATE purchase_requests
        SET status = 'PROPOSAL_PENDING',
            requested_qty = ?,
            justification = CASE WHEN ? != '' THEN ? ELSE justification END,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(quote.quoted_qty, cleanJust, cleanJust, requestId);

      db.prepare(`
        INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
        VALUES ('Purchase Manager', ?, ?, 'WARNING', 'purchase_request', ?)
      `).run(
        `Approval Required: ${pr.product_name}`,
        `Proposal ${pr.request_number} ($${quote.total_price.toFixed(2)} via ${quote.supplier_name}) submitted for Purchase Manager authorization.`,
        requestId
      );

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'PURCHASE_PROPOSAL_SUBMITTED',
        entityType: 'PURCHASE_REQUEST',
        entityId: pr.request_number,
        details: { quotationNumber: quote.quotation_number, totalPrice: quote.total_price },
      });
    });

    res.json({ ok: true, status: 'PROPOSAL_PENDING' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit purchase proposal.' });
  }
});
