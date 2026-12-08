import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tempDbPath = path.join(os.tmpdir(), `smartstock-int-${process.pid}-${Date.now()}.db`);
process.env.SQLITE_DB_PATH = tempDbPath;

const { createApp } = await import('../src/server/app.ts');

let server: Server;
let baseUrl = '';
let adminToken = '';
let invToken = '';
let whToken = '';
let pmToken = '';

async function apiJson<T = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T; headers: Headers }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const app = await createApp({ enableVite: false });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Bootstrap workspace with demo team
  const boot = await apiJson<{ token: string }>('/auth/bootstrap', {
    method: 'POST',
    body: {
      email: 'admin.test@smartstock.local',
      fullName: 'Test Administrator',
      password: 'Password!2026',
      createDemoTeam: true,
    },
  });
  assert.equal(boot.status, 201);
  adminToken = boot.data.token;

  const loginInv = await apiJson<{ token: string }>('/auth/login', {
    method: 'POST',
    body: { email: 'inventory@smartstock.local', password: 'Password!2026' },
  });
  invToken = loginInv.data.token;

  const loginWh = await apiJson<{ token: string }>('/auth/login', {
    method: 'POST',
    body: { email: 'warehouse@smartstock.local', password: 'Password!2026' },
  });
  whToken = loginWh.data.token;

  const loginPm = await apiJson<{ token: string }>('/auth/login', {
    method: 'POST',
    body: { email: 'purchase.head@smartstock.local', password: 'Password!2026' },
  });
  pmToken = loginPm.data.token;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${tempDbPath}${suffix}`);
    } catch {
      // ignore missing cleanup files
    }
  }
});

describe('End-to-End Inventory, Procurement, RBAC Approval & Receiving Flow', () => {
  let createdProductId = 0;
  let createdPrId = 0;
  let createdQuoteId = 0;
  let createdPoId = 0;

  it('creates a new material, calculates reorder point, and prevents negative stock-out', async () => {
    const created = await apiJson<{ id: number; reorderPoint: number }>('/inventory', {
      method: 'POST',
      token: invToken,
      body: {
        sku: 'MAT-TEST-9001',
        name: 'Test Alloy <Bar> & Rod',
        category_id: 1,
        unit: 'kg',
        current_quantity: 200,
        min_stock_level: 50,
        target_stock_level: 500,
        safety_stock: 40,
        avg_daily_consumption: 12,
        lead_time_days: 5,
        unit_cost: 15,
        preferred_supplier_id: 1,
        description: 'Spec <test>',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reorderPoint, 100); // 12*5 + 40
    createdProductId = created.data.id;

    // Exceeding available stock must fail cleanly
    const overOut = await apiJson<{ error: string }>('/stock-movements', {
      method: 'POST',
      token: whToken,
      body: {
        product_id: createdProductId,
        transaction_type: 'STOCK_OUT',
        sub_type: 'MANUFACTURING_CONSUMPTION',
        quantity: 250,
        reason: 'Excess draw test',
      },
    });
    assert.equal(overOut.status, 400);
    assert.match(overOut.data.error, /Insufficient stock/);
  });

  it('triggers automated Purchase Request on low-stock movement and blocks duplicate PRs', async () => {
    const stockOut = await apiJson<{
      resultingStock: number;
      monitoring: { status: string; createdRequestId: number | null };
    }>('/stock-movements', {
      method: 'POST',
      token: whToken,
      body: {
        product_id: createdProductId,
        transaction_type: 'STOCK_OUT',
        sub_type: 'MANUFACTURING_CONSUMPTION',
        quantity: 120,
        reason: 'Line 1 production run',
      },
    });
    assert.equal(stockOut.status, 201);
    assert.equal(stockOut.data.resultingStock, 80); // Below ROP 100
    assert.equal(stockOut.data.monitoring.status, 'LOW_STOCK');
    assert.ok(stockOut.data.monitoring.createdRequestId);
    createdPrId = stockOut.data.monitoring.createdRequestId!;

    // Attempting a manual duplicate PR for the same product must be rejected with 409
    const dupPr = await apiJson<{ error: string }>('/procurement/requests', {
      method: 'POST',
      token: invToken,
      body: { product_id: createdProductId, requested_qty: 100, priority: 'HIGH' },
    });
    assert.equal(dupPr.status, 409);
    assert.match(dupPr.data.error, /Duplicate procurement prevented/);
  });

  it('completes RFQ dispatch, quotation calculation, proposal submission, and enforces RBAC on approval', async () => {
    const rfqRes = await apiJson<{ rfqNumber: string; emailStatus: string }>(
      `/procurement/requests/${createdPrId}/send-rfq`,
      {
        method: 'POST',
        token: invToken,
        body: { supplier_id: 1, requested_delivery_date: '2026-12-30' },
      }
    );
    assert.equal(rfqRes.status, 201);
    assert.equal(rfqRes.data.emailStatus, 'PENDING_MANUAL');

    const qtRes = await apiJson<{ id: number; quotation_number: string; total_price: number }>(
      '/procurement/quotations',
      {
        method: 'POST',
        token: invToken,
        body: {
          purchase_request_id: createdPrId,
          supplier_id: 1,
          quoted_qty: 420,
          unit_price: 14.5,
          tax_rate: 10,
          delivery_lead_days: 5,
          notes: 'Contract test rate',
        },
      }
    );
    assert.equal(qtRes.status, 201);
    assert.equal(qtRes.data.total_price, 6699); // 420 * 14.5 * 1.10
    createdQuoteId = qtRes.data.id;

    const propRes = await apiJson<{ ok: boolean; status: string }>(
      `/procurement/requests/${createdPrId}/submit-proposal`,
      {
        method: 'POST',
        token: invToken,
        body: {
          quotation_id: createdQuoteId,
          justification: 'Best quoted rate below standard unit cost.',
        },
      }
    );
    assert.equal(propRes.status, 200);
    assert.equal(propRes.data.status, 'PROPOSAL_PENDING');

    // Warehouse Employee & Inventory Manager must be blocked (403) from approving POs
    const whApprove = await apiJson<{ error: string }>(`/approvals/${createdPrId}/decide`, {
      method: 'POST',
      token: whToken,
      body: { decision: 'APPROVED', comments: 'Attempted unauthorized approval' },
    });
    assert.equal(whApprove.status, 403);

    const invApprove = await apiJson<{ error: string }>(`/approvals/${createdPrId}/decide`, {
      method: 'POST',
      token: invToken,
      body: { decision: 'APPROVED', comments: 'Attempted unauthorized approval' },
    });
    assert.equal(invApprove.status, 403);

    // Purchase Manager (or Administrator) CAN authorize official PO creation
    const pmApprove = await apiJson<{ ok: boolean; poId: number; poNumber: string }>(
      `/approvals/${createdPrId}/decide`,
      {
        method: 'POST',
        token: pmToken,
        body: { decision: 'APPROVED', comments: 'Authorized for production schedule.' },
      }
    );
    assert.equal(pmApprove.status, 201);
    assert.equal(pmApprove.data.ok, true);
    assert.ok(pmApprove.data.poNumber.startsWith('PO-'));
    createdPoId = pmApprove.data.poId;
  });

  it('escapes HTML safely in downloadable PO documents and updates stock on Goods Receipt', async () => {
    const docRes = await fetch(`${baseUrl}/api/purchase-orders/${createdPoId}/document`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(docRes.status, 200);
    const html = await docRes.text();
    assert.match(html, /Test Alloy &lt;Bar&gt; &amp; Rod/);
    assert.doesNotMatch(html, /Test Alloy <Bar>/);

    // Partial Goods Receipt: 300 good + 20 damaged = 320 of 420 ordered
    const grn1 = await apiJson<{ newPoStatus: string; newStockLevel: number }>(
      `/purchase-orders/${createdPoId}/receive`,
      {
        method: 'POST',
        token: whToken,
        body: {
          verified_qty: 300,
          damaged_qty: 20,
          batch_number: 'BCH-TEST-01',
          notes: 'Partial shipment',
        },
      }
    );
    assert.equal(grn1.status, 201);
    assert.equal(grn1.data.newPoStatus, 'PARTIALLY_RECEIVED');
    assert.equal(grn1.data.newStockLevel, 380); // 80 + 300

    // Final Goods Receipt: remaining 100
    const grn2 = await apiJson<{ newPoStatus: string; newStockLevel: number }>(
      `/purchase-orders/${createdPoId}/receive`,
      {
        method: 'POST',
        token: whToken,
        body: {
          verified_qty: 100,
          damaged_qty: 0,
          batch_number: 'BCH-TEST-02',
          notes: 'Final shipment',
        },
      }
    );
    assert.equal(grn2.status, 201);
    assert.equal(grn2.data.newPoStatus, 'FULLY_RECEIVED');
    assert.equal(grn2.data.newStockLevel, 480);
  });

  it('computes honest demand forecasts (READY >= 7 days vs INSUFFICIENT_DATA < 7 days)', async () => {
    // Seeded Plastic Granules (productId=1) has 30 days of historical consumption
    const readyForecast = await apiJson<{ status: string; dataPointsCount: number; forecastSeries: unknown[] }>(
      '/forecasting/1',
      { token: invToken }
    );
    assert.equal(readyForecast.status, 200);
    assert.equal(readyForecast.data.status, 'READY');
    assert.ok(readyForecast.data.dataPointsCount >= 7);
    assert.equal(readyForecast.data.forecastSeries.length, 30);

    // Newly created material only has 1 day of consumption -> INSUFFICIENT_DATA
    const lowDataForecast = await apiJson<{ status: string; forecastSeries: unknown[] }>(
      `/forecasting/${createdProductId}`,
      { token: invToken }
    );
    assert.equal(lowDataForecast.status, 200);
    assert.equal(lowDataForecast.data.status, 'INSUFFICIENT_DATA');
    assert.equal(lowDataForecast.data.forecastSeries.length, 0);
  });
});
