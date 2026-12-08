import { db, runInTransaction } from './db.ts';
import { hashPassword } from './auth.ts';

function isoDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function dateDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function ensureBaseRolesAndCatalog(): void {
  const roleCount = db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number };
  if (roleCount.cnt === 0) {
    const insertRole = db.prepare('INSERT INTO roles (name, description, permissions_json) VALUES (?, ?, ?)');
    insertRole.run(
      'Administrator',
      'System governance, user and role management, supplier & inventory administration, approval authority, and full reports.',
      JSON.stringify(['manage_users', 'manage_settings', 'manage_inventory', 'manage_suppliers', 'review_proposals', 'approve_po', 'reject_po', 'request_modification', 'view_reports', 'view_audit'])
    );
    insertRole.run(
      'Inventory Manager',
      'Stock and supplier management, alerts, forecasting analytics, and procurement proposal preparation.',
      JSON.stringify(['manage_inventory', 'manage_suppliers', 'view_alerts', 'view_analytics', 'manage_rfq', 'create_proposal', 'record_stock', 'record_wastage'])
    );
    insertRole.run(
      'Warehouse Employee',
      'Floor inventory visibility, stock-in/stock-out recording, goods receipt verification, and wastage reporting.',
      JSON.stringify(['view_inventory', 'record_stock', 'receive_goods', 'record_wastage'])
    );
    insertRole.run(
      'Purchase Manager',
      'Executive procurement authority: review quotations, approve/reject proposals, request modifications, authorize POs.',
      JSON.stringify(['review_proposals', 'approve_po', 'reject_po', 'request_modification', 'view_reports', 'view_inventory'])
    );
  }
}

export function bootstrapWorkspaceUsers(adminEmail: string, adminName: string, workspacePassword: string, createDemoTeam: boolean): void {
  ensureBaseRolesAndCatalog();
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  if (userCount.cnt > 0) {
    throw new Error('Workspace has already been initialized.');
  }

  runInTransaction(() => {
    const getRoleId = (name: string) => {
      const row = db.prepare('SELECT id FROM roles WHERE name = ?').get(name) as { id: number } | undefined;
      if (!row) throw new Error(`Missing role ${name}`);
      return row.id;
    };

    const insertUser = db.prepare(
      'INSERT INTO users (email, full_name, password_hash, role_id, department) VALUES (?, ?, ?, ?, ?)'
    );

    const passwordHash = hashPassword(workspacePassword);
    const adminId = Number(
      insertUser.run(adminEmail.toLowerCase().trim(), adminName.trim(), passwordHash, getRoleId('Administrator'), 'IT & Plant Governance').lastInsertRowid
    );

    let invMgrId = adminId;
    let warehouseId = adminId;
    let purchaseMgrId = adminId;

    if (createDemoTeam) {
      invMgrId = Number(
        insertUser.run('inventory@smartstock.local', 'Rohan Mehta', passwordHash, getRoleId('Inventory Manager'), 'Inventory & Planning').lastInsertRowid
      );
      warehouseId = Number(
        insertUser.run('warehouse@smartstock.local', 'Arjun Nair', passwordHash, getRoleId('Warehouse Employee'), 'Floor Warehouse B').lastInsertRowid
      );
      purchaseMgrId = Number(
        insertUser.run('purchase.head@smartstock.local', 'Kavita Sharma', passwordHash, getRoleId('Purchase Manager'), 'Executive Procurement').lastInsertRowid
      );
    }

    seedIndustrialDemoData({ adminId, invMgrId, warehouseId, purchaseMgrId });
  });
}

