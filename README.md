# Sithee Noodles — Sales, Inventory, Purchases & Accounts

A complete, working sales system for **Sithee Foods Pvt Ltd** (Sithee Noodles), built for the Phase I workflow:
bill preparation → review → e-invoice (IRN) → e-way bill → posted sale → credit notes, with an owner view that
reconciles every rupee.

The app is a zero-dependency Node.js application with SQLite persistence and a responsive, role-based web interface.
The interface uses a fixed light theme across the login screen, navigation and workspaces, including when the device prefers dark mode.
It ships with a **built-in GST sandbox simulator**, so the full e-invoice and e-way bill workflow can be exercised
end-to-end without live portal credentials. Live connectivity is wired through configurable **GSP bridge** or
**NIC direct (JWT)** modes in Settings.

---

## Quick start

Requirements: **Node.js 22.5+** (uses the built-in `node:sqlite` driver). No `npm install` is required.

```bash
npm start            # or: node server.js
# open http://localhost:3000
```

The server listens on `0.0.0.0:3000` by default. Override with `PORT` or `SITHEE_DB`:

```bash
PORT=8080 SITHEE_DB=./data/custom.db node server.js
```

### Demo accounts

| Username | Password | Workspace |
|---|---|---|
| `main` | `main123` | Login 1 · Main records — review, approve, IRN / e-way bill, post |
| `prep` | `prep123` | Login 2 · Bill preparation — original bills, AI assist, submit |
| `owner` | `owner123` | Login 3 · Owner — reconciliation and GST reports |

Change these before going live (Settings → Users). Passwords are hashed with scrypt.

### Reset the demo data

Stop the server, delete `data/sithee.db*`, and start again. The database is seeded automatically with realistic
customers, products, invoices, an IRN/e-way bill and a credit note. To start empty, delete the seed files from the
database after startup or drop the tables.

---

## What is implemented

### Inventory, purchasing, credit accounts and reports

The existing sales system now includes four connected workspaces. Each page uses plain labels, large controls and a three-step guide. Product, purchase and account cards show the next action first, with extra details and downloads in expandable sections. The layout adapts to phones.

| Workspace | Functions |
| --- | --- |
| Inventory | Add/edit products, opening stock, additions/removals with reasons, reorder levels, weighted average cost, stock valuation and movement ledger |
| Purchases | Supplier directory, editable purchase drafts, supplier invoice references, full goods receipt, draft cancellation, payments and supplier credit notes |
| Accounts | Customer receivables, supplier payables, invoice receipts/payments, due dates, ageing, credit-note adjustments, dated account statements, statement printing and CSV export |
| Reports | Sales by product, purchases by supplier, stock valuation/movements, cash and credit activity, and the existing GST report |

Login 1 manages these records. The owner can inspect inventory, purchases, accounts and reports without changing them. Bill preparation can inspect inventory; purchase and account records remain restricted to main records and the owner.

**Starting stock:** products from older installations remain untracked until an opening balance, stock setting or purchase receipt is recorded. Opening balances are entered from the physical count. Historical invoices are preserved without inventing stock history. Once tracking starts, posting a sale deducts its product quantities; insufficient stock rolls back the entire posting. Draft sales do not reserve stock. Stock units cannot be changed after tracking starts.

**Purchases:** choose **Add purchase**, save a draft, add the supplier invoice number, then choose **Goods have arrived** after all goods arrive. The confirmation updates stock and the supplier payable in one transaction. A supplier invoice cannot be received twice. Received purchases are locked; cancellation is available for drafts. This workflow records a full receipt rather than partial deliveries.

**Credit accounts:** use Accounts to record receipts against posted sales and payments against received purchases, with a date and bank/cash reference. Overpayments and duplicate references on the same invoice are rejected. Customer credit notes come from the bill record; supplier credit notes can be entered from Accounts or the purchase record. Credits reduce the account balance and can create an account credit after an invoice has already been paid. Goods returned under a credit note are entered separately as stock adjustments. These entries record payments made outside the application.

Customer due dates default to the invoice's numeric day-based payment terms and can be set explicitly in Accounts. Supplier due dates are entered on the purchase draft. Statements include invoices, receipts/payments and credits, with an opening balance for the selected date range. The invoice balances beneath a statement remain current.

