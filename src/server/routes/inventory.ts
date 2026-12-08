import { Router } from 'express';
import type { Response } from 'express';
import { db, runInTransaction } from '../db.ts';
import { requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import {
  calculateReorderPoint,
  calculateRecommendedQty,
  evaluateStockMonitoringForProduct,
  getActivePurchaseRequest,
  getActivePurchaseRequestMap,
  getConfirmedIncomingMap,
  getConfirmedIncomingStock,
  getStockStatus,
  recordStockMovement,
} from '../services/procurement.ts';
import type { ProductRow } from '../services/procurement.ts';
import {
  cleanString,
  generateDocNumber,
  isValidIsoDate,
  parseNonNegativeNumber,
  parsePositiveInt,
  parsePositiveNumber,
} from '../validation.ts';

export const inventoryRouter = Router();

inventoryRouter.get('/categories', requireAuth, (_req: AuthRequest, res: Response) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY name ASC').all();
  res.json({ categories });
});

inventoryRouter.get('/inventory', requireAuth, (req: AuthRequest, res: Response) => {
  try {
    const search = cleanString(req.query.search, 120).toLowerCase();
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
    const statusFilter = cleanString(req.query.status || 'ALL', 40);
    const includeInactive = req.query.includeInactive === 'true';

    const rows = db.prepare(`
      SELECT p.*, c.name AS category_name, s.company_name AS supplier_name, s.email AS supplier_email
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id
      WHERE (? = 1 OR p.is_active = 1)
      ORDER BY p.id ASC
    `).all(includeInactive ? 1 : 0) as unknown as Array<
      ProductRow & {
        category_name: string;
        supplier_name: string | null;
        supplier_email: string | null;
      }
    >;

    // Batch queries eliminate O(2N) per-item SQL queries
    const incomingMap = getConfirmedIncomingMap();
    const activePrMap = getActivePurchaseRequestMap();

    const enriched = rows
      .map((p) => {
        const stockStatus = getStockStatus(p.current_quantity, p.reorder_point);
        const confirmedIncoming = incomingMap.get(p.id) ?? 0;
        const recommendedQty = Math.max(0, Math.ceil(p.target_stock_level - p.current_quantity - confirmedIncoming));
        const activePr = activePrMap.get(p.id) ?? null;
        return {
          ...p,
          stock_status: stockStatus,
          confirmed_incoming: confirmedIncoming,
          recommended_qty: recommendedQty,
          active_pr: activePr,
        };
      })
      .filter((item) => {
        if (categoryId && item.category_id !== categoryId) return false;
        if (statusFilter !== 'ALL' && item.stock_status !== statusFilter) return false;
        if (search) {
          const match =
            item.name.toLowerCase().includes(search) ||
            item.sku.toLowerCase().includes(search) ||
            item.category_name.toLowerCase().includes(search);
          if (!match) return false;
        }
        return true;
      });

    res.json({ items: enriched });
  } catch (err) {
    console.error('Inventory list error:', err);
    res.status(500).json({ error: 'Failed to load inventory items.' });
  }
});

inventoryRouter.get('/inventory/:id', requireAuth, (req: AuthRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid inventory ID.' });
    return;
  }

  const product = db.prepare(`
    SELECT p.*, c.name AS category_name, s.company_name AS supplier_name, s.email AS supplier_email
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id
    WHERE p.id = ?
  `).get(id) as (ProductRow & { category_name: string; supplier_name: string | null }) | undefined;

  if (!product) {
    res.status(404).json({ error: 'Material not found.' });
    return;
  }

  const batches = db.prepare(`
    SELECT * FROM inventory_batches
    WHERE product_id = ?
    ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, received_date ASC
  `).all(id);

  const transactions = db.prepare(`
    SELECT st.*, u.full_name AS performed_by_name
    FROM stock_transactions st
    LEFT JOIN users u ON u.id = st.performed_by
    WHERE st.product_id = ?
    ORDER BY st.created_at DESC, st.id DESC
    LIMIT 50
  `).all(id);

  const supplierOptions = db.prepare(`
    SELECT sp.*, s.company_name, s.email, s.status AS supplier_status
    FROM supplier_products sp
    JOIN suppliers s ON s.id = sp.supplier_id
    WHERE sp.product_id = ?
    ORDER BY sp.is_preferred DESC, sp.quoted_unit_price ASC
  `).all(id);

  res.json({
    item: {
      ...product,
      stock_status: getStockStatus(product.current_quantity, product.reorder_point),
      confirmed_incoming: getConfirmedIncomingStock(product.id),
      recommended_qty: calculateRecommendedQty(product).recommendedQty,
      active_pr: getActivePurchaseRequest(product.id) || null,
    },
    batches,
    transactions,
    supplierOptions,
  });
});

