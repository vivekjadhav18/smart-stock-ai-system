# SmartStock AI — Industrial Inventory, Predictive Analytics & Automated Procurement Platform

## 1. Project Overview
**SmartStock AI** is a full-stack industrial inventory, demand forecasting, and automated supplier procurement platform designed for small and medium-sized manufacturing plants. It automates shortage detection, supplier identification, RFQ dispatch, quotation comparison, and delivery verification while enforcing **mandatory Purchase Manager authorization** before any official Purchase Order is issued.

## 2. Selected Vertical
**Campus & Industries: Building Smarter Ecosystems** — Industrial Manufacturing Supply Chain & Automated Procurement.

## 3. Real-World Problem Statement
Small and medium-sized manufacturing facilities commonly rely on paper logs and disconnected spreadsheets, causing:
- Manual stock reconciliation errors and unexpected raw material stockouts halting production lines.
- Slow, manual supplier outreach for RFQs and scattered quotation comparisons.
- Overstocking, expired adhesives/lubricants, and unmonitored material wastage.
- Informal purchasing decisions disconnected from historical consumption velocity or financial approval controls.

## 4. Proposed Solution
SmartStock AI replaces ad-hoc tracking with a normalized relational database, deterministic replenishment mathematics, statistical consumption forecasting, server-side Gemini AI analytics grounded in live database records, and a human-in-the-loop procurement approval workflow.

## 5. Main Application Features
- **Role-Based Access Control (RBAC)**: Four distinct roles (`Administrator`, `Inventory Manager`, `Warehouse Employee`, `Purchase Manager`) enforced on every Express API route and audited in `audit_logs`.
- **Operations Dashboard**: 10 live database-driven KPIs and 6 interactive Recharts visualizations (Stock-In vs. Stock-Out, Monthly Consumption, Category Valuation, Low-Stock Distribution, Purchasing Spend, Wastage Trends).
- **Inventory & Stock Movement Ledger**: Full material CRUD, search/filter/pagination, FEFO batch tracking, and atomic `STOCK_IN` / `STOCK_OUT` transactions with negative-stock prevention.
- **Automated Procurement Workflow**: Low-stock detection, duplicate-request prevention, preferred supplier identification, RFQ generation with honest SMTP status tracking, multi-supplier quotation comparison, and proposal preparation.
- **Mandatory Manager Approval Portal**: Dedicated portal where only the `Purchase Manager` can `APPROVE`, `REJECT` (with mandatory reason), or `REQUEST MODIFICATION`. Official PO numbers (`PO-YYYY-XXXX`) and downloadable PO documents are generated exclusively upon approval.
- **Goods Receipt & Delivery Tracking**: Track POs from `PO_CREATED` to `FULLY_RECEIVED`; physical stock updates only when goods are verified upon arrival, with automatic wastage logging for damaged units.
- **AI Demand Forecasting**: 7-day Simple Moving Average (SMA), Exponential Moving Average (EMA), and Ordinary Least Squares (OLS) Linear Regression predicting 7-day and 30-day demand, reorder dates, and stockout dates, with explicit insufficient-data guards (`< 7 days`).
- **Waste Management & FEFO Expiry Control**: Tracks damaged, expired, unused, and discarded materials with First-Expired-First-Out batch priority queues.
- **Gemini AI Inventory Analyst**: Read-only natural-language assistant powered by `@google/genai` (`gemini-4-hydrogen`) querying live database snapshots.

## 6. Technology Stack
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Recharts, Lucide React
- **Backend**: Node.js 22, Express 4, TypeScript (`tsx` / native Node TypeScript)
- **Database**: Persistent SQLite (`node:sqlite` WAL mode, foreign keys, constraints, indexes)
- **AI**: Google Gemini API (`@google/genai` SDK, server-side only)
- **Email**: Nodemailer SMTP integration with safe `PENDING_MANUAL` state when unconfigured

## 7. System Architecture
```
Browser (React + Recharts)
   │  Authorization: Bearer <HMAC-SHA256 Token> (in-memory only)
   ▼
Express REST API (/api/*)
   ├── Auth & RBAC Middleware (scrypt + role guard + audit logger)
   ├── Deterministic Stock & Procurement Engine (transactional SQLite)
   ├── Forecasting Engine (SMA, EMA, OLS Linear Regression)
   ├── Email Service (Nodemailer SMTP / Pending Manual state)
   └── Gemini AI Service (@google/genai, read-only live DB snapshot)
   │
   ▼
SQLite Relational Database (./data/smartstock.db)
```

## 8. Database Architecture
18 normalized relational tables with primary keys, foreign keys, `CHECK` constraints, `UNIQUE` constraints, and indexes (`src/server/db.ts`):
1. `roles`
2. `users`
3. `categories`
4. `suppliers`
5. `products`
6. `supplier_products`
7. `inventory_batches`
8. `stock_transactions`
9. `purchase_requests`
10. `rfqs`
11. `supplier_quotations`
12. `purchase_orders`
13. `purchase_order_items`
14. `goods_receipts`
15. `approval_history`
16. `wastage_records`
17. `notifications`
18. `audit_logs`

