import { Router } from 'express';
import type { Response } from 'express';
import { db, runInTransaction } from './db.ts';
import {
  hashPassword,
  verifyPassword,
  signAuthToken,
  requireAuth,
  requireRoles,
  logAudit,
} from './auth.ts';
import type { AuthRequest, RoleName } from './auth.ts';
import { bootstrapWorkspaceUsers } from './seed.ts';
import {
  calculateReorderPoint,
  calculateRecommendedQty,
  dispatchRfqEmailAndRecord,
  evaluateStockMonitoringForProduct,
  getActivePurchaseRequest,
  getConfirmedIncomingStock,
  getStockStatus,
  recordStockMovement,
} from './services/procurement.ts';
import type { ProductRow } from './services/procurement.ts';
import { getEmailIntegrationStatus, sendSupplierEmail } from './services/email.ts';
import { generateProductForecast } from './services/forecasting.ts';
import { askGeminiInventoryAssistant, GeminiServiceError } from './services/gemini.ts';

export const apiRouter = Router();

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateDocNumber(prefix: string): string {
  const y = new Date().getFullYear();
  const tail = `${String(Date.now()).slice(-4)}${Math.floor(100 + Math.random() * 900)}`;
  return `${prefix}-${y}-${tail}`;
}

function futureDateIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// ==========================================
// 1. HEALTH & AUTHENTICATION
// ==========================================

apiRouter.get('/health', (_req, res: Response) => {
  res.json({ ok: true, service: 'SmartStock AI' });
});

apiRouter.get('/auth/status', (_req, res: Response) => {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  const hasUsers = countRow.cnt > 0;
  res.json({
    initialized: hasUsers,
    hasUsers,
    emailIntegration: getEmailIntegrationStatus(),
  });
});

apiRouter.post('/auth/bootstrap', (req, res: Response) => {
  try {
    const { email, fullName, password, createDemoTeam } = req.body as {
      email?: string;
      fullName?: string;
      password?: string;
      createDemoTeam?: boolean;
    };

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (countRow.cnt > 0) {
      res.status(409).json({ error: 'Workspace is already initialized. Please sign in with your account.' });
      return;
    }

    if (!email || !email.includes('@') || !fullName || fullName.trim().length < 2) {
      res.status(400).json({ error: 'Valid administrator email and full name are required.' });
      return;
    }
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Workspace password must be at least 8 characters.' });
      return;
    }

    bootstrapWorkspaceUsers(email, fullName, password, createDemoTeam !== false);

    const userRow = db.prepare(`
      SELECT u.id, u.email, u.full_name, u.department, r.name AS role_name, r.permissions_json
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.email = ?
    `).get(email.toLowerCase().trim()) as {
      id: number;
      email: string;
      full_name: string;
      department: string;
      role_name: RoleName;
      permissions_json: string;
    };

    const token = signAuthToken(userRow.id, userRow.email, userRow.role_name);
    logAudit({
      userId: userRow.id,
      userEmail: userRow.email,
      userRole: userRow.role_name,
      action: 'WORKSPACE_INITIALIZED',
      entityType: 'USER',
      entityId: userRow.id,
      details: { createDemoTeam: createDemoTeam !== false },
    });

    res.status(201).json({
      token,
      user: {
        id: userRow.id,
        email: userRow.email,
        full_name: userRow.full_name,
        role: userRow.role_name,
        department: userRow.department,
        permissions: JSON.parse(userRow.permissions_json),
      },
    });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Workspace setup failed.' });
  }
});

