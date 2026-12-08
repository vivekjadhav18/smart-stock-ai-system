import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.ts';
import { requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import { cleanString, generateDocNumber, isValidEmail } from '../validation.ts';

export const suppliersRouter = Router();

suppliersRouter.get('/suppliers', requireAuth, (_req: AuthRequest, res: Response) => {
  const suppliers = db.prepare(`
    SELECT s.*,
      COALESCE(sp_counts.supplied_count, 0) AS supplied_count,
      COALESCE(po_counts.order_count, 0) AS order_count
    FROM suppliers s
    LEFT JOIN (
      SELECT supplier_id, COUNT(*) AS supplied_count
      FROM supplier_products
      GROUP BY supplier_id
    ) sp_counts ON sp_counts.supplier_id = s.id
    LEFT JOIN (
      SELECT supplier_id, COUNT(*) AS order_count
      FROM purchase_orders
      GROUP BY supplier_id
    ) po_counts ON po_counts.supplier_id = s.id
    ORDER BY s.status = 'PREFERRED' DESC, s.company_name ASC
  `).all();

  const catalog = db.prepare(`
    SELECT sp.*, p.sku, p.name AS product_name, p.unit
    FROM supplier_products sp
    JOIN products p ON p.id = sp.product_id
    ORDER BY sp.supplier_id ASC
  `).all();

  res.json({ suppliers, catalog });
});

suppliersRouter.post('/suppliers', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const { company_name, contact_person, email, phone, address, payment_terms, status } = req.body as Record<string, unknown>;
    const cleanCompany = cleanString(company_name, 160);
    const cleanEmail = cleanString(email, 254).toLowerCase();
    const cleanPhone = cleanString(phone, 40);
    const cleanAddress = cleanString(address, 250);

    if (!cleanCompany || !isValidEmail(cleanEmail) || !cleanPhone || !cleanAddress) {
      res.status(400).json({ error: 'Valid company name, email, phone, and address are required.' });
      return;
    }

    const code = generateDocNumber('SUP');
    const validStatus = ['ACTIVE', 'INACTIVE', 'PREFERRED'].includes(String(status)) ? String(status) : 'ACTIVE';
    const info = db.prepare(`
      INSERT INTO suppliers (supplier_code, company_name, contact_person, email, phone, address, payment_terms, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      code,
      cleanCompany,
      cleanString(contact_person, 120),
      cleanEmail,
      cleanPhone,
      cleanAddress,
      cleanString(payment_terms || 'Net 30', 60),
      validStatus
    );

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'SUPPLIER_CREATED',
      entityType: 'SUPPLIER',
      entityId: Number(info.lastInsertRowid),
      details: { company_name: cleanCompany, email: cleanEmail },
    });

    res.status(201).json({ id: Number(info.lastInsertRowid), supplier_code: code });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create supplier.' });
  }
});