## 9. Inventory Calculation Logic
- **Available Stock**: `Previous Stock + Stock In - Stock Out`
- **Reorder Point**: `ceil(Average Daily Consumption × Supplier Lead Time + Safety Stock)`
- **Stock Status**:
  - `current_quantity <= 0` → `OUT_OF_STOCK`
  - `current_quantity <= reorder_point` → `LOW_STOCK`
  - Otherwise → `SUFFICIENT_STOCK`
- **Recommended Purchase Quantity**: `max(0, ceil(Target Stock - Current Stock - Confirmed Incoming PO Stock))`

## 10. Automated Procurement Workflow
1. Stock-out or scheduled scan detects `current_quantity <= reorder_point`.
2. Duplicate check verifies no active PR exists for the material.
3. Preferred supplier is identified from `products.preferred_supplier_id` / `supplier_products`.
4. Recommended purchase quantity is calculated.
5. An RFQ (`RFQ-YYYY-XXXX`) is generated and dispatched via SMTP (or marked `PENDING_MANUAL` if SMTP is unconfigured).
6. Supplier quotations are recorded and compared by unit price, tax, and lead time.
7. Inventory Manager submits a Purchase Proposal (`PROPOSAL_PENDING`) to the Purchase Manager.
8. **Human Approval Gate**: Only a `Purchase Manager` can authorize the proposal.
9. Upon approval, `PO-YYYY-XXXX` is issued with manager signature, timestamp, and downloadable PO document.
10. Warehouse Employee verifies Goods Receipt (`GRN-YYYY-XXXX`), updating physical stock and logging any arrival damage.

## 11. Manager Approval Process
Enforced on the backend at `POST /api/approvals/:requestId/decide` using `requireRoles('Purchase Manager')`. Any request from a `Warehouse Employee`, `Inventory Manager`, or `Administrator` returns `403 Forbidden` and writes an `UNAUTHORIZED_ACCESS_ATTEMPT` entry to `audit_logs`.

## 12. AI and Forecasting Methodology
- **Forecasting**: Computes 7-day SMA, EMA ($\alpha = 0.25$), and OLS Linear Regression ($y = mx + b$, $R^2$, RMSE) over historical daily `STOCK_OUT` records. Requires at least 7 distinct days of consumption data; otherwise returns `INSUFFICIENT_DATA` without fabricating predictions.
- **Gemini Assistant**: Uses server-side `@google/genai` (`gemini-4-hydrogen`) injected with real-time SQLite inventory, quotation, wastage, and PO snapshots. Strictly read-only.

## 13. Installation Instructions
```bash
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:3000`. On first launch, initialize the Administrator account and choose a workspace password to seed the 4 role accounts and 12-material manufacturing dataset.

## 14. Environment Variables
See `.env.example`:
- `GEMINI_API_KEY`: Google Gemini API key (server-side only).
- `SQLITE_DB_PATH`: Path to persistent SQLite file (defaults to `./data/smartstock.db`).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`: Optional SMTP credentials for live supplier RFQ/PO emails.
- `COMPANY_NAME`, `COMPANY_CONTACT_EMAIL`, `COMPANY_CONTACT_PHONE`, `COMPANY_ADDRESS`: Company details printed on RFQs and POs.

## 15. Deployment Instructions
```bash
npm run build
NODE_ENV=production npm start
```
Ensure a persistent volume is mounted for `./data/smartstock.db` (or set `SQLITE_DB_PATH` to a persistent disk path) and configure `GEMINI_API_KEY` as a server secret.

## 16. End-to-End Demo Workflow (Plastic Granules)
1. Sign in as **Inventory Manager** (`inventory@smartstock.local`) and open **Procurement & RFQs**.
2. Locate **Plastic Granules (HDPE Grade)** (`MAT-1001`, 180 kg on hand vs 350 kg reorder point, `PR-2026-0103`).
3. Click **Send RFQ** to dispatch an inquiry to **Apex Polymers & Resins Ltd**.
4. Click **Add Quote** to record supplier quotation pricing (e.g., `$1.78/kg`, 5-day lead time).
5. Click **Submit Proposal** to send the purchase proposal to the **Purchase Manager**.
6. Sign out and sign in as **Purchase Manager** (`purchase.head@smartstock.local`), open **Approvals & POs**, and click **Approve & Issue Official PO**.
7. Download the official PO document, then sign in as **Warehouse Employee** (`warehouse@smartstock.local`) and click **Receive Goods** to verify delivery and watch Plastic Granules stock update in real time.

## 17. Assumptions & Limitations
- SQLite is configured in WAL mode for single-node persistence; high-concurrency multi-region deployments can migrate the schema to PostgreSQL.
- Without configured SMTP credentials, supplier emails are transparently tracked as `PENDING_MANUAL` rather than simulated as sent.
- Linear regression and moving average forecasts assume consistent manufacturing shift schedules and require at least 7 days of historical consumption data.

## 18. Future Improvements
- Multi-warehouse bin transfer workflows and barcode/QR scanner integration.
- Supplier self-service portal for direct quotation submission.
- Automated PDF generation and ERP accounting webhooks.