inventoryRouter.post('/inventory', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    const sku = cleanString(body.sku, 40).toUpperCase();
    const name = cleanString(body.name, 160);
    const categoryId = parsePositiveInt(body.category_id, 'category_id');
    const unit = cleanString(body.unit, 32);
    const currentQty = parseNonNegativeNumber(body.current_quantity ?? 0, 'current_quantity');
    const minStock = parseNonNegativeNumber(body.min_stock_level ?? 0, 'min_stock_level');
    const targetStock = parseNonNegativeNumber(body.target_stock_level ?? 100, 'target_stock_level');
    const safetyStock = parseNonNegativeNumber(body.safety_stock ?? 0, 'safety_stock');
    const avgDaily = parseNonNegativeNumber(body.avg_daily_consumption ?? 0, 'avg_daily_consumption');
    const unitCost = parseNonNegativeNumber(body.unit_cost ?? 0, 'unit_cost');
    const leadTimeDays = Math.max(1, Math.min(365, Math.round(parsePositiveNumber(body.lead_time_days ?? 7, 'lead_time_days', 365))));
    const preferredSupplierId = body.preferred_supplier_id ? parsePositiveInt(body.preferred_supplier_id, 'preferred_supplier_id') : null;
    const isPerishable = body.is_perishable ? 1 : 0;
    const description = cleanString(body.description, 500);

    if (!sku || !name || !unit) {
      res.status(400).json({ error: 'SKU, material name, category, and unit of measurement are required.' });
      return;
    }
    if (targetStock < minStock) {
      res.status(400).json({ error: 'Target stock level cannot be less than minimum stock level.' });
      return;
    }

    const reorderPoint = calculateReorderPoint(avgDaily, leadTimeDays, safetyStock);

    const productId = runInTransaction(() => {
      const inserted = db.prepare(`
        INSERT INTO products (
          sku, name, category_id, description, unit, current_quantity, min_stock_level,
          target_stock_level, safety_stock, reorder_point, avg_daily_consumption,
          preferred_supplier_id, unit_cost, lead_time_days, is_perishable
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sku,
        name,
        categoryId,
        description,
        unit,
        currentQty,
        minStock,
        targetStock,
        safetyStock,
        reorderPoint,
        avgDaily,
        preferredSupplierId,
        unitCost,
        leadTimeDays,
        isPerishable
      );
      const id = Number(inserted.lastInsertRowid);

      if (preferredSupplierId) {
        db.prepare(`
          INSERT OR IGNORE INTO supplier_products (supplier_id, product_id, quoted_unit_price, lead_time_days, min_order_qty, is_preferred)
          VALUES (?, ?, ?, ?, 1, 1)
        `).run(preferredSupplierId, id, unitCost, leadTimeDays);
      }

      if (currentQty > 0) {
        const bNum = cleanString(body.batch_number, 60) || generateDocNumber('BCH');
        const exp = body.expiry_date && isValidIsoDate(String(body.expiry_date)) ? String(body.expiry_date) : null;
        const batchId = Number(
          db.prepare(`
            INSERT INTO inventory_batches (product_id, batch_number, quantity, remaining_quantity, unit_cost, received_date, expiry_date, status)
            VALUES (?, ?, ?, ?, ?, date('now'), ?, 'ACTIVE')
          `).run(id, bNum, currentQty, currentQty, unitCost, exp).lastInsertRowid
        );
        db.prepare(`
          INSERT INTO stock_transactions (
            transaction_code, product_id, batch_id, transaction_type, sub_type, quantity,
            previous_stock, resulting_stock, unit_cost, reason, performed_by
          ) VALUES (?, ?, ?, 'STOCK_IN', 'INITIAL_BALANCE', ?, 0, ?, ?, 'Initial inventory record creation', ?)
        `).run(generateDocNumber('TXN'), id, batchId, currentQty, currentQty, unitCost, req.user!.id);
      }

      evaluateStockMonitoringForProduct(id, req.user!.id, true);

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'PRODUCT_CREATED',
        entityType: 'PRODUCT',
        entityId: id,
        details: { sku, name, currentQty, reorderPoint },
      });

      return id;
    });

    res.status(201).json({ id: productId, reorderPoint });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create inventory item.';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A material with this SKU already exists.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

inventoryRouter.patch('/inventory/:id', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const id = parsePositiveInt(req.params.id, 'inventory id');
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Material not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = body.name !== undefined ? cleanString(body.name, 160) : existing.name;
    const description = body.description !== undefined ? cleanString(body.description, 500) : existing.description;
    const categoryId = body.category_id !== undefined ? parsePositiveInt(body.category_id, 'category_id') : existing.category_id;
    const unit = body.unit !== undefined ? cleanString(body.unit, 32) : existing.unit;
    const minStock = body.min_stock_level !== undefined ? parseNonNegativeNumber(body.min_stock_level, 'min_stock_level') : existing.min_stock_level;
    const targetStock = body.target_stock_level !== undefined ? parseNonNegativeNumber(body.target_stock_level, 'target_stock_level') : existing.target_stock_level;
    const safetyStock = body.safety_stock !== undefined ? parseNonNegativeNumber(body.safety_stock, 'safety_stock') : existing.safety_stock;
    const avgDaily = body.avg_daily_consumption !== undefined ? parseNonNegativeNumber(body.avg_daily_consumption, 'avg_daily_consumption') : existing.avg_daily_consumption;
    const unitCost = body.unit_cost !== undefined ? parseNonNegativeNumber(body.unit_cost, 'unit_cost') : existing.unit_cost;
    const leadTimeDays = body.lead_time_days !== undefined
      ? Math.max(1, Math.min(365, Math.round(parsePositiveNumber(body.lead_time_days, 'lead_time_days', 365))))
      : existing.lead_time_days;
    const preferredSupplierId = body.preferred_supplier_id !== undefined
      ? (body.preferred_supplier_id ? parsePositiveInt(body.preferred_supplier_id, 'preferred_supplier_id') : null)
      : existing.preferred_supplier_id;
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

    if (!name || !unit) {
      res.status(400).json({ error: 'Material name and unit cannot be empty.' });
      return;
    }

    const reorderPoint = calculateReorderPoint(avgDaily, leadTimeDays, safetyStock);

    runInTransaction(() => {
      db.prepare(`
        UPDATE products SET
          name = ?, description = ?, category_id = ?, unit = ?,
          min_stock_level = ?, target_stock_level = ?, safety_stock = ?,
          reorder_point = ?, avg_daily_consumption = ?, unit_cost = ?,
          lead_time_days = ?, preferred_supplier_id = ?, is_active = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        name,
        description,
        categoryId,
        unit,
        minStock,
        targetStock,
        safetyStock,
        reorderPoint,
        avgDaily,
        unitCost,
        leadTimeDays,
        preferredSupplierId,
        isActive,
        id
      );

      if (isActive === 1) {
        evaluateStockMonitoringForProduct(id, req.user!.id, true);
      }

      logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'PRODUCT_UPDATED',
        entityType: 'PRODUCT',
        entityId: id,
        details: { name, reorderPoint, isActive },
      });
    });

    res.json({ ok: true, reorderPoint });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update inventory item.' });
  }
});