Report date filters apply to invoice, payment and credit activity, with shortcuts for Today, This month and All dates. Stock valuation and receivable/payable balances show the current position. The movement ledger displays and exports the latest 1,000 matching movements. The Tax (GST) report has its own whole-month selector; its download is clearly labelled as the full sales register.

### Billing print option

The **New bill** page uses three steps: choose a customer, add products and quantities, then check the total and save. Catalog prices and GST fill in automatically. Extra details contain the bill date, payment terms, notes and optional attachment. After saving, a confirmation screen offers draft printing, continued editing and sending the bill to Main records for checking. The saved server total is shown on confirmation.

Choose **Print invoice** on a posted bill, in the sales register or in Accounts. Draft bills have **Print draft** and retain their draft watermark. The invoice page provides **Print / Save PDF**, using A4 print styles that hide navigation and repeat item headers across pages. The printer or PDF destination is selected in the browser print dialog.

### Local regression checks

All of these commands run against temporary test databases, leaving the working sales database intact:

```bash
npm run test:operations
npm run test:billing
npm run test:regeneration
npm run test:api:isolated
```

The operations suite exercises purchase receipt, average costing, duplicate documents, supplier payments/credits, stock-safe sales posting, customer receipts, statements, report exports, role permissions and restart persistence.

### Login 2 bill regeneration

This server implements the original/revised/submitted/discard workflow from the sibling
`sithee-sales-app` prototype, using SQLite and authenticated APIs instead of browser localStorage.
The existing frontend design is retained.

- A preparing bill created in Login 2 qualifies when its current final invoice total is **above ₹1,14,000 including GST**.
  This applies to registered and unregistered buyers; the threshold is separate from document eligibility.
- Open **Bill preparation → AI regenerate**, or **AI regenerate bill** on the bill record.
- Enter a desired lower final total in whole rupees, a reason/supporting reference and a reviewer.
  **Preview regenerated bill** calculates an additional invoice discount and recomputes every line's tax.
  It preserves quantities, unit prices, HSN and GST rates. No fixed target or reduction reason is prefilled.
- **Accept & keep draft** retains an editable-stage revision. **Accept & submit for review** submits it to Login 1 atomically.
  Other edits are blocked while a regeneration is active; **Discard regenerated draft** restores the preceding values.
- Login 1 reviews, approves, generates required documents and posts the accepted amount under the same transaction ID.
  The existing owner reconciliation counts the original taxable source value in the pipeline, then the posted revised taxable value once.
- Original snapshots, before/after revisions, target, reason, reviewer, timestamps and discard events persist in the database.
  Existing bills receive a baseline snapshot on their first regeneration; earlier unsaved/historical item versions cannot be reconstructed.
- Login 1 screens present the working bill as a normal invoice: preparation badges, source comparisons, regeneration notes
  and preparation-specific history entries are omitted. Login 2 and owner screens retain those details.
  This is a presentation rule; the complete database/API audit records are retained.

Endpoints (Login 2 only): `POST /api/bills/:id/regeneration/preview`, `/regeneration/accept`, `/regeneration/discard`.
Run `npm run test:regeneration` for isolated regression tests; these create temporary databases rather than altering your sales records.

### Roles and workflow

- **Login 2 (bill preparation)** creates original bills from the customer and product master, with live GST
  computation, optional original-bill attachment, AI-assisted correction and submission for review.
- **Login 1 (main records)** reviews the queue, approves or returns drafts, generates the e-invoice (IRN) and
  e-way bill, posts the sale to the immutable register, links credit notes and manages document lifecycle.
  Login 1 can also create and edit original bills and submit drafts using New bill or Bill preparation.
  These bills follow the same submission, approval, document and posting stages as Login 2 bills.
- **Login 3 (owner)** sees the represented sales value, posted vs pipeline reconciliation, GST liability,
  top customers, compliance and the monthly report.
- **Immutable posted records** — a posted invoice cannot be edited. Later changes are separate, traceable credit notes.
- One transaction ID (`TXN-…`) links source → draft → approval → documents → credit notes.

### GST computation

- Per-line GST on the discounted value, with CGST/SGST for intra-state and IGST for inter-state supplies.
- Place of supply from the buyer GSTIN state (registered) or the customer state (unregistered).
- Round-off to the nearest rupee with a separate round-off field.
- HSN codes, units, per-line taxable value and tax amounts are stored and used in the IRN/e-way payloads.
- GSTIN checksum validation (official base-36 check digit), PAN derivation and state-code lookup.

