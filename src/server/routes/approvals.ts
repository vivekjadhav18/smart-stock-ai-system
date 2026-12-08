import { Router } from 'express';
import type { Response } from 'express';
import { db, runInTransaction } from '../db.ts';
import { requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import { sendSupplierEmail } from '../services/email.ts';
import {
  cleanString,
  escapeHtml,
  futureDateIso,
  generateDocNumber,
  isValidIsoDate,
  parseNonNegativeNumber,
  parsePositiveInt,
  sanitizeHeaderFilename,
} from '../validation.ts';

export const approvalsRouter = Router();

// CRITICAL BUSINESS RULE: Strictly ONLY 'Purchase Manager' or 'Administrator' can approve/reject/modify and authorize PO creation.
approvalsRouter.post('/approvals/:requestId/decide', requireAuth, requireRoles('Purchase Manager', 'Administrator'), async (req: AuthRequest, res: Response) => {
  try {
    const requestId = parsePositiveInt(req.params.requestId, 'requestId');
    const { decision, comments } = req.body as {
      decision?: 'APPROVED' | 'REJECTED' | 'MODIFICATION_REQUESTED';
      comments?: string;
    };

    if (!decision || !['APPROVED', 'REJECTED', 'MODIFICATION_REQUESTED'].includes(decision)) {
      res.status(400).json({ error: 'Valid decision (APPROVED, REJECTED, or MODIFICATION_REQUESTED) is required.' });
      return;
    }

    const cleanComments = cleanString(comments, 800);
    if (decision === 'REJECTED' && cleanComments.length < 5) {
      res.status(400).json({ error: 'A rejection reason (at least 5 characters) is mandatory.' });
      return;
    }

    const pr = db.prepare(`
      SELECT pr.*, p.name AS product_name, p.sku, p.unit
      FROM purchase_requests pr
      JOIN products p ON p.id = pr.product_id
      WHERE pr.id = ?
    `).get(requestId) as {
      id: number;
      request_number: string;
      product_id: number;
      product_name: string;
      sku: string;
      unit: string;
      status: string;
    } | undefined;

    if (!pr) {
      res.status(404).json({ error: 'Purchase request not found.' });
      return;
    }

    if (pr.status !== 'PROPOSAL_PENDING') {
      res.status(400).json({ error: `Request ${pr.request_number} is in status '${pr.status}' and cannot be decided unless status is PROPOSAL_PENDING.` });
      return;
    }

    if (decision !== 'APPROVED') {
      runInTransaction(() => {
        db.prepare(`
          UPDATE purchase_requests SET status = ?, updated_at = datetime('now') WHERE id = ?
        `).run(decision, requestId);

        db.prepare(`
          INSERT INTO approval_history (purchase_request_id, manager_id, decision, comments)
          VALUES (?, ?, ?, ?)
        `).run(requestId, req.user!.id, decision, cleanComments);

        db.prepare(`
          INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
          VALUES ('Inventory Manager', ?, ?, 'WARNING', 'purchase_request', ?)
        `).run(
          `Proposal ${decision === 'REJECTED' ? 'Rejected' : 'Modification Requested'}: ${pr.product_name}`,
          `${req.user!.full_name} marked ${pr.request_number} as ${decision}: ${cleanComments}`,
          requestId
        );

        logAudit({
          userId: req.user!.id,
          userEmail: req.user!.email,
          userRole: req.user!.role,
          action: `PROPOSAL_${decision}`,
          entityType: 'PURCHASE_REQUEST',
          entityId: pr.request_number,
          details: { comments: cleanComments },
        });
      });

      res.json({ ok: true, decision, poNumber: null });
      return;
    }

    const selectedQuote = db.prepare(`
      SELECT sq.*, s.company_name AS supplier_name, s.email AS supplier_email, s.contact_person
      FROM supplier_quotations sq
      JOIN suppliers s ON s.id = sq.supplier_id
      WHERE sq.purchase_request_id = ? AND sq.is_selected = 1
      LIMIT 1
    `).get(requestId) as {
      id: number;
      quotation_number: string;
      supplier_id: number;
      supplier_name: string;
      supplier_email: string;
      contact_person: string;
      quoted_qty: number;
      unit_price: number;
      tax_rate: number;
      total_price: number;
      delivery_lead_days: number;
    } | undefined;

    if (!selectedQuote) {
      res.status(400).json({ error: 'Cannot authorize PO: no selected supplier quotation exists for this proposal.' });
      return;
    }

    const poNumber = generateDocNumber('PO');
    const subtotal = Number((selectedQuote.quoted_qty * selectedQuote.unit_price).toFixed(2));
    const taxAmount = Number((subtotal * (selectedQuote.tax_rate / 100)).toFixed(2));
    const grandTotal = Number((subtotal + taxAmount).toFixed(2));
    const expectedDelivery = futureDateIso(selectedQuote.delivery_lead_days);

    const companyName = process.env.COMPANY_NAME || 'SmartStock Industrial Manufacturing Pvt. Ltd.';
    const emailResult = await sendSupplierEmail({
      to: selectedQuote.supplier_email,
      subject: `Official Purchase Order ${poNumber} — ${pr.product_name}`,
      text: [
        `Dear ${selectedQuote.contact_person || selectedQuote.supplier_name},`,
        '',
        `Please find Official Purchase Order ${poNumber} authorized by ${req.user!.full_name} (${req.user!.role}).`,
        `Material: ${pr.product_name} (${pr.sku})`,
        `Quantity: ${selectedQuote.quoted_qty} ${pr.unit}`,
        `Unit Price: $${selectedQuote.unit_price.toFixed(2)}`,
        `Grand Total (incl. ${selectedQuote.tax_rate}% tax): $${grandTotal.toFixed(2)}`,
        `Expected Delivery Date: ${expectedDelivery}`,
        `Reference Quotation: ${selectedQuote.quotation_number}`,
        '',
        `Issued by ${companyName}`,
      ].join('\n'),
      html: `<h3>Official Purchase Order ${escapeHtml(poNumber)}</h3>
        <p>Authorized by <strong>${escapeHtml(req.user!.full_name)}</strong></p>
        <ul>
          <li>Material: ${escapeHtml(pr.product_name)} (${escapeHtml(pr.sku)})</li>
          <li>Quantity: ${selectedQuote.quoted_qty} ${escapeHtml(pr.unit)}</li>
          <li>Grand Total: $${grandTotal.toFixed(2)}</li>
          <li>Expected Delivery: ${escapeHtml(expectedDelivery)}</li>
        </ul>`,
    });

    const initialDeliveryStatus = emailResult.status === 'SENT' ? 'PO_SENT' : 'PO_CREATED';

    const poId = runInTransaction(() => {
      db.prepare(`
        UPDATE purchase_requests SET status = 'PO_ISSUED', updated_at = datetime('now') WHERE id = ?
      `).run(requestId);

      db.prepare(`
        INSERT INTO approval_history (purchase_request_id, manager_id, decision, comments)
        VALUES (?, ?, 'APPROVED', ?)
      `).run(requestId, req.user!.id, cleanComments || 'Approved for official PO issuance.');

      const poInsert = db.prepare(`
        INSERT INTO purchase_orders (
          po_number, purchase_request_id, quotation_id, supplier_id, approved_by, approved_at,
          total_amount, tax_amount, grand_total, expected_delivery_date, delivery_status, email_status
        ) VALUES (?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?)
      `).run(
        poNumber,
        requestId,
        selectedQuote.id,
        selectedQuote.supplier_id,
        req.user!.id,
        subtotal,
        taxAmount,
        grandTotal,
        expectedDelivery,
        initialDeliveryStatus,
        emailResult.status
      );

      const createdPoId = Number(poInsert.lastInsertRowid);
      db.prepare(`
        INSERT INTO purchase_order_items (purchase_order_id, product_id, ordered_qty, received_qty, unit_price, line_total)
        VALUES (?, ?, ?, 0, ?, ?)
      `).run(createdPoId, pr.product_id, selectedQuote.quoted_qty, selectedQuote.unit_price, subtotal);

      db.prepare(`
        INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
        VALUES ('Warehouse Employee', ?, ?, 'INFO', 'purchase_order', ?)
      `).run(
        `Incoming PO Authorized: ${poNumber}`,
        `${selectedQuote.quoted_qty} ${pr.unit} of ${pr.product_name} ordered from ${selectedQuote.supplier_name}. Expected: ${expectedDelivery}.`,
        createdPoId
      );

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'PO_AUTHORIZED_AND_ISSUED',
        entityType: 'PURCHASE_ORDER',
        entityId: poNumber,
        details: {
          purchaseRequest: pr.request_number,
          grandTotal,
          supplier: selectedQuote.supplier_name,
          emailStatus: emailResult.status,
        },
      });

      return createdPoId;
    });

    res.status(201).json({
      ok: true,
      decision: 'APPROVED',
      poId,
      poNumber,
      emailStatus: emailResult.status,
      emailDetail: emailResult.detail,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Approval decision failed.' });
  }
});

approvalsRouter.get('/purchase-orders', requireAuth, (_req: AuthRequest, res: Response) => {
  const orders = db.prepare(`
    SELECT po.*, pr.request_number, s.company_name AS supplier_name, s.email AS supplier_email,
           u.full_name AS approved_by_name, u.email AS approved_by_email,
           poi.product_id, poi.ordered_qty, poi.received_qty, poi.unit_price,
           p.sku, p.name AS product_name, p.unit
    FROM purchase_orders po
    JOIN purchase_requests pr ON pr.id = po.purchase_request_id
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN users u ON u.id = po.approved_by
    JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
    JOIN products p ON p.id = poi.product_id
    ORDER BY po.created_at DESC
  `).all();

  const receipts = db.prepare(`
    SELECT gr.*, p.name AS product_name, p.unit, u.full_name AS received_by_name
    FROM goods_receipts gr
    JOIN products p ON p.id = gr.product_id
    JOIN users u ON u.id = gr.received_by
    ORDER BY gr.received_at DESC
    LIMIT 50
  `).all();

  res.json({ orders, receipts });
});

approvalsRouter.get('/purchase-orders/:id/document', requireAuth, (req: AuthRequest, res: Response) => {
  const poId = Number(req.params.id);
  if (!Number.isInteger(poId) || poId <= 0) {
    res.status(400).json({ error: 'Invalid Purchase Order ID.' });
    return;
  }

  const po = db.prepare(`
    SELECT po.*, pr.request_number, s.company_name AS supplier_name, s.email AS supplier_email,
           s.phone AS supplier_phone, s.address AS supplier_address, s.payment_terms,
           u.full_name AS approved_by_name, u.email AS approved_by_email,
           sq.quotation_number, sq.tax_rate,
           poi.ordered_qty, poi.received_qty, poi.unit_price, poi.line_total,
           p.sku, p.name AS product_name, p.description AS product_desc, p.unit
    FROM purchase_orders po
    JOIN purchase_requests pr ON pr.id = po.purchase_request_id
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN users u ON u.id = po.approved_by
    JOIN supplier_quotations sq ON sq.id = po.quotation_id
    JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
    JOIN products p ON p.id = poi.product_id
    WHERE po.id = ?
  `).get(poId) as Record<string, unknown> | undefined;

  if (!po) {
    res.status(404).send('Purchase Order not found.');
    return;
  }

  const companyName = process.env.COMPANY_NAME || 'SmartStock Industrial Manufacturing Pvt. Ltd.';
  const companyAddress = process.env.COMPANY_ADDRESS || 'Plot 42, Precision Industrial Park, Sector 7';
  const companyEmail = process.env.COMPANY_CONTACT_EMAIL || 'procurement@smartstock-plant.example';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Purchase Order ${escapeHtml(po.po_number)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; max-width: 820px; margin: 40px auto; padding: 24px; line-height: 1.5; }
    .header { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 16px; margin-bottom: 24px; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
    .box { border: 1px solid #cbd5e1; padding: 14px; border-radius: 6px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
    th, td { border: 1px solid #cbd5e1; padding: 10px 12px; text-align: left; }
    th { background: #f1f5f9; font-size: 12px; text-transform: uppercase; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .totals { margin-left: auto; width: 320px; }
    .auth-stamp { margin-top: 32px; padding: 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1 style="margin:0; font-size:22px;">OFFICIAL PURCHASE ORDER</h1>
      <p style="margin:4px 0 0; color:#475569;">${escapeHtml(companyName)} · ${escapeHtml(companyAddress)}</p>
      <p style="margin:2px 0 0; color:#475569;">${escapeHtml(companyEmail)}</p>
    </div>
    <div style="text-align:right;">
      <div style="font-size:20px; font-weight:700;">${escapeHtml(po.po_number)}</div>
      <div style="font-size:13px; color:#475569;">Issued: ${escapeHtml(String(po.approved_at).slice(0, 10))}</div>
      <div style="font-size:13px; color:#475569;">Ref PR: ${escapeHtml(po.request_number)} · Quote: ${escapeHtml(po.quotation_number)}</div>
    </div>
  </div>
  <div class="meta">
    <div class="box">
      <strong>Vendor / Supplier</strong><br/>
      ${escapeHtml(po.supplier_name)}<br/>
      ${escapeHtml(po.supplier_address)}<br/>
      ${escapeHtml(po.supplier_email)} · ${escapeHtml(po.supplier_phone)}
    </div>
    <div class="box">
      <strong>Delivery & Terms</strong><br/>
      Expected Delivery: ${escapeHtml(po.expected_delivery_date)}<br/>
      Payment Terms: ${escapeHtml(po.payment_terms)}<br/>
      Delivery Status: ${escapeHtml(po.delivery_status)}
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th>SKU</th>
        <th>Material & Specification</th>
        <th class="num">Ordered Qty</th>
        <th class="num">Unit Price</th>
        <th class="num">Line Total</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>${escapeHtml(po.sku)}</td>
        <td><strong>${escapeHtml(po.product_name)}</strong><br/><span style="font-size:12px;color:#475569;">${escapeHtml(po.product_desc)}</span></td>
        <td class="num">${escapeHtml(po.ordered_qty)} ${escapeHtml(po.unit)}</td>
        <td class="num">$${Number(po.unit_price).toFixed(2)}</td>
        <td class="num">$${Number(po.line_total).toFixed(2)}</td>
      </tr>
    </tbody>
  </table>
  <table class="totals">
    <tr><td>Subtotal</td><td class="num">$${Number(po.total_amount).toFixed(2)}</td></tr>
    <tr><td>Tax (${escapeHtml(po.tax_rate)}%)</td><td class="num">$${Number(po.tax_amount).toFixed(2)}</td></tr>
    <tr><th>Grand Total</th><th class="num">$${Number(po.grand_total).toFixed(2)}</th></tr>
  </table>
  <div class="auth-stamp">
    <strong>Manager Authorization Record:</strong> Officially approved by <strong>${escapeHtml(po.approved_by_name)}</strong> (${escapeHtml(po.approved_by_email)}) on ${escapeHtml(po.approved_at)} UTC.
  </div>
</body>
</html>`;

  const safeFilename = sanitizeHeaderFilename(`${String(po.po_number)}.html`);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
  res.send(html);
});

approvalsRouter.patch('/purchase-orders/:id/status', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee', 'Purchase Manager'), (req: AuthRequest, res: Response) => {
  const poId = Number(req.params.id);
  if (!Number.isInteger(poId) || poId <= 0) {
    res.status(400).json({ error: 'Invalid Purchase Order ID.' });
    return;
  }
  const { delivery_status } = req.body as { delivery_status?: string };
  const allowed = ['PO_CREATED', 'PO_SENT', 'SUPPLIER_CONFIRMED', 'DISPATCHED', 'DELAYED', 'CANCELLED'];
  if (!delivery_status || !allowed.includes(delivery_status)) {
    res.status(400).json({ error: 'Invalid delivery status transition.' });
    return;
  }
  if (delivery_status === 'CANCELLED' && !['Purchase Manager', 'Administrator'].includes(req.user!.role)) {
    res.status(403).json({ error: 'Only Purchase Manager or Administrator can cancel a Purchase Order.' });
    return;
  }

  const po = db.prepare('SELECT id, po_number, purchase_request_id FROM purchase_orders WHERE id = ?').get(poId) as {
    id: number;
    po_number: string;
    purchase_request_id: number;
  } | undefined;
  if (!po) {
    res.status(404).json({ error: 'Purchase Order not found.' });
    return;
  }

  runInTransaction(() => {
    db.prepare(`UPDATE purchase_orders SET delivery_status = ?, updated_at = datetime('now') WHERE id = ?`).run(delivery_status, poId);
    if (delivery_status === 'CANCELLED') {
      db.prepare(`UPDATE purchase_requests SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?`).run(po.purchase_request_id);
    }
    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'PO_STATUS_UPDATED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.po_number,
      details: { delivery_status },
    });
  });

  res.json({ ok: true, delivery_status });
});

approvalsRouter.post('/purchase-orders/:id/receive', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
  try {
    const poId = parsePositiveInt(req.params.id, 'PO id');
    const { verified_qty, damaged_qty, batch_number, expiry_date, notes } = req.body as {
      verified_qty?: number;
      damaged_qty?: number;
      batch_number?: string;
      expiry_date?: string;
      notes?: string;
    };

    const verified = parseNonNegativeNumber(verified_qty ?? 0, 'verified_qty');
    const damaged = parseNonNegativeNumber(damaged_qty ?? 0, 'damaged_qty');
    const totalReceived = verified + damaged;

    if (totalReceived <= 0) {
      res.status(400).json({ error: 'Valid non-negative verified and damaged quantities totaling > 0 are required.' });
      return;
    }

    const cleanExpiry = expiry_date ? cleanString(expiry_date, 10) : null;
    if (cleanExpiry && !isValidIsoDate(cleanExpiry)) {
      res.status(400).json({ error: 'Expiry date must use YYYY-MM-DD format.' });
      return;
    }

    const result = runInTransaction(() => {
      const po = db.prepare(`
        SELECT po.*, poi.id AS item_id, poi.product_id, poi.ordered_qty, poi.received_qty, poi.unit_price, p.name AS product_name, p.unit
        FROM purchase_orders po
        JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
        JOIN products p ON p.id = poi.product_id
        WHERE po.id = ?
      `).get(poId) as {
        id: number;
        po_number: string;
        purchase_request_id: number;
        delivery_status: string;
        item_id: number;
        product_id: number;
        ordered_qty: number;
        received_qty: number;
        unit_price: number;
        product_name: string;
        unit: string;
      } | undefined;

      if (!po) throw new Error('Purchase Order not found.');
      if (['FULLY_RECEIVED', 'CANCELLED'].includes(po.delivery_status)) {
        throw new Error(`Purchase Order ${po.po_number} is already ${po.delivery_status}.`);
      }

      const remainingAllowed = Number((po.ordered_qty - po.received_qty).toFixed(4));
      if (totalReceived > remainingAllowed + 0.0001) {
        throw new Error(`Cannot receive ${totalReceived} ${po.unit}; only ${remainingAllowed} ${po.unit} remaining on ${po.po_number}.`);
      }

      const receiptNum = generateDocNumber('GRN');
      const batchNum = cleanString(batch_number, 60) || generateDocNumber('BCH');

      db.prepare(`
        INSERT INTO goods_receipts (
          receipt_number, purchase_order_id, product_id, batch_number,
          received_qty, verified_qty, damaged_qty, expiry_date, notes, received_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(receiptNum, po.id, po.product_id, batchNum, totalReceived, verified, damaged, cleanExpiry, cleanString(notes, 400), req.user!.id);

      let newStockLevel: number | null = null;
      if (verified > 0) {
        const prod = db.prepare('SELECT current_quantity FROM products WHERE id = ?').get(po.product_id) as { current_quantity: number };
        const prev = prod.current_quantity;
        newStockLevel = Number((prev + verified).toFixed(4));

        const batchId = Number(
          db.prepare(`
            INSERT INTO inventory_batches (product_id, batch_number, quantity, remaining_quantity, unit_cost, received_date, expiry_date, status)
            VALUES (?, ?, ?, ?, ?, date('now'), ?, 'ACTIVE')
          `).run(po.product_id, batchNum, verified, verified, po.unit_price, cleanExpiry).lastInsertRowid
        );

        db.prepare(`UPDATE products SET current_quantity = ?, updated_at = datetime('now') WHERE id = ?`).run(newStockLevel, po.product_id);

        db.prepare(`
          INSERT INTO stock_transactions (
            transaction_code, product_id, batch_id, transaction_type, sub_type, quantity,
            previous_stock, resulting_stock, unit_cost, reference_id, reason, performed_by
          ) VALUES (?, ?, ?, 'STOCK_IN', 'PURCHASE_RECEIPT', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          generateDocNumber('TXN'),
          po.product_id,
          batchId,
          verified,
          prev,
          newStockLevel,
          po.unit_price,
          po.po_number,
          `Goods receipt ${receiptNum} verified`,
          req.user!.id
        );
      }

      if (damaged > 0) {
        const wCost = Number((damaged * po.unit_price).toFixed(2));
        db.prepare(`
          INSERT INTO wastage_records (product_id, wastage_type, quantity, unit_cost, total_cost, reason, reported_by)
          VALUES (?, 'DAMAGED', ?, ?, ?, ?, ?)
        `).run(po.product_id, damaged, po.unit_price, wCost, `Damaged on arrival during ${receiptNum} (${po.po_number})`, req.user!.id);
      }

      const updatedReceived = Number((po.received_qty + totalReceived).toFixed(4));
      const newPoStatus = updatedReceived >= po.ordered_qty - 0.0001 ? 'FULLY_RECEIVED' : 'PARTIALLY_RECEIVED';

      db.prepare('UPDATE purchase_order_items SET received_qty = ? WHERE id = ?').run(updatedReceived, po.item_id);
      db.prepare(`UPDATE purchase_orders SET delivery_status = ?, updated_at = datetime('now') WHERE id = ?`).run(newPoStatus, po.id);

      if (newPoStatus === 'FULLY_RECEIVED') {
        db.prepare(`UPDATE purchase_requests SET status = 'COMPLETED', updated_at = datetime('now') WHERE id = ?`).run(po.purchase_request_id);
      }

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'GOODS_RECEIVED',
        entityType: 'PURCHASE_ORDER',
        entityId: po.po_number,
        details: { receiptNum, verified, damaged, newPoStatus, newStockLevel },
      });

      return { receiptNumber: receiptNum, newPoStatus, newStockLevel };
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Goods receipt failed.' });
  }
});
