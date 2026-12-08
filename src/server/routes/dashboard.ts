import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.ts';
import { requireAuth } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import { getStockStatus } from '../services/procurement.ts';
import type { ProductRow } from '../services/procurement.ts';

export const dashboardRouter = Router();

dashboardRouter.get('/dashboard', requireAuth, (_req: AuthRequest, res: Response) => {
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
    const lowStockList: Array<{
      id: number;
      sku: string;
      name: string;
      current_quantity: number;
      reorder_point: number;
      unit: string;
      status: string;
    }> = [];

    for (const p of products) {
      const val = p.current_quantity * p.unit_cost;
      totalValue += val;
      availableUnits += p.current_quantity;
      const status = getStockStatus(p.current_quantity, p.reorder_point);
      if (status === 'OUT_OF_STOCK') {
        outOfStockCount += 1;
        lowStockList.push({
          id: p.id,
          sku: p.sku,
          name: p.name,
          current_quantity: p.current_quantity,
          reorder_point: p.reorder_point,
          unit: p.unit,
          status,
        });
      } else if (status === 'LOW_STOCK') {
        lowStockCount += 1;
        lowStockList.push({
          id: p.id,
          sku: p.sku,
          name: p.name,
          current_quantity: p.current_quantity,
          reorder_point: p.reorder_point,
          unit: p.unit,
          status,
        });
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

    const movementTrend = db.prepare(`
      SELECT substr(created_at, 1, 10) AS day,
        SUM(CASE WHEN transaction_type = 'STOCK_IN' THEN quantity ELSE 0 END) AS stockIn,
        SUM(CASE WHEN transaction_type = 'STOCK_OUT' THEN quantity ELSE 0 END) AS stockOut
      FROM stock_transactions
      WHERE created_at >= datetime('now', '-30 days')
      GROUP BY substr(created_at, 1, 10)
      ORDER BY day ASC
    `).all();

    const consumptionByMaterial = db.prepare(`
      SELECT p.name, SUM(st.quantity) AS consumed, SUM(st.quantity * st.unit_cost) AS value
      FROM stock_transactions st
      JOIN products p ON p.id = st.product_id
      WHERE st.transaction_type = 'STOCK_OUT' AND st.created_at >= datetime('now', '-30 days')
      GROUP BY p.id
      ORDER BY consumed DESC
      LIMIT 6
    `).all();

    const purchasingTrend = db.prepare(`
      SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS orders, COALESCE(SUM(grand_total), 0) AS spend
      FROM purchase_orders
      WHERE delivery_status != 'CANCELLED'
      GROUP BY substr(created_at, 1, 7)
      ORDER BY month ASC
    `).all();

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
