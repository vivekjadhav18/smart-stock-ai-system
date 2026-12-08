import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'smartstock.db');
const dbPath = process.env.SQLITE_DB_PATH
  ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH)
  : DEFAULT_DB_PATH;

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA busy_timeout = 5000;');

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure if connection already rolled back
    }
    throw err;
  }
}

export function initializeSchema(): void {
  db.exec(`
    -- 1. Roles
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 2. Users
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role_id INTEGER NOT NULL REFERENCES roles(id),
      department TEXT NOT NULL DEFAULT 'Operations',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 3. Categories
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 4. Suppliers
    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_code TEXT NOT NULL UNIQUE,
      company_name TEXT NOT NULL,
      contact_person TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      payment_terms TEXT NOT NULL DEFAULT 'Net 30',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PREFERRED')),
      rating REAL NOT NULL DEFAULT 4.5 CHECK (rating >= 0 AND rating <= 5),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 5. Products (Inventory Items)
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL REFERENCES categories(id),
      description TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL,
      current_quantity REAL NOT NULL DEFAULT 0 CHECK (current_quantity >= 0),
      min_stock_level REAL NOT NULL DEFAULT 0 CHECK (min_stock_level >= 0),
      target_stock_level REAL NOT NULL DEFAULT 100 CHECK (target_stock_level >= 0),
      safety_stock REAL NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
      reorder_point REAL NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
      avg_daily_consumption REAL NOT NULL DEFAULT 0 CHECK (avg_daily_consumption >= 0),
      preferred_supplier_id INTEGER REFERENCES suppliers(id),
      unit_cost REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days >= 1),
      is_perishable INTEGER NOT NULL DEFAULT 0 CHECK (is_perishable IN (0, 1)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 6. Supplier Products
    CREATE TABLE IF NOT EXISTS supplier_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      quoted_unit_price REAL NOT NULL CHECK (quoted_unit_price >= 0),
      lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days >= 1),
      min_order_qty REAL NOT NULL DEFAULT 1 CHECK (min_order_qty >= 0),
      is_preferred INTEGER NOT NULL DEFAULT 0 CHECK (is_preferred IN (0, 1)),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (supplier_id, product_id)
    );

    -- 7. Inventory Batches (FIFO / FEFO)
    CREATE TABLE IF NOT EXISTS inventory_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      batch_number TEXT NOT NULL,
      quantity REAL NOT NULL CHECK (quantity >= 0),
      remaining_quantity REAL NOT NULL CHECK (remaining_quantity >= 0),
      unit_cost REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      received_date TEXT NOT NULL,
      expiry_date TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DEPLETED', 'EXPIRED', 'QUARANTINED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (product_id, batch_number)
    );

    -- 8. Stock Transactions
    CREATE TABLE IF NOT EXISTS stock_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_code TEXT NOT NULL UNIQUE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_id INTEGER REFERENCES inventory_batches(id),
      transaction_type TEXT NOT NULL CHECK (transaction_type IN ('STOCK_IN', 'STOCK_OUT')),
      sub_type TEXT NOT NULL,
      quantity REAL NOT NULL CHECK (quantity > 0),
      previous_stock REAL NOT NULL,
      resulting_stock REAL NOT NULL CHECK (resulting_stock >= 0),
      unit_cost REAL NOT NULL DEFAULT 0,
      reference_id TEXT DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      performed_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 9. Purchase Requests
    CREATE TABLE IF NOT EXISTS purchase_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_number TEXT NOT NULL UNIQUE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      requested_qty REAL NOT NULL CHECK (requested_qty > 0),
      current_stock_snapshot REAL NOT NULL,
      reorder_point_snapshot REAL NOT NULL,
      recommended_qty REAL NOT NULL,
      priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
      status TEXT NOT NULL DEFAULT 'DETECTED' CHECK (
        status IN (
          'DETECTED',
          'RFQ_SENT',
          'QUOTED',
          'PROPOSAL_PENDING',
          'APPROVED',
          'REJECTED',
          'MODIFICATION_REQUESTED',
          'PO_ISSUED',
          'COMPLETED',
          'CANCELLED'
        )
      ),
      trigger_source TEXT NOT NULL DEFAULT 'AUTO_MONITOR' CHECK (trigger_source IN ('AUTO_MONITOR', 'MANUAL')),
      justification TEXT NOT NULL DEFAULT '',
      requested_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 10. RFQs
    CREATE TABLE IF NOT EXISTS rfqs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rfq_number TEXT NOT NULL UNIQUE,
      purchase_request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      required_qty REAL NOT NULL CHECK (required_qty > 0),
      material_spec TEXT NOT NULL DEFAULT '',
      requested_delivery_date TEXT NOT NULL,
      email_recipient TEXT NOT NULL,
      email_status TEXT NOT NULL DEFAULT 'PENDING_MANUAL' CHECK (email_status IN ('SENT', 'PENDING_MANUAL', 'FAILED')),
      email_message_id TEXT DEFAULT '',
      response_status TEXT NOT NULL DEFAULT 'AWAITING' CHECK (response_status IN ('AWAITING', 'QUOTED', 'DECLINED')),
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 11. Supplier Quotations
    CREATE TABLE IF NOT EXISTS supplier_quotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_number TEXT NOT NULL UNIQUE,
      rfq_id INTEGER REFERENCES rfqs(id) ON DELETE SET NULL,
      purchase_request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quoted_qty REAL NOT NULL CHECK (quoted_qty > 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      tax_rate REAL NOT NULL DEFAULT 18.0 CHECK (tax_rate >= 0),
      total_price REAL NOT NULL CHECK (total_price >= 0),
      delivery_lead_days INTEGER NOT NULL DEFAULT 7 CHECK (delivery_lead_days >= 1),
      valid_until TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1)),
      entered_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 12. Purchase Orders (Strictly requires approved_by and approved_at)
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_number TEXT NOT NULL UNIQUE,
      purchase_request_id INTEGER NOT NULL UNIQUE REFERENCES purchase_requests(id),
      quotation_id INTEGER NOT NULL REFERENCES supplier_quotations(id),
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      approved_by INTEGER NOT NULL REFERENCES users(id),
      approved_at TEXT NOT NULL,
      total_amount REAL NOT NULL CHECK (total_amount >= 0),
      tax_amount REAL NOT NULL CHECK (tax_amount >= 0),
      grand_total REAL NOT NULL CHECK (grand_total >= 0),
      expected_delivery_date TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'PO_CREATED' CHECK (
        delivery_status IN (
          'PO_CREATED',
          'PO_SENT',
          'SUPPLIER_CONFIRMED',
          'DISPATCHED',
          'PARTIALLY_RECEIVED',
          'FULLY_RECEIVED',
          'DELAYED',
          'CANCELLED'
        )
      ),
      email_status TEXT NOT NULL DEFAULT 'PENDING_MANUAL' CHECK (email_status IN ('SENT', 'PENDING_MANUAL', 'FAILED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 13. Purchase Order Items
    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      ordered_qty REAL NOT NULL CHECK (ordered_qty > 0),
      received_qty REAL NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      line_total REAL NOT NULL CHECK (line_total >= 0)
    );

    -- 14. Goods Receipts
    CREATE TABLE IF NOT EXISTS goods_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_number TEXT NOT NULL,
      received_qty REAL NOT NULL CHECK (received_qty >= 0),
      verified_qty REAL NOT NULL CHECK (verified_qty >= 0),
      damaged_qty REAL NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
      expiry_date TEXT,
      notes TEXT NOT NULL DEFAULT '',
      received_by INTEGER NOT NULL REFERENCES users(id),
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 15. Approval History
    CREATE TABLE IF NOT EXISTS approval_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
      manager_id INTEGER NOT NULL REFERENCES users(id),
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED', 'MODIFICATION_REQUESTED')),
      comments TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 16. Wastage Records
    CREATE TABLE IF NOT EXISTS wastage_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_id INTEGER REFERENCES inventory_batches(id),
      wastage_type TEXT NOT NULL CHECK (wastage_type IN ('DAMAGED', 'EXPIRED', 'UNUSED', 'DISCARDED')),
      quantity REAL NOT NULL CHECK (quantity > 0),
      unit_cost REAL NOT NULL DEFAULT 0,
      total_cost REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      reported_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 17. Notifications
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      target_role TEXT,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
      entity_type TEXT DEFAULT '',
      entity_id INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 18. Audit Logs
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      user_email TEXT NOT NULL DEFAULT '',
      user_role TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Indexes for fast operational queries
    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(preferred_supplier_id);
    CREATE INDEX IF NOT EXISTS idx_tx_product_created ON stock_transactions(product_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_batches_product_expiry ON inventory_batches(product_id, expiry_date);
    CREATE INDEX IF NOT EXISTS idx_pr_product_status ON purchase_requests(product_id, status);
    CREATE INDEX IF NOT EXISTS idx_rfqs_pr ON rfqs(purchase_request_id);
    CREATE INDEX IF NOT EXISTS idx_quotes_pr ON supplier_quotations(purchase_request_id);
    CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_role_read ON notifications(target_role, is_read);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_batches_status_expiry ON inventory_batches(status, expiry_date, remaining_quantity);
    CREATE INDEX IF NOT EXISTS idx_po_delivery_status ON purchase_orders(delivery_status, created_at);
    CREATE INDEX IF NOT EXISTS idx_poi_product ON purchase_order_items(product_id, purchase_order_id);
    CREATE INDEX IF NOT EXISTS idx_wastage_product_type ON wastage_records(product_id, wastage_type);
    CREATE INDEX IF NOT EXISTS idx_users_email_active ON users(email, is_active);
  `);
}