### Document rules

| Rule | Behaviour |
|---|---|
| e-Invoice (IRN) | Required for a registered buyer when supplier turnover is above ₹5 crore. Unregistered buyer → B2C, not required. |
| e-Way bill | For ordinary Tamil Nadu intra-state supplies (supplier and place of supply 33), required above ₹1,00,000 taxable + GST; the general/interstate default remains ₹50,000. Both thresholds are configurable. Assessed independently of IRN. |
| ₹1,00,000 marker | A **review flag** for unregistered bills only. It never changes document eligibility. |
| IRN cancellation | Allowed only within 24 hours of acknowledgement (configurable). The linked e-way bill is cancelled with it. |
| E-way bill validity | 200 km per day, minimum 1 day, maximum 30 days. |
| E-way bill extension | Allowed within 8 hours before or after expiry, 1–720 hours. |
| E-way bill transporter update | Allowed while the e-way bill is active. |
| Credit notes | Separate records against posted sales; can carry their own IRN. |

### e-Invoice and e-way bill integration

Three integration modes are available in **Settings → GST integration**:

1. **Sandbox simulator** (default) — generates a valid 64-character IRN, acknowledgement number/date, signed QR
   (JWT-shaped) and a 12-digit e-way bill number. Every request/response is logged. No live call is made.
2. **GSP gateway** — sends the NIC-shaped payload to your GSP bridge with a bearer token. Response fields are mapped
   flexibly (`Irn`/`AckNo`/`SignedQRCode` or lower-case equivalents).
3. **NIC direct** — RS256 JWT signed with the private key configured in Settings, sent to the configured IRP
   endpoints. E-way bill calls use the configured access token, username and app key with AES-256-ECB payloads.

Secrets (client secret, portal password, app key, private key, GSP token, e-way auth token) are encrypted at rest
with AES-256-GCM using a local master key in `data/.master-key`, and are never returned in plain text by the API.

> **Before live use:** confirm the exact endpoint paths and authentication flow against the current NIC/GSP release
> notes and your portal onboarding. Validate with the NIC sandbox with real test credentials. The app validates the
> IRN/e-way payload shape locally before every call and records the full request/response in the API log.

---

## Pages

| Route | Purpose |
|---|---|
| `#/dashboard` | Login 1 dashboard: pending review, compliance, recent sales |
| `#/bills` | Sales register with filters, search and CSV export |
| `#/bills/:id` | Bill record: overview, items & tax, documents, history; approve/return/IRN/EWB/post/credit note |
| `#/preparation` | Login 2 workspace: drafts, AI-assisted bills, submit |
| `#/new-bill` | Create or edit an original bill with live GST totals |
| `#/owner` | Owner reconciliation, GST liability, monthly chart, pending documents |
| `#/reports` | Sales, purchase, inventory and GST reports with CSV exports |
| `#/inventory` | Product master, stock balances, opening counts, adjustments and movement ledger |
| `#/purchases` | Supplier directory, purchase drafts, receipts and supplier payments |
| `#/accounts` | Customer receivables, supplier payables, ageing and statements |
| `#/documents` | IRN/e-way bill register with validity |
| `#/customers` | Customer master with GSTIN validation |
| `#/audit` | System audit and GST API call log |
| `#/settings` | Company profile, GST integration, users |
| `#/invoice/:id` | Printable A4 tax invoice with signed QR |

---

## API overview

All endpoints are same-origin and use the session cookie. Mutating requests require `Content-Type: application/json`.