export function seedIndustrialDemoData(userIds: {
  adminId: number;
  invMgrId: number;
  warehouseId: number;
  purchaseMgrId: number;
}): void {
  const existingProducts = db.prepare('SELECT COUNT(*) AS cnt FROM products').get() as { cnt: number };
  if (existingProducts.cnt > 0) return;

  // Categories
  const insertCat = db.prepare('INSERT INTO categories (name, description) VALUES (?, ?)');
  const catIds = {
    metals: Number(insertCat.run('Raw Metals', 'Cold-rolled steel, extruded aluminium, copper conductors').lastInsertRowid),
    polymers: Number(insertCat.run('Polymers & Resins', 'Injection molding granules, industrial adhesives, elastomers').lastInsertRowid),
    electronics: Number(insertCat.run('Electronic Components', 'PCBs, microcontrollers, industrial sensors, valves').lastInsertRowid),
    packaging: Number(insertCat.run('Packaging Materials', 'Corrugated cartons, protective inserts, pallet wraps').lastInsertRowid),
    consumables: Number(insertCat.run('Lubricants & Consumables', 'CNC machine oils, coatings, stainless fasteners').lastInsertRowid),
  };

  // Suppliers (6 suppliers with example non-real .example addresses)
  const insertSup = db.prepare(`
    INSERT INTO suppliers (supplier_code, company_name, contact_person, email, phone, address, payment_terms, status, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const supIds = {
    apexPolymers: Number(insertSup.run('SUP-101', 'Apex Polymers & Resins Ltd', 'Vikram Patel', 'orders@apexpolymers.example', '+1-555-0101', '14 Polymer Industrial Estate, West Zone', 'Net 30', 'PREFERRED', 4.8).lastInsertRowid),
    bharatMetals: Number(insertSup.run('SUP-102', 'Apex Steel & Alloys Corp', 'Suresh Iyer', 'rfq@apexsteel.example', '+1-555-0102', '88 Heavy Foundry Road, Sector 4', 'Net 45', 'PREFERRED', 4.7).lastInsertRowid),
    precisionElectro: Number(insertSup.run('SUP-103', 'Precision Electro-Components', 'Neha Kapoor', 'sales@precisionelectro.example', '+1-555-0103', '22 Tech Hardware Park, Wing C', 'Net 30', 'ACTIVE', 4.6).lastInsertRowid),
    vanguardFluids: Number(insertSup.run('SUP-104', 'Vanguard Industrial Fluids', 'Marcus Chen', 'dispatch@vanguardfluids.example', '+1-555-0104', '7 Petrochem Logistics Hub', 'Net 15', 'ACTIVE', 4.4).lastInsertRowid),
    safePack: Number(insertSup.run('SUP-105', 'SafePack Corrugated Systems', 'Elena Rostova', 'quotes@safepack.example', '+1-555-0105', '310 Freight Corridor, Gate 2', 'Net 30', 'PREFERRED', 4.9).lastInsertRowid),
    meridianSupply: Number(insertSup.run('SUP-106', 'Meridian Polymer Traders', 'David Kim', 'desk@meridianpolymers.example', '+1-555-0106', '54 Harbor Trade Center', 'Net 30', 'ACTIVE', 4.3).lastInsertRowid),
  };

  // 12 Industrial Materials
  // Reorder point = ceil(avg_daily * lead_time + safety_stock)
  const insertProd = db.prepare(`
    INSERT INTO products (
      sku, name, category_id, description, unit, current_quantity, min_stock_level,
      target_stock_level, safety_stock, reorder_point, avg_daily_consumption,
      preferred_supplier_id, unit_cost, lead_time_days, is_perishable
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const productsSeed = [
    {
      key: 'plasticGranules',
      sku: 'MAT-1001',
      name: 'Plastic Granules (HDPE Grade)',
      cat: catIds.polymers,
      desc: 'High-density polyethylene injection molding resin pellets, MFI 8.0 g/10min',
      unit: 'kg',
      qty: 180, // LOW STOCK vs ROP 350! Key Demo Material
      min: 200,
      target: 1000,
      safety: 150,
      daily: 40,
      lead: 5, // ROP = 40*5 + 150 = 350
      sup: supIds.apexPolymers,
      cost: 1.85,
      perish: 0,
    },
    {
      key: 'steelSheets',
      sku: 'MAT-1002',
      name: 'Cold-Rolled Steel Sheets (2mm)',
      cat: catIds.metals,
      desc: 'CRCA mild steel sheet 1220x2440mm, 2.0mm gauge for enclosure stamping',
      unit: 'sheets',
      qty: 420,
      min: 120,
      target: 600,
      safety: 80,
      daily: 22,
      lead: 7, // ROP = 234
      sup: supIds.bharatMetals,
      cost: 42.5,
      perish: 0,
    },
    {
      key: 'aluminiumRods',
      sku: 'MAT-1003',
      name: '6061 Aluminium Rods (25mm)',
      cat: catIds.metals,
      desc: '6061-T6 extruded aerospace-grade aluminium round bar, 3m length',
      unit: 'rods',
      qty: 85, // LOW STOCK vs ROP 190 (Pending Manager Approval demo)
      min: 90,
      target: 400,
      safety: 70,
      daily: 15,
      lead: 8, // ROP = 190
      sup: supIds.bharatMetals,
      cost: 28.0,
      perish: 0,
    },
    {
      key: 'packagingBoxes',
      sku: 'MAT-1004',
      name: 'Packaging Boxes (5-Ply Corrugated)',
      cat: catIds.packaging,
      desc: 'Heavy-duty export corrugated shipping cartons 450x350x300mm',
      unit: 'units',
      qty: 1450,
      min: 400,
      target: 2000,
      safety: 250,
      daily: 85,
      lead: 4, // ROP = 590
      sup: supIds.safePack,
      cost: 1.45,
      perish: 0,
    },
    {
      key: 'machineOil',
      sku: 'MAT-1005',
      name: 'Machine Oil (ISO VG 46 Hydraulic)',
      cat: catIds.consumables,
      desc: 'Anti-wear synthetic hydraulic & CNC spindle lubrication fluid',
      unit: 'liters',
      qty: 0, // OUT OF STOCK!
      min: 80,
      target: 400,
      safety: 60,
      daily: 14,
      lead: 5, // ROP = 130
      sup: supIds.vanguardFluids,
      cost: 6.4,
      perish: 1,
    },
    {
      key: 'electronicComponents',
      sku: 'MAT-1006',
      name: 'Electronic Components (MCU Control Boards)',
      cat: catIds.electronics,
      desc: 'Assembled 32-bit industrial PLC controller PCB module with CAN bus',
      unit: 'units',
      qty: 310,
      min: 100,
      target: 500,
      safety: 60,
      daily: 16,
      lead: 10, // ROP = 220
      sup: supIds.precisionElectro,
      cost: 34.0,
      perish: 0,
    },
    {
      key: 'copperWire',
      sku: 'MAT-1007',
      name: 'Copper Winding Wire (18 AWG Enameled)',
      cat: catIds.metals,
      desc: 'Class H thermal-rated enameled magnet copper spool',
      unit: 'kg',
      qty: 265,
      min: 90,
      target: 450,
      safety: 50,
      daily: 18,
      lead: 6, // ROP = 158
      sup: supIds.bharatMetals,
      cost: 12.9,
      perish: 0,
    },
    {
      key: 'epoxyResin',
      sku: 'MAT-1008',
      name: 'Epoxy Resin Adhesive (2-Part Industrial)',
      cat: catIds.polymers,
      desc: 'High-shear structural bonding epoxy kit, shelf life 12 months',
      unit: 'liters',
      qty: 140,
      min: 40,
      target: 220,
      safety: 30,
      daily: 7,
      lead: 6, // ROP = 72
      sup: supIds.apexPolymers,
      cost: 19.5,
      perish: 1,
    },
    {
      key: 'ssFasteners',
      sku: 'MAT-1009',
      name: 'Stainless Steel Fasteners (M8 Hex Kit)',
      cat: catIds.consumables,
      desc: 'SS316 marine-grade M8x25mm bolts with locking flange nuts (100pc pack)',
      unit: 'packs',
      qty: 520,
      min: 150,
      target: 800,
      safety: 100,
      daily: 28,
      lead: 4, // ROP = 212
      sup: supIds.safePack,
      cost: 5.2,
      perish: 0,
    },
    {
      key: 'vitonGaskets',
      sku: 'MAT-1010',
      name: 'Viton Chemical Sealing Gaskets',
      cat: catIds.polymers,
      desc: 'Fluoroelastomer high-temperature O-ring & flange gasket set',
      unit: 'units',
      qty: 110, // LOW STOCK vs ROP 190
      min: 100,
      target: 600,
      safety: 70,
      daily: 20,
      lead: 6, // ROP = 190
      sup: supIds.meridianSupply,
      cost: 3.75,
      perish: 1,
    },
    {
      key: 'powderPigment',
      sku: 'MAT-1011',
      name: 'Powder Coating Pigment (Slate Navy)',
      cat: catIds.consumables,
      desc: 'Electrostatic polyester powder coat RAL 5008 matte finish',
      unit: 'kg',
      qty: 340,
      min: 100,
      target: 500,
      safety: 60,
      daily: 14,
      lead: 5, // ROP = 130
      sup: supIds.vanguardFluids,
      cost: 9.8,
      perish: 1,
    },
    {
      key: 'pneumaticValves',
      sku: 'MAT-1012',
      name: 'Pneumatic Solenoid Valves (24V DC)',
      cat: catIds.electronics,
      desc: '5/2-way 1/4-inch NPT anodized manifold solenoid valve',
      unit: 'units',
      qty: 95,
      min: 30,
      target: 180,
      safety: 25,
      daily: 5,
      lead: 9, // ROP = 70
      sup: supIds.precisionElectro,
      cost: 46.0,
      perish: 0,
    },
  ];

  const prodIds: Record<string, number> = {};
  for (const p of productsSeed) {
    const rop = Math.ceil(p.daily * p.lead + p.safety);
    const id = Number(
      insertProd.run(
        p.sku,
        p.name,
        p.cat,
        p.desc,
        p.unit,
        p.qty,
        p.min,
        p.target,
        p.safety,
        rop,
        p.daily,
        p.sup,
        p.cost,
        p.lead,
        p.perish
      ).lastInsertRowid
    );
    prodIds[p.key] = id;
  }

  // Supplier Products catalog (multiple suppliers per key material for quotation comparisons)
  const insertSupProd = db.prepare(`
    INSERT INTO supplier_products (supplier_id, product_id, quoted_unit_price, lead_time_days, min_order_qty, is_preferred)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const p of productsSeed) {
    insertSupProd.run(p.sup, prodIds[p.key], p.cost, p.lead, 25, 1);
  }
  // Alternate suppliers for competitive RFQ comparisons
  insertSupProd.run(supIds.meridianSupply, prodIds.plasticGranules, 1.98, 6, 100, 0);
  insertSupProd.run(supIds.meridianSupply, prodIds.epoxyResin, 20.4, 7, 20, 0);
  insertSupProd.run(supIds.precisionElectro, prodIds.aluminiumRods, 29.5, 9, 50, 0);
  insertSupProd.run(supIds.apexPolymers, prodIds.vitonGaskets, 4.1, 7, 50, 0);

  // Inventory Batches (FIFO / FEFO including near-expiry batch)
  const insertBatch = db.prepare(`
    INSERT INTO inventory_batches (product_id, batch_number, quantity, remaining_quantity, unit_cost, received_date, expiry_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertBatch.run(prodIds.plasticGranules, 'BCH-HDPE-2601', 180, 180, 1.85, dateDaysFromNow(-22), null, 'ACTIVE');
  insertBatch.run(prodIds.steelSheets, 'BCH-CRCA-2602', 420, 420, 42.5, dateDaysFromNow(-15), null, 'ACTIVE');
  insertBatch.run(prodIds.aluminiumRods, 'BCH-AL6061-2603', 85, 85, 28.0, dateDaysFromNow(-18), null, 'ACTIVE');
  insertBatch.run(prodIds.epoxyResin, 'BCH-EPX-OLD', 45, 45, 19.5, dateDaysFromNow(-340), dateDaysFromNow(14), 'ACTIVE'); // Approaching expiry!
  insertBatch.run(prodIds.epoxyResin, 'BCH-EPX-NEW', 95, 95, 19.5, dateDaysFromNow(-30), dateDaysFromNow(280), 'ACTIVE');
  insertBatch.run(prodIds.vitonGaskets, 'BCH-VIT-2604', 110, 110, 3.75, dateDaysFromNow(-90), dateDaysFromNow(22), 'ACTIVE'); // Approaching expiry!
  insertBatch.run(prodIds.powderPigment, 'BCH-RAL-2605', 340, 340, 9.8, dateDaysFromNow(-40), dateDaysFromNow(210), 'ACTIVE');

  // 35 days of realistic Stock Transactions (for analytics & OLS regression forecasting)
  const insertTx = db.prepare(`
    INSERT INTO stock_transactions (
      transaction_code, product_id, transaction_type, sub_type, quantity,
      previous_stock, resulting_stock, unit_cost, reference_id, reason, performed_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let txSeq = 1000;
  // Generate daily manufacturing consumption for top 6 materials over 30 days
  const dailyPatterns = [
    { prodId: prodIds.plasticGranules, base: 38, variance: 9, cost: 1.85, startQty: 1320, restockDay: 18, restockQty: 400 },
    { prodId: prodIds.steelSheets, base: 21, variance: 5, cost: 42.5, startQty: 760, restockDay: 12, restockQty: 300 },
    { prodId: prodIds.aluminiumRods, base: 14, variance: 4, cost: 28.0, startQty: 510, restockDay: -1, restockQty: 0 },
    { prodId: prodIds.packagingBoxes, base: 82, variance: 15, cost: 1.45, startQty: 2600, restockDay: 10, restockQty: 1300 },
    { prodId: prodIds.machineOil, base: 14, variance: 3, cost: 6.4, startQty: 410, restockDay: -1, restockQty: 0 },
    { prodId: prodIds.electronicComponents, base: 15, variance: 4, cost: 34.0, startQty: 490, restockDay: 15, restockQty: 260 },
  ];

  for (const pat of dailyPatterns) {
    let running = pat.startQty;
    for (let day = 30; day >= 1; day--) {
      if (day === pat.restockDay && pat.restockQty > 0) {
        txSeq += 1;
        const prev = running;
        running += pat.restockQty;
        insertTx.run(
          `TXN-${txSeq}`,
          pat.prodId,
          'STOCK_IN',
          'PURCHASE_RECEIPT',
          pat.restockQty,
          prev,
          running,
          pat.cost,
          `PO-SEED-${txSeq}`,
          'Scheduled supplier replenishment delivery verified',
          userIds.warehouseId,
          isoDaysAgo(day)
        );
      }

      // Deterministic pseudo-variation per day
      const wave = Math.round(Math.sin(day * 0.65 + pat.prodId) * pat.variance + (30 - day) * 0.15);
      const consume = Math.max(4, pat.base + wave);
      const actualConsume = Math.min(consume, running);
      if (actualConsume > 0) {
        txSeq += 1;
        const prev = running;
        running = Math.max(0, running - actualConsume);
        insertTx.run(
          `TXN-${txSeq}`,
          pat.prodId,
          'STOCK_OUT',
          'MANUFACTURING_CONSUMPTION',
          actualConsume,
          prev,
          running,
          pat.cost,
          `JOB-${3100 + day}`,
          'Production line shift consumption',
          userIds.warehouseId,
          isoDaysAgo(day)
        );
      }
    }
  }

  // Seed Purchase Requests, RFQs, Quotations, Proposals, Completed PO
  const insertPR = db.prepare(`
    INSERT INTO purchase_requests (
      request_number, product_id, requested_qty, current_stock_snapshot, reorder_point_snapshot,
      recommended_qty, priority, status, trigger_source, justification, requested_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 1. Aluminium Rods: PROPOSAL_PENDING (Waiting in Manager Approval Portal!)
  const prAlumId = Number(
    insertPR.run(
      'PR-2026-0101',
      prodIds.aluminiumRods,
      315,
      85,
      190,
      315,
      'HIGH',
      'PROPOSAL_PENDING',
      'AUTO_MONITOR',
      'Stock fell below reorder point (85 vs 190 rods). Preferred supplier Apex Steel & Alloys Corp quoted $27.40/rod with 7-day delivery; Meridian offered $29.50/rod.',
      userIds.invMgrId,
      isoDaysAgo(2),
      isoDaysAgo(1)
    ).lastInsertRowid
  );

  // 2. Machine Oil: DETECTED / RFQ_SENT (Out of stock critical alert)
  const prOilId = Number(
    insertPR.run(
      'PR-2026-0102',
      prodIds.machineOil,
      400,
      0,
      130,
      400,
      'CRITICAL',
      'RFQ_SENT',
      'AUTO_MONITOR',
      'Critical stockout detected on ISO VG 46 Hydraulic Machine Oil (0 L remaining). RFQ dispatched to Vanguard Industrial Fluids.',
      userIds.invMgrId,
      isoDaysAgo(1),
      isoDaysAgo(1)
    ).lastInsertRowid
  );

  // 3. Plastic Granules: DETECTED (Ready for full 10-step interactive demo scenario or immediate RFQ trigger!)
  // Let's seed it as 'DETECTED' so the user can step through Automated RFQ -> Quotation -> Proposal -> Manager Approval -> PO -> Goods Receipt, OR run the automated workflow in one click!
  const prPlasticId = Number(
    insertPR.run(
      'PR-2026-0103',
      prodIds.plasticGranules,
      820,
      180,
      350,
      820,
      'HIGH',
      'DETECTED',
      'AUTO_MONITOR',
      'HDPE Plastic Granules dropped to 180 kg (Reorder Point: 350 kg). Recommended replenishment: 820 kg to restore 1,000 kg target stock.',
      userIds.invMgrId,
      isoDaysAgo(0),
      isoDaysAgo(0)
    ).lastInsertRowid
  );

  // 4. Steel Sheets: COMPLETED PO example
  const prSteelId = Number(
    insertPR.run(
      'PR-2026-0100',
      prodIds.steelSheets,
      300,
      140,
      234,
      300,
      'MEDIUM',
      'COMPLETED',
      'AUTO_MONITOR',
      'Scheduled replenishment of Cold-Rolled Steel Sheets prior to monthly stamping batch.',
      userIds.invMgrId,
      isoDaysAgo(18),
      isoDaysAgo(12)
    ).lastInsertRowid
  );

  // RFQs
  const insertRfq = db.prepare(`
    INSERT INTO rfqs (
      rfq_number, purchase_request_id, supplier_id, product_id, required_qty,
      material_spec, requested_delivery_date, email_recipient, email_status, response_status, sent_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const rfqAlumId = Number(
    insertRfq.run(
      'RFQ-2026-0201',
      prAlumId,
      supIds.bharatMetals,
      prodIds.aluminiumRods,
      315,
      '6061-T6 extruded aluminium round bar, 25mm x 3m',
      dateDaysFromNow(7),
      'rfq@apexsteel.example',
      'PENDING_MANUAL',
      'QUOTED',
      isoDaysAgo(2),
      isoDaysAgo(2)
    ).lastInsertRowid
  );

  insertRfq.run(
    'RFQ-2026-0202',
    prOilId,
    supIds.vanguardFluids,
    prodIds.machineOil,
    400,
    'ISO VG 46 Anti-wear hydraulic & spindle fluid, 200L drums',
    dateDaysFromNow(5),
    'dispatch@vanguardfluids.example',
    'PENDING_MANUAL',
    'AWAITING',
    isoDaysAgo(1),
    isoDaysAgo(1)
  );

  const rfqSteelId = Number(
    insertRfq.run(
      'RFQ-2026-0199',
      prSteelId,
      supIds.bharatMetals,
      prodIds.steelSheets,
      300,
      'CRCA mild steel sheet 1220x2440mm, 2.0mm gauge',
      dateDaysFromNow(-12),
      'rfq@apexsteel.example',
      'PENDING_MANUAL',
      'QUOTED',
      isoDaysAgo(18),
      isoDaysAgo(18)
    ).lastInsertRowid
  );

  // Quotations (Multiple quotations for Aluminium Rods so Manager can compare!)
  const insertQuote = db.prepare(`
    INSERT INTO supplier_quotations (
      quotation_number, rfq_id, purchase_request_id, supplier_id, product_id,
      quoted_qty, unit_price, tax_rate, total_price, delivery_lead_days, valid_until, notes, is_selected, entered_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertQuote.run(
    'QT-2026-301',
    rfqAlumId,
    prAlumId,
    supIds.bharatMetals,
    prodIds.aluminiumRods,
    315,
    27.4,
    18.0,
    Number((315 * 27.4 * 1.18).toFixed(2)),
    7,
    dateDaysFromNow(14),
    'Volume discount applied ($27.40 vs list $28.00). Cert of Analysis included.',
    1,
    userIds.invMgrId,
    isoDaysAgo(1)
  );

  insertQuote.run(
    'QT-2026-302',
    rfqAlumId,
    prAlumId,
    supIds.precisionElectro,
    prodIds.aluminiumRods,
    315,
    29.5,
    18.0,
    Number((315 * 29.5 * 1.18).toFixed(2)),
    9,
    dateDaysFromNow(14),
    'Secondary distributor quotation.',
    0,
    userIds.invMgrId,
    isoDaysAgo(1)
  );

  const qtSteelId = Number(
    insertQuote.run(
      'QT-2026-298',
      rfqSteelId,
      prSteelId,
      supIds.bharatMetals,
      prodIds.steelSheets,
      300,
      42.0,
      18.0,
      Number((300 * 42.0 * 1.18).toFixed(2)),
      6,
      dateDaysFromNow(-5),
      'Confirmed mill batch delivery.',
      1,
      userIds.invMgrId,
      isoDaysAgo(17)
    ).lastInsertRowid
  );

  // Completed PO for Steel Sheets
  const poSteelId = Number(
    db.prepare(`
      INSERT INTO purchase_orders (
        po_number, purchase_request_id, quotation_id, supplier_id, approved_by, approved_at,
        total_amount, tax_amount, grand_total, expected_delivery_date, delivery_status, email_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'PO-2026-0891',
      prSteelId,
      qtSteelId,
      supIds.bharatMetals,
      userIds.purchaseMgrId,
      isoDaysAgo(16),
      12600.0,
      2268.0,
      14868.0,
      dateDaysFromNow(-12),
      'FULLY_RECEIVED',
      'PENDING_MANUAL',
      isoDaysAgo(16),
      isoDaysAgo(12)
    ).lastInsertRowid
  );

  db.prepare(`
    INSERT INTO purchase_order_items (purchase_order_id, product_id, ordered_qty, received_qty, unit_price, line_total)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(poSteelId, prodIds.steelSheets, 300, 300, 42.0, 12600.0);

  db.prepare(`
    INSERT INTO goods_receipts (receipt_number, purchase_order_id, product_id, batch_number, received_qty, verified_qty, damaged_qty, notes, received_by, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('GRN-2026-501', poSteelId, prodIds.steelSheets, 'BCH-CRCA-2602', 300, 300, 0, 'All 300 steel sheets inspected and stacked in Bay A-04.', userIds.warehouseId, isoDaysAgo(12));

  db.prepare(`
    INSERT INTO approval_history (purchase_request_id, manager_id, decision, comments, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(prSteelId, userIds.purchaseMgrId, 'APPROVED', 'Approved based on preferred steel mill rate and upcoming stamping run.', isoDaysAgo(16));

  // Wastage Records
  const insertWaste = db.prepare(`
    INSERT INTO wastage_records (product_id, wastage_type, quantity, unit_cost, total_cost, reason, reported_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertWaste.run(prodIds.epoxyResin, 'EXPIRED', 12, 19.5, 234.0, 'Hardener shelf-life expired prior to FEFO rotation audit', userIds.warehouseId, isoDaysAgo(9));
  insertWaste.run(prodIds.packagingBoxes, 'DAMAGED', 45, 1.45, 65.25, 'Moisture damage near loading dock bay 3 during monsoon', userIds.warehouseId, isoDaysAgo(5));
  insertWaste.run(prodIds.plasticGranules, 'DISCARDED', 18, 1.85, 33.3, 'Contaminated hopper purge batch during color changeover', userIds.warehouseId, isoDaysAgo(3));

  // Notifications
  const insertNotif = db.prepare(`
    INSERT INTO notifications (target_role, title, message, severity, entity_type, entity_id, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertNotif.run('Purchase Manager', 'Purchase Proposal Ready: 6061 Aluminium Rods', 'PR-2026-0101 ($10,184.58 incl. tax) from Apex Steel & Alloys Corp awaits your authorization.', 'WARNING', 'purchase_request', prAlumId, 0, isoDaysAgo(1));
  insertNotif.run('Inventory Manager', 'Out of Stock Alert: Machine Oil (ISO VG 46)', 'MAT-1005 reached 0 liters. PR-2026-0102 created and RFQ dispatched.', 'CRITICAL', 'product', prodIds.machineOil, 0, isoDaysAgo(1));
  insertNotif.run('Inventory Manager', 'Low Stock Alert: Plastic Granules (HDPE Grade)', 'MAT-1001 dropped to 180 kg (Reorder Point: 350 kg). PR-2026-0103 ready for RFQ dispatch.', 'WARNING', 'product', prodIds.plasticGranules, 0, isoDaysAgo(0));
  insertNotif.run('Inventory Manager', 'Batch Approaching Expiry: Epoxy Resin Adhesive', 'Batch BCH-EPX-OLD (45 liters) expires in 14 days. Prioritize FEFO issue.', 'WARNING', 'product', prodIds.epoxyResin, 0, isoDaysAgo(0));

  // Initial Audit log
  db.prepare(`
    INSERT INTO audit_logs (user_id, user_email, user_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userIds.adminId, 'system@smartstock.local', 'Administrator', 'WORKSPACE_SEEDED', 'SYSTEM', 'DEMO_DATA', JSON.stringify({ products: 12, suppliers: 6, prCount: 4 }), isoDaysAgo(0));
}