inventoryRouter.delete('/inventory/:id', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid inventory ID.' });
    return;
  }
  const existing = db.prepare('SELECT id, sku, name FROM products WHERE id = ?').get(id) as { id: number; sku: string; name: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Material not found.' });
    return;
  }

  db.prepare(`UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ?`).run(id);
  logAudit({
    userId: req.user!.id,
    userEmail: req.user!.email,
    userRole: req.user!.role,
    action: 'PRODUCT_DEACTIVATED',
    entityType: 'PRODUCT',
    entityId: id,
    details: { sku: existing.sku, name: existing.name },
  });
  res.json({ ok: true, message: `${existing.name} deactivated safely (historical audit records preserved).` });
});

inventoryRouter.get('/stock-movements', requireAuth, (req: AuthRequest, res: Response) => {
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 80) || 80));
  const rows = db.prepare(`
    SELECT st.*, p.sku, p.name AS product_name, p.unit, u.full_name AS performed_by_name, u.email AS performed_by_email
    FROM stock_transactions st
    JOIN products p ON p.id = st.product_id
    LEFT JOIN users u ON u.id = st.performed_by
    ORDER BY st.created_at DESC, st.id DESC
    LIMIT ?
  `).all(limit);
  res.json({ transactions: rows });
});

inventoryRouter.post('/stock-movements', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
  try {
    const {
      product_id,
      transaction_type,
      sub_type,
      quantity,
      reason,
      reference_id,
      batch_number,
      expiry_date,
      allow_negative_override,
    } = req.body as {
      product_id?: number;
      transaction_type?: 'STOCK_IN' | 'STOCK_OUT';
      sub_type?: string;
      quantity?: number;
      reason?: string;
      reference_id?: string;
      batch_number?: string;
      expiry_date?: string;
      allow_negative_override?: boolean;
    };

    const prodId = parsePositiveInt(product_id, 'product_id');
    if (!transaction_type || !['STOCK_IN', 'STOCK_OUT'].includes(transaction_type)) {
      res.status(400).json({ error: 'Valid product_id and transaction_type (STOCK_IN or STOCK_OUT) are required.' });
      return;
    }

    const qty = parsePositiveNumber(quantity, 'quantity');
    const cleanExpiry = expiry_date ? cleanString(expiry_date, 10) : null;
    if (cleanExpiry && !isValidIsoDate(cleanExpiry)) {
      res.status(400).json({ error: 'Expiry date must use YYYY-MM-DD format.' });
      return;
    }

    const canOverride = allow_negative_override === true && ['Administrator', 'Inventory Manager'].includes(req.user!.role);

    const result = recordStockMovement({
      productId: prodId,
      transactionType: transaction_type,
      subType: cleanString(sub_type || (transaction_type === 'STOCK_IN' ? 'PURCHASE_RECEIPT' : 'MANUFACTURING_CONSUMPTION'), 60),
      quantity: qty,
      reason: cleanString(reason, 300),
      referenceId: reference_id ? cleanString(reference_id, 80) : undefined,
      batchNumber: batch_number ? cleanString(batch_number, 60) : undefined,
      expiryDate: cleanExpiry,
      allowNegativeOverride: canOverride,
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Stock movement failed.' });
  }
});