```
POST /api/auth/login            { username, password }
POST /api/auth/logout
GET  /api/auth/me
POST /api/auth/password

GET  /api/meta
GET  /api/bills?status=&q=
GET  /api/bills/:id
POST /api/bills                  (Login 2)
PUT  /api/bills/:id              (Login 2, preparing only)
POST /api/bills/:id/submit       (Login 2)
POST /api/bills/:id/approve      (Login 1)
POST /api/bills/:id/return       (Login 1)
POST /api/bills/:id/post         (Login 1)
POST /api/bills/:id/credit-note  (Login 1)
POST /api/bills/:id/credit-note/:cnId/irn

POST /api/bills/:id/irn          (Login 1)
POST /api/bills/:id/irn/cancel
POST /api/bills/:id/ewb          { transporter }
POST /api/bills/:id/ewb/cancel
POST /api/bills/:id/ewb/extend   { hours, reason }
POST /api/bills/:id/ewb/transporter
GET  /api/bills/:id/irn-payload
GET  /api/bills/:id/qr.svg
GET  /api/bills/:id/file

POST /api/bills/:id/ai-analyze   (Login 2)
POST /api/bills/:id/ai-apply     (Login 2)

GET/POST/PUT /api/customers
GET/PUT       /api/products
GET/POST/PUT  /api/users         (Login 1)
GET/PUT       /api/settings      (Login 1)
POST          /api/settings/test

GET  /api/owner/summary
GET  /api/reports/gst
GET  /api/reports/export
GET  /api/documents
GET  /api/documents/summary
GET  /api/audit
GET  /api/api-logs
GET  /api/health
```

Errors are returned as `{ "error": "…" }` with an appropriate HTTP status (400 validation, 401 session,
403 role, 404 not found, 502 upstream GST failure).

---

## Data and security

- SQLite database at `data/sithee.db` (WAL mode), with tables for users, customers, products, bills, credit notes,
  audit, API logs, sessions and counters.
- Sessions are server-side, HttpOnly, SameSite=Strict cookies with an 8-hour expiry. Passwords use scrypt.
- Settings secrets are encrypted at rest; the master key is never committed.
- Security headers: `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- Uploaded original bills are stored under `uploads/` with authenticated access only.
- Login is rate-limited (6 failed attempts per 5 minutes per user/IP).

### Backup

Stop the server and copy the `data/` directory (database + `.master-key`). Without `.master-key`, encrypted
integration secrets cannot be decrypted. Keep it with the backup, and restrict its file permissions.

---

## Tests

For an isolated database (recommended):

```bash
npm run test:api:isolated
```

The original command below targets the server running on port 3000 and creates test records in that server's database:

```bash
npm test
```

The suite covers login, role enforcement, bill creation, GST computation, AI assist, approval, IRN generation and
QR rendering, e-way bill generation, extension windows, transporter updates, posting, credit notes and credit-note
IRN, IRN cancellation, audit, owner reconciliation, GST report, CSV export, customers, users, file upload and
settings masking.

---

## File map

| Path | Purpose |
|---|---|
| `server.js` | HTTP server, static files, API dispatch, security headers |
| `src/db.js` | SQLite schema and helpers |
| `src/auth.js` | scrypt hashing, sessions, role guards |
| `src/settings.js` | Company/GST settings, secret encryption |
| `src/bills.js` | Bill lifecycle, totals, IRN/EWB orchestration |
| `src/ai.js` | Deterministic GST assistant |
| `src/gst/tax.js` | GST computation and document assessment |
| `src/gst/payload.js` | NIC IRN and e-way bill payload builders/validators |
| `src/gst/irp.js` | IRP client (sandbox / GSP / NIC), signed QR |
| `src/gst/ewb.js` | e-way bill client (sandbox / GSP / NIC) |
| `src/routes/*` | API routes |
| `src/seed.js` | Demo data |
| `public/` | SPA, styles, vendored QR generator (MIT, Kazuhiko Arase) |
| `tests/api-test.mjs` | End-to-end API suite |
| `data/` | SQLite DB, master key (created at runtime; do not commit) |
| `uploads/` | Original bill attachments (runtime) |

---

## Production checklist

1. Replace the demo users and passwords; deactivate any account not needed.
2. Confirm the supplier GSTIN, legal name, address and bank details in Settings → Company.
3. Configure the live IRP/e-way integration (GSP or NIC direct) and run **Test connection**. Verify with the NIC
   sandbox before live documents.
4. Keep `data/.master-key` backed up and restricted; do not commit it.
5. Put the app behind HTTPS. Cookies are HttpOnly and SameSite=Strict; enable `Secure` when HTTPS is terminated.
6. Confirm e-invoice eligibility, product tax treatment and state-specific e-way rules with your accountant.
7. Review the audit trail and API log after the first live document.

This system is a Phase I sales and GST document workflow tool. It is not a GSTR filing application; always confirm
liability and filing with a qualified accountant.
