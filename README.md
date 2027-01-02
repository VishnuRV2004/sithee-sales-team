# Sithee Noodles — Sales, Inventory, Purchases & Accounts

A complete, working sales system for **Sithee Foods Pvt Ltd** (Sithee Noodles), built for the Phase I workflow:
bill preparation → review → e-invoice (IRN) → e-way bill → posted sale → credit notes, with an owner view that
reconciles every rupee.

The app is a zero-dependency Node.js application with SQLite persistence and a responsive, role-based web interface.
The interface uses a fixed light theme across the login screen, navigation and workspaces, including when the device prefers dark mode.
It ships with a **built-in GST sandbox simulator**, so the full e-invoice and e-way bill workflow can be exercised
end-to-end without live portal credentials. Live connectivity is wired through configurable **GSP bridge** or
**NIC direct** modes in Settings, with a separate ClearTax adapter for e-invoices and e-way bills.

---

## Quick start

For an up-to-date local preview on port **3004**, use `npm run preview` (Node.js 24+). It safely fast-forwards main, preserves and backs up the configured database, and restarts only its own preview. See [Local preview updates](docs/local-preview.md) for existing databases and local edits. Save unfinished work and reload the browser after an update.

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
| `prep` | `prep123` | Login 2 · Billing — drafts, payment, regeneration, approval, e-way, sales |
| `owner` | `owner123` | Login 3 · Owner — reconciliation and GST reports |