apiRouter.post('/auth/login', (req, res: Response) => {
  try {
    const { email, password } = req.body as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const row = db.prepare(`
      SELECT u.id, u.email, u.full_name, u.password_hash, u.department, u.is_active,
             r.name AS role_name, r.permissions_json
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE LOWER(u.email) = LOWER(?)
    `).get(email.trim()) as {
      id: number;
      email: string;
      full_name: string;
      password_hash: string;
      department: string;
      is_active: number;
      role_name: RoleName;
      permissions_json: string;
    } | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      logAudit({
        userEmail: email.trim(),
        action: 'LOGIN_FAILED',
        entityType: 'AUTH',
        details: { reason: 'Invalid credentials' },
        ipAddress: req.ip || '',
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.is_active !== 1) {
      res.status(403).json({ error: 'Account is deactivated. Contact your Administrator.' });
      return;
    }

    const token = signAuthToken(row.id, row.email, row.role_name);
    logAudit({
      userId: row.id,
      userEmail: row.email,
      userRole: row.role_name,
      action: 'LOGIN_SUCCESS',
      entityType: 'AUTH',
      entityId: row.id,
      ipAddress: req.ip || '',
    });

    res.json({
      token,
      user: {
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        role: row.role_name,
        department: row.department,
        permissions: JSON.parse(row.permissions_json),
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

apiRouter.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

// ==========================================
// 2. DASHBOARD & ANALYTICS
// ==========================================

apiRouter.get('/dashboard', requireAuth, (_req: AuthRequest, res: Response) => {
  try {
    const products = db.prepare(`
      SELECT p.*, c.name AS category_name
      FROM products p
      JOIN categories c ON c.id = p.category_id
      WHERE p.is_active = 1
    `).all() as unknown as Array<ProductRow & { category_name: string }>;

    let totalValue = 0;
    let availableUnits = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    const categoryValueMap = new Map<string, { category: string; value: number; count: number }>();
    const lowStockList: Array<{ id: number; sku: string; name: string; current_quantity: number; reorder_point: number; unit: string; status: string }> = [];

    for (const p of products) {
      const val = p.current_quantity * p.unit_cost;
      totalValue += val;
      availableUnits += p.current_quantity;
      const status = getStockStatus(p.current_quantity, p.reorder_point);
      if (status === 'OUT_OF_STOCK') {
        outOfStockCount += 1;
        lowStockList.push({ id: p.id, sku: p.sku, name: p.name, current_quantity: p.current_quantity, reorder_point: p.reorder_point, unit: p.unit, status });
      } else if (status === 'LOW_STOCK') {
        lowStockCount += 1;
        lowStockList.push({ id: p.id, sku: p.sku, name: p.name, current_quantity: p.current_quantity, reorder_point: p.reorder_point, unit: p.unit, status });
      }

      const existing = categoryValueMap.get(p.category_name) || { category: p.category_name, value: 0, count: 0 };
      existing.value = Number((existing.value + val).toFixed(2));
      existing.count += 1;
      categoryValueMap.set(p.category_name, existing);
    }

    const prStats = db.prepare(`
      SELECT
        SUM(CASE WHEN status IN ('DETECTED', 'RFQ_SENT', 'QUOTED', 'MODIFICATION_REQUESTED') THEN 1 ELSE 0 END) AS pending_requests,
        SUM(CASE WHEN status = 'PROPOSAL_PENDING' THEN 1 ELSE 0 END) AS pending_approvals
      FROM purchase_requests
    `).get() as { pending_requests: number | null; pending_approvals: number | null };

    const poStats = db.prepare(`
      SELECT
        COUNT(*) AS approved_pos,
        SUM(CASE WHEN delivery_status IN ('PO_CREATED', 'PO_SENT', 'SUPPLIER_CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'DELAYED') THEN 1 ELSE 0 END) AS incoming_deliveries
      FROM purchase_orders
      WHERE delivery_status != 'CANCELLED'
    `).get() as { approved_pos: number; incoming_deliveries: number | null };

    const wasteStats = db.prepare(`
      SELECT COALESCE(SUM(total_cost), 0) AS total_wastage_cost, COALESCE(SUM(quantity), 0) AS total_wastage_qty
      FROM wastage_records
    `).get() as { total_wastage_cost: number; total_wastage_qty: number };

    // Stock-in vs Stock-out over last 30 days grouped by day
    const movementTrend = db.prepare(`
      SELECT substr(created_at, 1, 10) AS day,
        SUM(CASE WHEN transaction_type = 'STOCK_IN' THEN quantity ELSE 0 END) AS stockIn,
        SUM(CASE WHEN transaction_type = 'STOCK_OUT' THEN quantity ELSE 0 END) AS stockOut
      FROM stock_transactions
      WHERE created_at >= datetime('now', '-30 days')
      GROUP BY substr(created_at, 1, 10)
      ORDER BY day ASC
    `).all();

    // Monthly consumption by top materials
    const consumptionByMaterial = db.prepare(`
      SELECT p.name, SUM(st.quantity) AS consumed, SUM(st.quantity * st.unit_cost) AS value
      FROM stock_transactions st
      JOIN products p ON p.id = st.product_id
      WHERE st.transaction_type = 'STOCK_OUT' AND st.created_at >= datetime('now', '-30 days')
      GROUP BY p.id
      ORDER BY consumed DESC
      LIMIT 6
    `).all();

    // Monthly purchasing trends
    const purchasingTrend = db.prepare(`
      SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS orders, COALESCE(SUM(grand_total), 0) AS spend
      FROM purchase_orders
      WHERE delivery_status != 'CANCELLED'
      GROUP BY substr(created_at, 1, 7)
      ORDER BY month ASC
    `).all();

    // Material wastage trends
    const wastageByType = db.prepare(`
      SELECT wastage_type AS type, SUM(quantity) AS quantity, SUM(total_cost) AS cost
      FROM wastage_records
      GROUP BY wastage_type
      ORDER BY cost DESC
    `).all();

    res.json({
      kpis: {
        totalItems: products.length,
        totalValue: Number(totalValue.toFixed(2)),
        availableUnits: Number(availableUnits.toFixed(1)),
        lowStockCount,
        outOfStockCount,
        pendingRequests: Number(prStats.pending_requests || 0),
        pendingApprovals: Number(prStats.pending_approvals || 0),
        approvedPOs: Number(poStats.approved_pos || 0),
        incomingDeliveries: Number(poStats.incoming_deliveries || 0),
        totalWastageCost: Number(wasteStats.total_wastage_cost || 0),
        totalWastageQty: Number(wasteStats.total_wastage_qty || 0),
      },
      charts: {
        movementTrend,
        consumptionByMaterial,
        valueByCategory: Array.from(categoryValueMap.values()),
        lowStockDistribution: lowStockList,
        purchasingTrend,
        wastageByType,
      },
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Failed to load dashboard metrics.' });
  }
});

// ==========================================
// 3. INVENTORY & STOCK MOVEMENTS
// ==========================================

apiRouter.get('/categories', requireAuth, (_req: AuthRequest, res: Response) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY name ASC').all();
  res.json({ categories });
});

apiRouter.get('/inventory', requireAuth, (req: AuthRequest, res: Response) => {
  try {
    const search = String(req.query.search || '').trim().toLowerCase();
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
    const statusFilter = String(req.query.status || 'ALL');
    const includeInactive = req.query.includeInactive === 'true';

    const rows = db.prepare(`
      SELECT p.*, c.name AS category_name, s.company_name AS supplier_name, s.email AS supplier_email
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id
      WHERE (? = 1 OR p.is_active = 1)
      ORDER BY p.id ASC
    `).all(includeInactive ? 1 : 0) as unknown as Array<ProductRow & {
      category_name: string;
      supplier_name: string | null;
      supplier_email: string | null;
    }>;

    const enriched = rows
      .map((p) => {
        const stockStatus = getStockStatus(p.current_quantity, p.reorder_point);
        const { confirmedIncoming, recommendedQty } = calculateRecommendedQty(p);
        const activePr = getActivePurchaseRequest(p.id);
        return {
          ...p,
          stock_status: stockStatus,
          confirmed_incoming: confirmedIncoming,
          recommended_qty: recommendedQty,
          active_pr: activePr || null,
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

apiRouter.get('/inventory/:id', requireAuth, (req: AuthRequest, res: Response) => {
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

apiRouter.post('/inventory', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    const sku = String(body.sku || '').trim().toUpperCase();
    const name = String(body.name || '').trim();
    const categoryId = Number(body.category_id);
    const unit = String(body.unit || '').trim();
    const currentQty = Number(body.current_quantity ?? 0);
    const minStock = Number(body.min_stock_level ?? 0);
    const targetStock = Number(body.target_stock_level ?? 100);
    const safetyStock = Number(body.safety_stock ?? 0);
    const avgDaily = Number(body.avg_daily_consumption ?? 0);
    const unitCost = Number(body.unit_cost ?? 0);
    const leadTimeDays = Math.max(1, Math.round(Number(body.lead_time_days ?? 7)));
    const preferredSupplierId = body.preferred_supplier_id ? Number(body.preferred_supplier_id) : null;
    const isPerishable = body.is_perishable ? 1 : 0;
    const description = String(body.description || '').trim();

    if (!sku || !name || !unit || !Number.isInteger(categoryId) || categoryId <= 0) {
      res.status(400).json({ error: 'SKU, material name, category, and unit of measurement are required.' });
      return;
    }
    if ([currentQty, minStock, targetStock, safetyStock, avgDaily, unitCost].some((v) => !Number.isFinite(v) || v < 0)) {
      res.status(400).json({ error: 'Quantities and unit cost must be non-negative valid numbers.' });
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
        const bNum = String(body.batch_number || generateDocNumber('BCH'));
        const exp = body.expiry_date ? String(body.expiry_date) : null;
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

apiRouter.patch('/inventory/:id', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Material not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    const description = body.description !== undefined ? String(body.description).trim() : existing.description;
    const categoryId = body.category_id !== undefined ? Number(body.category_id) : existing.category_id;
    const unit = body.unit !== undefined ? String(body.unit).trim() : existing.unit;
    const minStock = body.min_stock_level !== undefined ? Number(body.min_stock_level) : existing.min_stock_level;
    const targetStock = body.target_stock_level !== undefined ? Number(body.target_stock_level) : existing.target_stock_level;
    const safetyStock = body.safety_stock !== undefined ? Number(body.safety_stock) : existing.safety_stock;
    const avgDaily = body.avg_daily_consumption !== undefined ? Number(body.avg_daily_consumption) : existing.avg_daily_consumption;
    const unitCost = body.unit_cost !== undefined ? Number(body.unit_cost) : existing.unit_cost;
    const leadTimeDays = body.lead_time_days !== undefined ? Math.max(1, Math.round(Number(body.lead_time_days))) : existing.lead_time_days;
    const preferredSupplierId = body.preferred_supplier_id !== undefined
      ? (body.preferred_supplier_id ? Number(body.preferred_supplier_id) : null)
      : existing.preferred_supplier_id;
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

    if ([minStock, targetStock, safetyStock, avgDaily, unitCost].some((v) => !Number.isFinite(v) || v < 0)) {
      res.status(400).json({ error: 'Numeric levels and costs must be non-negative.' });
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

apiRouter.delete('/inventory/:id', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  const id = Number(req.params.id);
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

apiRouter.get('/stock-movements', requireAuth, (req: AuthRequest, res: Response) => {
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 80)));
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

apiRouter.post('/stock-movements', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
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

    if (!product_id || !transaction_type || !['STOCK_IN', 'STOCK_OUT'].includes(transaction_type)) {
      res.status(400).json({ error: 'Valid product_id and transaction_type (STOCK_IN or STOCK_OUT) are required.' });
      return;
    }

    // Only Inventory Manager or Administrator can invoke negative stock override
    const canOverride = allow_negative_override === true && ['Administrator', 'Inventory Manager'].includes(req.user!.role);

    const result = recordStockMovement({
      productId: Number(product_id),
      transactionType: transaction_type,
      subType: String(sub_type || (transaction_type === 'STOCK_IN' ? 'PURCHASE_RECEIPT' : 'MANUFACTURING_CONSUMPTION')),
      quantity: Number(quantity),
      reason: String(reason || '').trim(),
      referenceId: reference_id ? String(reference_id).trim() : undefined,
      batchNumber: batch_number ? String(batch_number).trim() : undefined,
      expiryDate: expiry_date ? String(expiry_date).trim() : null,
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

// ==========================================
// 4. SUPPLIERS
// ==========================================

apiRouter.get('/suppliers', requireAuth, (_req: AuthRequest, res: Response) => {
  const suppliers = db.prepare(`
    SELECT s.*,
      (SELECT COUNT(*) FROM supplier_products sp WHERE sp.supplier_id = s.id) AS supplied_count,
      (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) AS order_count
    FROM suppliers s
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

apiRouter.post('/suppliers', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const { company_name, contact_person, email, phone, address, payment_terms, status } = req.body as Record<string, string>;
    if (!company_name || !email || !phone || !address) {
      res.status(400).json({ error: 'Company name, email, phone, and address are required.' });
      return;
    }

    const code = generateDocNumber('SUP');
    const validStatus = ['ACTIVE', 'INACTIVE', 'PREFERRED'].includes(status) ? status : 'ACTIVE';
    const info = db.prepare(`
      INSERT INTO suppliers (supplier_code, company_name, contact_person, email, phone, address, payment_terms, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(code, company_name.trim(), (contact_person || '').trim(), email.trim(), phone.trim(), address.trim(), (payment_terms || 'Net 30').trim(), validStatus);

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'SUPPLIER_CREATED',
      entityType: 'SUPPLIER',
      entityId: Number(info.lastInsertRowid),
      details: { company_name, email },
    });

    res.status(201).json({ id: Number(info.lastInsertRowid), supplier_code: code });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create supplier.' });
  }
});

// ==========================================
// 5. AUTOMATED PROCUREMENT, RFQs & QUOTATIONS
// ==========================================

apiRouter.get('/procurement/overview', requireAuth, (_req: AuthRequest, res: Response) => {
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

apiRouter.post('/procurement/scan', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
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

apiRouter.post('/procurement/requests', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const { product_id, requested_qty, justification, priority } = req.body as {
      product_id?: number;
      requested_qty?: number;
      justification?: string;
      priority?: string;
    };

    const prod = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(Number(product_id)) as ProductRow | undefined;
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
    const finalQty = requested_qty && Number(requested_qty) > 0 ? Number(requested_qty) : Math.max(1, recommendedQty);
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
      String(justification || 'Manual replenishment request').trim(),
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

apiRouter.post('/procurement/requests/:id/send-rfq', requireAuth, requireRoles('Administrator', 'Inventory Manager'), async (req: AuthRequest, res: Response) => {
  try {
    const requestId = Number(req.params.id);
    const { supplier_id, requested_delivery_date } = req.body as {
      supplier_id?: number;
      requested_delivery_date?: string;
    };

    const result = await dispatchRfqEmailAndRecord({
      purchaseRequestId: requestId,
      supplierId: supplier_id ? Number(supplier_id) : undefined,
      requestedDeliveryDate: requested_delivery_date,
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to dispatch RFQ.' });
  }
});

apiRouter.post('/procurement/quotations', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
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

    const pr = db.prepare('SELECT * FROM purchase_requests WHERE id = ?').get(Number(purchase_request_id)) as {
      id: number;
      product_id: number;
      requested_qty: number;
    } | undefined;
    if (!pr) {
      res.status(404).json({ error: 'Purchase request not found.' });
      return;
    }

    const supId = Number(supplier_id);
    const qty = Number(quoted_qty ?? pr.requested_qty);
    const price = Number(unit_price);
    const tax = Number(tax_rate ?? 18);
    const leadDays = Math.max(1, Math.round(Number(delivery_lead_days ?? 7)));

    if (!Number.isInteger(supId) || supId <= 0 || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
      res.status(400).json({ error: 'Valid supplier, positive quantity, and non-negative unit price are required.' });
      return;
    }

    const totalPrice = Number((qty * price * (1 + tax / 100)).toFixed(2));
    const qNum = generateDocNumber('QT');
    const validUntilDate = valid_until ? String(valid_until) : futureDateIso(14);

    const quoteId = runInTransaction(() => {
      const info = db.prepare(`
        INSERT INTO supplier_quotations (
          quotation_number, rfq_id, purchase_request_id, supplier_id, product_id,
          quoted_qty, unit_price, tax_rate, total_price, delivery_lead_days, valid_until, notes, entered_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        qNum,
        rfq_id ? Number(rfq_id) : null,
        pr.id,
        supId,
        pr.product_id,
        qty,
        price,
        tax,
        totalPrice,
        leadDays,
        validUntilDate,
        String(notes || '').trim(),
        req.user!.id
      );

      if (rfq_id) {
        db.prepare(`UPDATE rfqs SET response_status = 'QUOTED' WHERE id = ?`).run(Number(rfq_id));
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

apiRouter.post('/procurement/requests/:id/submit-proposal', requireAuth, requireRoles('Administrator', 'Inventory Manager'), (req: AuthRequest, res: Response) => {
  try {
    const requestId = Number(req.params.id);
    const { quotation_id, justification } = req.body as { quotation_id?: number; justification?: string };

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
    `).get(Number(quotation_id), requestId) as {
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
      `).run(quote.quoted_qty, String(justification || '').trim(), String(justification || '').trim(), requestId);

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

// ==========================================
// 6. MANAGER APPROVAL PORTAL & OFFICIAL POs
// ==========================================

// CRITICAL BUSINESS RULE: Strictly ONLY 'Purchase Manager' or 'Administrator' can approve/reject/modify and authorize PO creation.
apiRouter.post('/approvals/:requestId/decide', requireAuth, requireRoles('Purchase Manager', 'Administrator'), async (req: AuthRequest, res: Response) => {
  try {
    const requestId = Number(req.params.requestId);
    const { decision, comments } = req.body as {
      decision?: 'APPROVED' | 'REJECTED' | 'MODIFICATION_REQUESTED';
      comments?: string;
    };

    if (!decision || !['APPROVED', 'REJECTED', 'MODIFICATION_REQUESTED'].includes(decision)) {
      res.status(400).json({ error: 'Valid decision (APPROVED, REJECTED, or MODIFICATION_REQUESTED) is required.' });
      return;
    }

    if (decision === 'REJECTED' && (!comments || comments.trim().length < 5)) {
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
        `).run(requestId, req.user!.id, decision, String(comments || '').trim());

        db.prepare(`
          INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id)
          VALUES ('Inventory Manager', ?, ?, 'WARNING', 'purchase_request', ?)
        `).run(
          `Proposal ${decision === 'REJECTED' ? 'Rejected' : 'Modification Requested'}: ${pr.product_name}`,
          `${req.user!.full_name} marked ${pr.request_number} as ${decision}: ${String(comments || '').trim()}`,
          requestId
        );

        logAudit({
          userId: req.user!.id,
          userEmail: req.user!.email,
          userRole: req.user!.role,
          action: `PROPOSAL_${decision}`,
          entityType: 'PURCHASE_REQUEST',
          entityId: pr.request_number,
          details: { comments: String(comments || '').trim() },
        });
      });

      res.json({ ok: true, decision, poNumber: null });
      return;
    }

    // APPROVED -> Verify selected quotation and issue official PO atomically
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

    // Send PO email if SMTP is configured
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
          <li>Expected Delivery: ${expectedDelivery}</li>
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
      `).run(requestId, req.user!.id, String(comments || 'Approved for official PO issuance.').trim());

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

apiRouter.get('/purchase-orders', requireAuth, (_req: AuthRequest, res: Response) => {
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

apiRouter.get('/purchase-orders/:id/document', requireAuth, (req: AuthRequest, res: Response) => {
  const poId = Number(req.params.id);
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

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${String(po.po_number)}.html"`);
  res.send(html);
});

apiRouter.patch('/purchase-orders/:id/status', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee', 'Purchase Manager'), (req: AuthRequest, res: Response) => {
  const poId = Number(req.params.id);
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

apiRouter.post('/purchase-orders/:id/receive', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
  try {
    const poId = Number(req.params.id);
    const { verified_qty, damaged_qty, batch_number, expiry_date, notes } = req.body as {
      verified_qty?: number;
      damaged_qty?: number;
      batch_number?: string;
      expiry_date?: string;
      notes?: string;
    };

    const verified = Number(verified_qty ?? 0);
    const damaged = Number(damaged_qty ?? 0);
    const totalReceived = verified + damaged;

    if (!Number.isFinite(verified) || !Number.isFinite(damaged) || verified < 0 || damaged < 0 || totalReceived <= 0) {
      res.status(400).json({ error: 'Valid non-negative verified and damaged quantities totaling > 0 are required.' });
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
      const batchNum = batch_number?.trim() || generateDocNumber('BCH');

      db.prepare(`
        INSERT INTO goods_receipts (
          receipt_number, purchase_order_id, product_id, batch_number,
          received_qty, verified_qty, damaged_qty, expiry_date, notes, received_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(receiptNum, po.id, po.product_id, batchNum, totalReceived, verified, damaged, expiry_date || null, String(notes || '').trim(), req.user!.id);

      let newStockLevel: number | null = null;
      if (verified > 0) {
        const prod = db.prepare('SELECT current_quantity FROM products WHERE id = ?').get(po.product_id) as { current_quantity: number };
        const prev = prod.current_quantity;
        newStockLevel = Number((prev + verified).toFixed(4));

        const batchId = Number(
          db.prepare(`
            INSERT INTO inventory_batches (product_id, batch_number, quantity, remaining_quantity, unit_cost, received_date, expiry_date, status)
            VALUES (?, ?, ?, ?, ?, date('now'), ?, 'ACTIVE')
          `).run(po.product_id, batchNum, verified, verified, po.unit_price, expiry_date || null).lastInsertRowid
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

// ==========================================
// 7. DEMAND FORECASTING
// ==========================================

apiRouter.get('/forecasting/:productId', requireAuth, (req: AuthRequest, res: Response) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    const forecast = generateProductForecast(productId);
    res.json(forecast);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Forecast generation failed.' });
  }
});

// ==========================================
// 8. WASTE MANAGEMENT & EXPIRY (FEFO)
// ==========================================

apiRouter.get('/wastage', requireAuth, (_req: AuthRequest, res: Response) => {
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

apiRouter.post('/wastage', requireAuth, requireRoles('Administrator', 'Inventory Manager', 'Warehouse Employee'), (req: AuthRequest, res: Response) => {
  try {
    const { product_id, wastage_type, quantity, reason, deduct_from_stock } = req.body as {
      product_id?: number;
      wastage_type?: 'DAMAGED' | 'EXPIRED' | 'UNUSED' | 'DISCARDED';
      quantity?: number;
      reason?: string;
      deduct_from_stock?: boolean;
    };

    if (!product_id || !wastage_type || !['DAMAGED', 'EXPIRED', 'UNUSED', 'DISCARDED'].includes(wastage_type)) {
      res.status(400).json({ error: 'Valid product_id and wastage_type are required.' });
      return;
    }

    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      res.status(400).json({ error: 'Wastage quantity must be greater than zero.' });
      return;
    }

    if (deduct_from_stock !== false) {
      const result = recordStockMovement({
        productId: Number(product_id),
        transactionType: 'STOCK_OUT',
        subType: wastage_type,
        quantity: qty,
        reason: String(reason || `${wastage_type} reported`).trim(),
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
      });
      res.status(201).json({ ok: true, result });
      return;
    }

    const prod = db.prepare('SELECT id, unit_cost FROM products WHERE id = ?').get(Number(product_id)) as { id: number; unit_cost: number } | undefined;
    if (!prod) {
      res.status(404).json({ error: 'Material not found.' });
      return;
    }

    const totalCost = Number((qty * prod.unit_cost).toFixed(2));
    db.prepare(`
      INSERT INTO wastage_records (product_id, wastage_type, quantity, unit_cost, total_cost, reason, reported_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(prod.id, wastage_type, qty, prod.unit_cost, totalCost, String(reason || '').trim(), req.user!.id);

    res.status(201).json({ ok: true, totalCost });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to log wastage.' });
  }
});

// ==========================================
// 9. GEMINI AI ASSISTANT
// ==========================================

apiRouter.post('/ai/ask', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { question } = req.body as { question?: string };
    if (!question || question.trim().length < 2) {
      res.status(400).json({ error: 'Please enter a valid inventory or procurement question.' });
      return;
    }

    const result = await askGeminiInventoryAssistant({
      question: question.trim(),
      userRole: req.user!.role,
      userName: req.user!.full_name,
    });

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'AI_ASSISTANT_QUERY',
      entityType: 'GEMINI_AI',
      details: { questionLength: question.trim().length },
    });

    res.json(result);
  } catch (err) {
    console.error('Gemini AI error:', err);
    const statusCode = err instanceof GeminiServiceError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Gemini AI query failed.' });
  }
});

// ==========================================
// 10. NOTIFICATIONS, ADMIN USERS & AUDIT LOGS
// ==========================================

apiRouter.get('/notifications', requireAuth, (req: AuthRequest, res: Response) => {
  const rows = db.prepare(`
    SELECT * FROM notifications
    WHERE (target_role IS NULL OR target_role = ? OR ? = 'Administrator')
    ORDER BY is_read ASC, created_at DESC, id DESC
    LIMIT 40
  `).all(req.user!.role, req.user!.role);
  res.json({ notifications: rows });
});

apiRouter.post('/notifications/:id/read', requireAuth, (req: AuthRequest, res: Response) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

apiRouter.get('/admin/roles', requireAuth, (_req: AuthRequest, res: Response) => {
  const roles = db.prepare('SELECT id, name, description, permissions_json FROM roles ORDER BY id ASC').all();
  res.json({ roles });
});

apiRouter.get('/admin/users', requireAuth, requireRoles('Administrator'), (_req: AuthRequest, res: Response) => {
  const users = db.prepare(`
    SELECT u.id, u.email, u.full_name, u.department, u.is_active, u.created_at,
           r.id AS role_id, r.name AS role_name
    FROM users u
    JOIN roles r ON r.id = u.role_id
    ORDER BY u.id ASC
  `).all();
  res.json({ users });
});

apiRouter.post('/admin/users', requireAuth, requireRoles('Administrator'), (req: AuthRequest, res: Response) => {
  try {
    const { email, full_name, password, role_id, department } = req.body as {
      email?: string;
      full_name?: string;
      password?: string;
      role_id?: number;
      department?: string;
    };

    if (!email || !email.includes('@') || !full_name || !password || password.length < 8 || !role_id) {
      res.status(400).json({ error: 'Valid email, name, role, and password (>= 8 chars) are required.' });
      return;
    }

    const hash = hashPassword(password);
    const info = db.prepare(`
      INSERT INTO users (email, full_name, password_hash, role_id, department)
      VALUES (?, ?, ?, ?, ?)
    `).run(email.toLowerCase().trim(), full_name.trim(), hash, Number(role_id), String(department || 'Operations').trim());

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'USER_CREATED',
      entityType: 'USER',
      entityId: Number(info.lastInsertRowid),
      details: { email: email.toLowerCase().trim(), role_id },
    });

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create user.';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

apiRouter.patch('/admin/users/:id', requireAuth, requireRoles('Administrator'), (req: AuthRequest, res: Response) => {
  const userId = Number(req.params.id);
  const { role_id, is_active } = req.body as { role_id?: number; is_active?: boolean };

  const existing = db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId) as { id: number; email: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  if (role_id !== undefined) {
    db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(Number(role_id), userId);
  }
  if (is_active !== undefined) {
    db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(is_active ? 1 : 0, userId);
  }

  logAudit({
    userId: req.user!.id,
    userEmail: req.user!.email,
    userRole: req.user!.role,
    action: 'USER_UPDATED',
    entityType: 'USER',
    entityId: userId,
    details: { role_id, is_active },
  });

  res.json({ ok: true });
});

apiRouter.get('/admin/audit-logs', requireAuth, requireRoles('Administrator', 'Purchase Manager'), (req: AuthRequest, res: Response) => {
  const limit = Math.min(250, Math.max(20, Number(req.query.limit || 100)));
  const logs = db.prepare(`
    SELECT * FROM audit_logs
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `).all(limit);
  res.json({ logs, emailIntegration: getEmailIntegrationStatus() });
});