These accounts are for the local demo. Use [Production setup](#production-setup) to create named users in a separate database.

### Working in different accounts

Each browser tab remembers its account ID and sends it with API requests. Authentication remains in HttpOnly cookies, with a separate cookie for each signed-in account. In Billing, both workspaces can select saved GST-registered and unregistered customers. Main records manages registered customer records, and Bill Preparation’s Accounts view shows unregistered customer accounts. Signing into another account in a second tab preserves the first tab’s workspace. Invalid or expired sessions require sign-in again.

The interface uses workspace names instead of numbered login labels. Existing audit records retain their stored wording; historical labels are formatted only when displayed. Run `npm run test:sessions` to check shared-browser account isolation, cookie validation and logout behavior.

### Reset the demo data

Start the sandbox with `SITHEE_DB` pointing to a new local database file. It seeds sample customers, products, invoices, GST documents and a credit note.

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

**Starting stock:** products from older installations remain untracked until an opening balance, stock setting or purchase receipt is recorded. Opening balances are entered from the physical count. Historical invoices are preserved without inventing stock history. Once tracking starts, posting a sale deducts its product quantities. A sale is never blocked by low stock: the balance goes below zero until goods are received or stock is added. Manual stock removals still cannot exceed the current stock. Draft sales do not reserve stock. Stock units cannot be changed after tracking starts.

**Purchases:** choose **Add purchase**, save a draft, add the supplier invoice number, then choose **Goods have arrived** after all goods arrive. The confirmation updates stock and the supplier payable in one transaction. A supplier invoice cannot be received twice. Received purchases are locked; cancellation is available for drafts. This workflow records a full receipt rather than partial deliveries.

**Credit accounts:** use Accounts to record receipts against posted sales and payments against received purchases, with a date and bank/cash reference. Overpayments and duplicate references on the same invoice are rejected. Customer credit notes come from the bill record; supplier credit notes can be entered from Accounts or the purchase record. Credits reduce the account balance and can create an account credit after an invoice has already been paid. Goods returned under a credit note are entered separately as stock adjustments. These entries record payments made outside the application.

Customer due dates default to the invoice's numeric day-based payment terms and can be set explicitly in Accounts. Supplier due dates are entered on the purchase draft. Statements include invoices, receipts/payments and credits, with an opening balance for the selected date range. The invoice balances beneath a statement remain current.

Report date filters apply to invoice, payment and credit activity, with shortcuts for Today, This month and All dates. Stock valuation and receivable/payable balances show the current position. The movement ledger displays and exports the latest 1,000 matching movements. The Tax (GST) report has its own whole-month selector; its download is clearly labelled as the full sales register.

### Billing print option

The **New bill** page keeps customer selection, products, live totals and payment on one page. Catalog prices and GST fill in automatically. Payment confirmation opens the print preview with the applicable document actions. **Print & save sale** checks the confirmed payment, documents and stock, saves the sale once, then opens the final invoice for printing. No separate approval/add-to-sales button is needed. **Print** also opens the preview directly; unpaid drafts can still be printed as drafts without becoming sales. Login 1 includes registered and unregistered buyers; Login 2 retains its unregistered-buyer preparation workflow.

The browser cannot report physical printer success or distinguish printing from cancelling its dialog. The sale is therefore saved when **Print & save sale** is selected, before the dialog opens; cancelling printing leaves the sale recorded. After the final invoice print dialog closes, billing returns to an empty **New bill** page. Completed bills remain in **History / drafts**. Reprinting an existing sale does not post it again. Printing only the optional e-way transport copy does not complete a sale.

Choose **Print invoice** on a posted bill, in the sales register or in Accounts. Draft bills have **Print draft** and retain their draft watermark. The invoice page provides **Print / Save PDF**, using A4 print styles that hide navigation and repeat item headers across pages. The printer or PDF destination is selected in the browser print dialog.

Generated e-way bill number, generation date, validity and status appear on the same invoice, including B2C invoices with no IRN. **Print E-way Bill** directly opens the browser print dialog for the optional ERP transport copy, from the billing preview, e-way result popup, invoice, bill record or Documents list. No second print button is required. QR images load before printing. If the sale is still pending, closing this print dialog returns to its invoice preview so payment and final invoice printing can be finished; completed sales return to an empty bill. The copy uses the saved generation payload for supplier, buyer, goods and tax details, with the current transport record and validity. Printing is user-selected; no additional IRN-only paper is produced.

The transport copy and e-way result popup include an **ERP details QR** containing the saved e-way number, dates, status, invoice, GSTINs and vehicle/transporter references. This is separate from the IRP-signed e-invoice QR and is not represented as a government-signed code. Sandbox copies are labelled as simulated; older records without a generation payload identify the missing details instead of reconstructing a portal document. Transport wording follows [CGST Rule 138A](https://www.gstcouncil.gov.in/sites/default/files/2024-04/01062021-cgst-rules-2017-part-a-rules.pdf).

### Local regression checks

All of these commands run against temporary test databases, leaving the working sales database intact:

```bash
npm run test:operations
npm run test:billing
npm run test:regeneration
npm run test:api:isolated
```

The operations suite exercises purchase receipt, average costing, duplicate documents, supplier payments/credits, stock-safe sales posting, customer receipts, statements, report exports, role permissions and restart persistence.

### Login 1 single-page billing desk

Login 1's **New bill** uses the same compact, full-width layout, product search and keyboard shortcuts, totals, Payment popup and History/draft editor as Login 2.
Its customer selector includes registered and unregistered customers. **Generate e-invoice** replaces Login 2's regeneration action and is enabled for registered buyers when the configured supplier settings require an IRN.
**Generate e-way** uses the existing value/state assessment. Applicable document buttons appear inside the print preview. Clicking **Generate e-invoice** starts generation immediately, with progress, an inline error/retry if needed, and the resulting QR; there is no second generation confirmation. E-way generation retains the transport details form. Both processes refresh the invoice with the generated references.

Login 1 has no AI regeneration controls, regeneration URL action or revision comparisons. Its backend regeneration routes remain denied.
Its own confirmed bills are automatically approved and included in shared sales by **Print & save sale**, once the applicable IRN/e-way documents exist.
History allows editing and recoverable deletion of its own eligible bills; saved versions remain recorded and other workspace records are view-only there.
Both workspaces open **History / drafts** on **All bills**. Choose **Edit** for a draft, or **Edit → Reopen for editing** for an eligible completed bill; change the customer, products, quantity, rate, discount and payment, then confirm payment and print to save the sale again. The bill keeps its number and previous versions. View-only actions explain their document or workspace restriction in the button tooltip.
Issued documents and settled account records retain their existing correction safeguards. The normal bill-record page remains available for credit notes and document lifecycle management.

### Login 2 single-page billing desk

Open **New bill** in Login 2 to use the billing desk. It runs at the same address and port as the rest of this application.
Login 2 uses the full-page sage billing desk. Select a saved customer with or without a GSTIN.

1. Choose a saved customer or add one. Search for products below the item list by name or HSN.
   `/` focuses product search. Choose a result with the arrow keys and Enter, enter the quantity, then press Enter to search for the next product.
   Descriptions, quantities, rates and discounts are editable on the same page. GST is displayed as a fixed product rate; HSN and units are retained in the saved data and printable invoice, without taking up billing columns.
2. **Payment**, at the bottom of the bill summary, opens Cash, Card, UPI, Split and Credit.
   Credit requires a saved customer. Pay any amount now by Cash, Card, UPI or Split; the remainder stays on credit.
   Paying zero now keeps the full total on credit. Completion records the confirmed paid-now amounts in customer balances;
   later receipts settle only the remaining credit. Money is received outside this application; it does not process a transfer.
   Confirming payment opens the print preview. Applicable e-way generation is available there; **Print & save sale** records the sale and prints the final invoice.
3. **Save draft** stores the bill in SQLite. Reopen it from **History / drafts → Drafts → Edit**.
   Drafts persist after browser refresh and server restart. The preparation list also contains drafts.
4. For eligible Login 2 bills of ₹1,00,000 or more including GST, **AI regenerate** accepts a chosen target total or reduction amount,
   a reason and reviewer. Preview the original and revised unit prices before applying the revision. The calculation reduces prices
   proportionally and uses a rounding discount only if required to reach the target. The original bill is retained in Bill History.
   For GST-registered customers, the revised draft total is used in both workspaces. Review the revised payment allocation before issuance.
5. **Print & save sale** automatically includes the confirmed bill in the shared sales register, dashboard total and reports, without another review or an approval/add-to-sales button.
   Confirmed payment, available stock and required GST documents are checked before posting; retrying does not create a second sale.
   **Generate e-way** opens the transport dialog and generates the document through Settings' integration.
   It can also approve the current reviewed draft before generation. Login 2 shows no e-invoice action for its B2C bills.
   Sandbox documents are explicitly simulated. Ordinary Tamil Nadu intra-state bills use the configurable ₹1,00,000 threshold;
   interstate bills use the configurable ₹50,000 threshold, calculated on consignment value including GST before invoice round-off.
6. If an e-way bill is required, generate it and then choose **Print & save sale**. **Sale saved** confirms inclusion in the shared total.
   No submission, review or approval by Login 1 is needed for this Login 2 workflow. The shared transaction is counted once.

### Bill history, edits and deleted records

**History / drafts** opens a searchable table with **Drafts**, **All bills** and **Deleted** tabs, counts and matching totals.
Search supports bill/invoice numbers, customers, phone, city, product descriptions, HSN and e-way references.
Filters include customer, status, payment method (including split parts), invoice/created/updated/deleted date range,
minimum/maximum total, place of supply, tax mode, e-way state, discount, original/regenerated state, preparer and sorting.

- **Edit** reopens a saved draft in the full billing desk. Customer, product addition/removal, quantities, rates, discount and payment can be changed; GST stays fixed to the product record.
- Approved/completed bills in either workspace can be **reopened for editing** when no active official document, linked credit note or later account receipt blocks the correction.
  The earlier complete record is retained; reopening moves the bill back to preparation, excludes it from posted totals until completion,
  and requires payment review and **Print & save sale** again. The same transaction is counted once.
- Reopening or deleting a posted bill restores its recorded stock quantities using traceable reverse movements.
  Reposting deducts the edited quantities once. Restoring a deleted sale reapplies only the stock movements originally reversed,
  even when that takes the balance below zero. Legacy untracked sales do not gain invented stock history.
- Issued IRNs cannot be overwritten. An e-way bill must be cancelled through its API before the bill can be reopened or deleted.
  **Cancel e-way** requires an explicit reason and respects the cancellation window. Expired/out-of-window documents need the official correction process.
  Cancelled document details remain recorded. No automatic document cancellation occurs when Edit or Delete is selected.
- Saved versions and edit history remain recorded. The billing item toolbar does not show Undo/Redo controls.
- **Delete** requires a reason. It soft-deletes the bill, removes it from active lists/reports/totals, and retains every line and saved version.
  **Deleted → Record** shows who deleted it, when and why; **Restore** returns it to its previous status.
- **Record** shows the original saved bill, regeneration reasons, readable before/after versions and activity events.
  Versions are recorded from this update onward; earlier unrecorded edits cannot be reconstructed.

SQLite migrations add deletion metadata, editing sessions and the `bill_versions` snapshot table automatically.
Original attachments are saved under unique names so replacing one does not overwrite the old file.
Login 2 history mutations are restricted to its own unregistered-customer bills. Login 1's original-bill workflow remains separate.
Login 1 screens present normal invoice details; full preparation records remain available to Login 2 and the owner.

Endpoints (Login 2): `GET /api/bills?deleted=all`, `GET /api/bills/:id/versions`, and `POST /api/bills/:id/{reopen,undo,redo,delete,restore}`.
`POST /api/bills/:id/add-to-sales` approves and posts an eligible Login 2 bill directly, or returns the existing posted sale on retry.
Regeneration endpoints remain `/regeneration/preview`, `/regeneration/accept`, `/regeneration/discard`.
Payment allocations persist in `bills.payment_plan` and are validated by `PUT /api/bills/:id/payment`.
Run `npm run test:regeneration` for isolated databases covering billing, payment, locality, thresholds, history and lifecycle rules.

### Roles and workflow

- **Login 2** creates unregistered-customer bills, saves/edits drafts, regenerates eligible bills, confirms payment, approves, generates e-way bills and completes sales locally.
- **Login 1** creates original bills, reviews its queue, approves/returns drafts, generates IRNs/e-way bills, posts sales and manages credit notes.
- **Login 3** sees owner reconciliation, posted versus pipeline values, GST reports and original/revised records.
- One stable transaction ID links each bill's originals, edits, approval, documents, posting and deletion/restoration history.

The state selector uses the [NIC state-code master](https://docs.ewaybillgst.gov.in/apidocs/state-code.html).
An incorrect legacy mapping of codes 28–32 and the simulator's IST timestamp offset were corrected in this update.
Existing customer GSTINs and saved document payloads are not silently rewritten; verify legacy master records against customer registration details.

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

Four integration modes are available in **Settings → GST integration**.

1. **Sandbox simulator** (default) — generates a valid 64-character IRN, acknowledgement number/date, signed QR
   (JWT-shaped) and a 12-digit e-way bill number. Every request/response is logged. No live call is made.
2. **GSP gateway** — sends the NIC-shaped payload to your GSP bridge with a bearer token. Response fields are mapped
   flexibly (`Irn`/`AckNo`/`SignedQRCode` or lower-case equivalents).
3. **NIC direct** uses the NIC-issued API credentials and service public keys. Sithee manages authentication
   and session renewal for IRN, e-way bill by IRN, and standalone e-way bill.
4. **ClearTax** uses a workspace token for e-invoices and linked or standalone e-way bills. See [ClearTax sandbox setup](#cleartax-sandbox-setup).

Client secrets, API passwords and provider tokens are encrypted at rest and never returned by the settings API.

#### NIC direct setup

1. Request official sandbox access from your registered business email. Follow [NIC e-way bill onboarding](https://docs.ewaybillgst.gov.in/apidocs/on-boarding-process.html) and the [NIC e-invoice API guide](https://docs.ewaybillgst.gov.in/Documents/eInvoice_process.pdf).
2. Use a sandbox server and a separate database. Save the approved seller GSTIN in **Settings → Company**. In **GST integration → NIC direct**, enter your NIC-issued credentials, base URLs and public encryption keys. For e-way bills, enter the portion of the URL before `/v1.03/auth`. Select **Separate e-way bill credentials** if NIC issues a different set for that service.
3. Select **Test saved connection** to authenticate with both services. Test an e-invoice, an e-way bill using its IRN, and a standalone e-way bill in the official sandbox. Submit the NIC test summary and register the Indian static outbound IP of the server.
4. After approval, save the production credentials, endpoints and public keys on the production server. Use the NIC portal to extend e-way bill validity, which requires the shipment’s current location and remaining distance.

---

## Pages

| Route | Purpose |
|---|---|
| `#/dashboard` | Login 1 dashboard: pending review, compliance, recent sales |
| `#/bills` | Sales register with filters, search and CSV export |
| `#/bills/:id` | Bill record: overview, items & tax, documents, history; approve/return/IRN/EWB/post/credit note |
| `#/preparation` | Login 2 workspace: drafts, edits, regeneration and local approval |
| `#/new-bill` | Create or edit an original bill with live GST totals |
| `#/owner` | Owner reconciliation, GST liability, monthly chart, pending documents |
| `#/reports` | Sales, purchase, inventory and GST reports with CSV exports |
| `#/inventory` | Product master, stock balances, opening counts, adjustments and movement ledger |
| `#/purchases` | Supplier directory, purchase drafts, receipts and supplier payments |
| `#/accounts` | Customer receivables, supplier payables, ageing and statements |
| `#/customers` | Customer master with GSTIN validation |
| `#/reports?tab=audit` | System audit and GST API call log |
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
| `src/payment-plan.js` | Validates payment allocations and resizes them when totals change |
| `public/js/views/billing.js` | Login 2 single-page billing workspace |
| `public/js/billing-calculations.js` | Live billing calculations, checked against the server tax engine |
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

## ClearTax sandbox setup

Ask Clear to enable e-invoicing and e-way bill API access on a sandbox workspace. Use a seller GSTIN approved for that workspace and obtain its workspace token. In Sithee Main records, save the test seller under **Settings → Company**, then select **Settings → GST integration → ClearTax → Sandbox** and save the token. **Test saved connection** checks reachability. Verify the token and taxpayer permissions by creating test documents in the workspace.

Generate the e-invoice first when it is required. Sithee uses the active IRN for linked e-way bills and ClearTax's standalone flow for invoices that do not require an IRN. The adapter also handles cancellation. Use the ClearTax portal for e-way bill extensions and transporter changes.

The preview fixture in `tests/fixtures/cleartax-sandbox.cjs` returns local test responses. `npm run test:cleartax` exercises that fixture. Verify against the provisioned Clear sandbox before production cutover. Use a separate production database and token when switching to **Production**.

[Clear account setup](https://docs.cleartax.in/cleartax-docs/e-invoicing-api/e-invoicing-api-reference/setting-up-your-account) · [Clear API environments](https://docs.cleartax.in/cleartax-docs/clear-finance-cloud/cfc-api-reference)

## Production setup

Use a persistent private directory and a separate database from the demo. Start a single Sithee service behind an HTTPS reverse proxy. Production defaults to binding to loopback and uses `Secure` session cookies, so use the HTTPS address for browser sign-in. [OWASP session cookie guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html#secure-attribute)

```bash
export NODE_ENV=production
export SITHEE_DB=/var/lib/sithee/sithee.db
export SITHEE_MASTER_KEY_FILE=/var/lib/sithee/.master-key
npm run init:production -- billing-admin "Billing Administrator" < /run/secrets/sithee-initial-password
npm start
```

Run initialization once for a fresh database. Supply the first password from a protected one-line secret file. Sign in to Main records and create named users for the other workspaces. Keep the SQLite file, the sibling `uploads` directory and the master key on persistent storage. When moving an existing database, copy its original bill attachments into the sibling `uploads` directory and point `SITHEE_MASTER_KEY_FILE` at its original key.

Save the verified company profile and configure the production GST provider in Settings. Test the exact provider configuration in a separate staging environment before issuing live documents. **Test connection** checks reachability. Confirm document eligibility and tax treatment with the company’s accountant before going live.

Back up the database, attachments and master key together. Use a SQLite-consistent backup or stop the service before copying the files. Restore a backup to a separate location and verify it before relying on it.

### Recover an unconfirmed GST request

If the app reports an unconfirmed result, Main records should look up the invoice or credit note reference with the provider. A delayed or interrupted request can still have generated a document. If a document exists, preserve the audit and provider records and reconcile it with the integration provider before continuing. Only release the retry after the provider confirms it issued no document for that reference.

Run this from the production host with the same `NODE_ENV` and `SITHEE_DB` as the service:

```bash
npm run reconcile:gst -- TXN-1047 billing-admin "Provider case 123 confirmed that no document was issued"
```

The command records the operator and verification reference in the audit trail.

### Value split (full value and invoice value)

An unregistered bill can carry two values. The full value stays on the customer's account and is collected there;
the invoice value is what prints on the tax invoice, posts to the sales register and drives the e-way assessment,
so an ordinary delivery can stay below the threshold.

1. Save the bill at its full value and confirm payment.
2. Enter the value to show, choose **Analyse** — stock cost, discount band, GST mix and threshold are checked — then **Apply value split**.
3. Print either copy: the full-value customer copy or the tax invoice.
4. Choose **Add sale to main**. It posts once, without review, and is tagged **Sales added to main**.

Quantities, HSN and GST rates never change; only the discount moves. A receipt collected in either workspace reduces both
ledgers, capped per side, so no rupee is collected twice and none is missed. A split is refused once an IRN, an active
e-way bill, a credit note or a receipt exists. Run `npm run test:dual`.

