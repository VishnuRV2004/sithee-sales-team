"use strict";
/* SQLite persistence (Node built-in driver, no external dependencies). */

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = path.join(__dirname, "..", "data");
if (process.env.NODE_ENV === "production" && !process.env.SITHEE_DB) {
  throw new Error("Set SITHEE_DB to the production SQLite file before starting Sithee");
}
if (process.env.NODE_ENV === "production" && process.platform !== "win32") process.umask(0o077);
const DB_PATH = path.resolve(process.env.SITHEE_DB || path.join(DATA_DIR, "sithee.db"));
const UPLOAD_DIR = process.env.NODE_ENV === "production"
  ? path.join(path.dirname(DB_PATH), "uploads")
  : path.join(__dirname, "..", "uploads");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true, mode: 0o750 });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;");

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('l1','l2','l3','admin')),
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  legal_name      TEXT,
  gstin           TEXT,
  pan             TEXT,
  billing_address TEXT,
  shipping_address TEXT,
  state_code      TEXT,
  pin             INTEGER,
  phone           TEXT,
  email           TEXT,
  is_registered   INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT,
  hsn         TEXT NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'PCS',
  rate        REAL NOT NULL,
  gst_rate    REAL NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bills (
  id                TEXT PRIMARY KEY,
  invoice_no        TEXT UNIQUE,
  invoice_date      TEXT NOT NULL,
  customer_id       INTEGER,
  customer_name     TEXT NOT NULL,
  customer_gstin    TEXT,
  customer_state    TEXT,
  customer_address  TEXT,
  customer_pan      TEXT,
  customer_pin      INTEGER,
  customer_city     TEXT,
  customer_phone    TEXT,
  customer_email    TEXT,
  place_of_supply   TEXT,
  items            TEXT NOT NULL,
  discount          REAL NOT NULL DEFAULT 0,
  subtotal          REAL NOT NULL,
  taxable           REAL NOT NULL,
  cgst              REAL NOT NULL,
  sgst              REAL NOT NULL,
  igst              REAL NOT NULL,
  cess              REAL NOT NULL DEFAULT 0,
  round_off         REAL NOT NULL DEFAULT 0,
  total             REAL NOT NULL,
  source_value      REAL NOT NULL,
  ai_revised        INTEGER NOT NULL DEFAULT 0,
  ai_reason         TEXT,
  ai_reviewer       TEXT,
  ai_analysis       TEXT,
  status            TEXT NOT NULL DEFAULT 'preparing',
  approved          INTEGER NOT NULL DEFAULT 0,
  approval_note     TEXT,
  reviewed_by       TEXT,
  reviewed_at       TEXT,
  return_reason     TEXT,
  irn               TEXT,
  ack_no            TEXT,
  ack_dt            TEXT,
  irn_status        TEXT,
  signed_invoice    TEXT,
  signed_qr         TEXT,
  irn_payload       TEXT,
  irn_response      TEXT,
  ewb_no            TEXT,
  ewb_dt            TEXT,
  ewb_valid_till    TEXT,
  ewb_payload       TEXT,
  ewb_response      TEXT,
  ewb_status        TEXT,
  transporter       TEXT,
  dispatch_from     TEXT,
  ship_to           TEXT,
  payment_terms     TEXT,
  notes             TEXT,
  original_file     TEXT,
  fy                TEXT NOT NULL,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  posted_at         TEXT
);

CREATE TABLE IF NOT EXISTS credit_notes (
  id          TEXT PRIMARY KEY,
  bill_id     TEXT NOT NULL,
  cn_no       TEXT NOT NULL UNIQUE,
  amount      REAL NOT NULL,
  reason      TEXT NOT NULL,
  irn         TEXT,
  irn_status  TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id    TEXT,
  actor      TEXT NOT NULL,
  role       TEXT,
  action     TEXT NOT NULL,
  detail     TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_bill ON audit(bill_id);

CREATE TABLE IF NOT EXISTS api_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  provider   TEXT NOT NULL,
  mode       TEXT NOT NULL,
  endpoint   TEXT NOT NULL,
  request    TEXT,
  response   TEXT,
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gst_document_issues (
  bill_id TEXT PRIMARY KEY REFERENCES bills(id),
  document_type TEXT NOT NULL,
  reference TEXT NOT NULL,
  started_at TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS counters (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bill_regenerations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id TEXT NOT NULL,
  target_total REAL NOT NULL,
  reason TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  before_snapshot TEXT NOT NULL,
  after_snapshot TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  discarded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_regenerations_bill ON bill_regenerations(bill_id);

CREATE TABLE IF NOT EXISTS bill_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id TEXT NOT NULL,
  session INTEGER NOT NULL,
  action TEXT NOT NULL,
  before_snapshot TEXT NOT NULL,
  after_snapshot TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  superseded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_bill_versions ON bill_versions(bill_id, session, id);
CREATE INDEX IF NOT EXISTS idx_bill_versions_former_invoice_no ON bill_versions(
  json_extract(before_snapshot, '$.invoice_no') COLLATE NOCASE
) WHERE action = 'Bill number corrected';
`);

// Existing databases predate the explicit customer locality field.
if (!db.prepare("PRAGMA table_info(customers)").all().some(c => c.name === "city")) {
  db.exec("ALTER TABLE customers ADD COLUMN city TEXT NOT NULL DEFAULT ''");
}
const billColumns = new Set(db.prepare("PRAGMA table_info(bills)").all().map(c => c.name));
const productColumns = new Set(db.prepare("PRAGMA table_info(products)").all().map(c => c.name));
for (const column of ['barcode', 'item_code']) {
  if (!productColumns.has(column)) db.exec(`ALTER TABLE products ADD COLUMN ${column} TEXT`);
}
if (!productColumns.has('inclusive_rate')) db.exec('ALTER TABLE products ADD COLUMN inclusive_rate REAL');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL AND barcode <> ''");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_products_item_code ON products(item_code COLLATE NOCASE) WHERE item_code IS NOT NULL AND item_code <> ''");
for (const [column, type] of Object.entries({ created_role: "TEXT", original_snapshot: "TEXT", active_regeneration_id: "INTEGER", payment_plan: "TEXT", edit_session: "INTEGER NOT NULL DEFAULT 0", deleted_at: "TEXT", deleted_by: "TEXT", deletion_reason: "TEXT", deleted_stock_ref: "TEXT", draft_invoice_no: "TEXT" })) {
  if (!billColumns.has(column)) db.exec(`ALTER TABLE bills ADD COLUMN ${column} ${type}`);
}
if (!billColumns.has("preparation_only")) {
  db.exec("ALTER TABLE bills ADD COLUMN preparation_only INTEGER NOT NULL DEFAULT 0 CHECK(preparation_only IN (0, 1))");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_bills_draft_invoice_no ON bills(draft_invoice_no COLLATE NOCASE) WHERE draft_invoice_no IS NOT NULL");
db.exec("CREATE INDEX IF NOT EXISTS idx_bills_invoice_no_nocase ON bills(invoice_no COLLATE NOCASE) WHERE invoice_no IS NOT NULL");
db.exec(`UPDATE bills SET created_role = (SELECT role FROM users WHERE username = bills.created_by)
  WHERE created_role IS NULL`);
// Older versions cleared the posting time when reopening a bill. Recover it from the last posted snapshot.
db.exec(`UPDATE bills SET posted_at = (
  SELECT COALESCE(json_extract(v.before_snapshot, '$.posted_at'), bills.created_at)
  FROM bill_versions v WHERE v.bill_id = bills.id AND v.action = 'Reopened for editing'
    AND json_extract(v.before_snapshot, '$.status') = 'posted'
  ORDER BY v.id DESC LIMIT 1
) WHERE posted_at IS NULL AND edit_session > 0`);

// Additive operations schema: existing invoices and products are preserved.
db.exec(`
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  gstin TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL DEFAULT '33',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_accounts (
  product_id INTEGER PRIMARY KEY REFERENCES products(id),
  quantity REAL NOT NULL DEFAULT 0,
  average_cost REAL NOT NULL DEFAULT 0 CHECK(average_cost >= 0),
  reorder_level REAL NOT NULL DEFAULT 0 CHECK(reorder_level >= 0)
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL CHECK(kind IN ('opening','adjustment','purchase','sale')),
  reference TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_cost REAL NOT NULL,
  balance REAL NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(product_id,kind,reference)
);
CREATE INDEX IF NOT EXISTS idx_stock_product_date ON stock_movements(product_id,created_at,id);
CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  supplier_name TEXT NOT NULL,
  supplier_state TEXT NOT NULL,
  supplier_gstin TEXT NOT NULL DEFAULT '',
  invoice_no TEXT NOT NULL DEFAULT '',
  purchase_date TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL,
  taxable REAL NOT NULL,
  cgst REAL NOT NULL,
  sgst REAL NOT NULL,
  igst REAL NOT NULL,
  round_off REAL NOT NULL,
  total REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','received','cancelled')),
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  received_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_supplier_invoice
  ON purchases(supplier_id,invoice_no COLLATE NOCASE) WHERE status='received';
CREATE TABLE IF NOT EXISTS purchase_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id TEXT NOT NULL REFERENCES purchases(id),
  amount REAL NOT NULL CHECK(amount > 0),
  payment_date TEXT NOT NULL,
  reference TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_payment ON purchase_payments(purchase_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_payment_ref ON purchase_payments(purchase_id,reference COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS customer_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id TEXT NOT NULL REFERENCES bills(id),
  amount REAL NOT NULL CHECK(amount > 0),
  receipt_date TEXT NOT NULL,
  reference TEXT NOT NULL COLLATE NOCASE,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(bill_id,reference)
);
CREATE TABLE IF NOT EXISTS bill_due_dates (
  bill_id TEXT PRIMARY KEY REFERENCES bills(id),
  due_date TEXT NOT NULL,
  actor TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id TEXT NOT NULL REFERENCES purchases(id),
  amount REAL NOT NULL CHECK(amount > 0),
  credit_date TEXT NOT NULL,
  reference TEXT NOT NULL COLLATE NOCASE,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(purchase_id,reference)
);
CREATE TABLE IF NOT EXISTS account_payments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  party_type TEXT NOT NULL CHECK(party_type IN ('customer','supplier')),
  party_id TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  payment_date TEXT NOT NULL,
  method TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL,
  parts TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL CHECK(state IN ('confirmed','pending','reversed')),
  settled_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  reversal_reason TEXT NOT NULL DEFAULT '',
  reversed_at TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS account_payment_reference
  ON account_payments(party_type,party_id,reference COLLATE NOCASE)
  WHERE reference<>'' AND state<>'reversed';
CREATE TABLE IF NOT EXISTS account_allocations (
  payment_id TEXT NOT NULL REFERENCES account_payments(id),
  bill_id TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  PRIMARY KEY(payment_id,bill_id)
);
CREATE INDEX IF NOT EXISTS account_allocation_bill ON account_allocations(bill_id);
CREATE TABLE IF NOT EXISTS account_expenses (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  payee TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'paid' CHECK(state IN ('paid','cancelled')),
  reason TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cancelled_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS account_expense_reference
  ON account_expenses(reference COLLATE NOCASE) WHERE reference<>'' AND state='paid';
`);

function prepare(sql) { return db.prepare(sql); }

function get(sql, ...params) {
  return db.prepare(sql).get(...params);
}
function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}
function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}

let transactionDepth = 0;
let savepointSeq = 0;

/**
 * Run `fn` inside a transaction; rolls back on any error.
 * Re-entrant: nested calls open a savepoint so a caller may wrap functions that
 * already transact (approval reserves an invoice number, posting moves stock).
 */
function transaction(fn) {
  if (transactionDepth > 0) {
    const name = `sp_${++savepointSeq}`;
    transactionDepth += 1;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const result = fn();
      db.exec(`RELEASE ${name}`);
      return result;
    } catch (e) {
      try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch (_) {}
      throw e;
    } finally {
      transactionDepth -= 1;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  transactionDepth = 1;
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch (_) {}
    throw e;
  } finally {
    transactionDepth = 0;
  }
}

function nextCounter(name) {
  return transaction(() => {
    const row = get("SELECT value FROM counters WHERE name = ?", name);
    const value = row ? row.value + 1 : 1;
    run("INSERT INTO counters(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", name, value);
    return value;
  });
}

function parse(row, fields) {
  if (!row) return row;
  const out = { ...row };
  for (const f of fields) {
    if (out[f] != null) {
      try { out[f] = JSON.parse(out[f]); } catch (_) { /* leave as-is */ }
    }
  }
  return out;
}

module.exports = {
  db, DB_PATH, UPLOAD_DIR, get, all, run, prepare, transaction, nextCounter, parse
};

/* ---------------- value split ----------------
   One bill, two ledgers: the actual value for the customer account, the official
   invoice value for the register, GST reports and the e-way assessment. */

db.exec(`
CREATE TABLE IF NOT EXISTS bill_dual_values (
  bill_id           TEXT PRIMARY KEY REFERENCES bills(id),
  state             TEXT NOT NULL CHECK (state IN ('applied','pushed')),
  threshold         REAL NOT NULL,
  threshold_basis   TEXT NOT NULL,
  safety_margin     REAL NOT NULL,
  actual_total      REAL NOT NULL,
  actual_taxable    REAL NOT NULL,
  actual_cgst       REAL NOT NULL,
  actual_sgst       REAL NOT NULL,
  actual_igst       REAL NOT NULL,
  actual_cess       REAL NOT NULL,
  actual_round_off  REAL NOT NULL,
  actual_discount   REAL NOT NULL,
  actual_items      TEXT NOT NULL,
  actual_plan       TEXT,
  official_total    REAL NOT NULL,
  official_taxable  REAL NOT NULL,
  official_discount REAL NOT NULL,
  target_total      REAL NOT NULL,
  prepaid           REAL NOT NULL DEFAULT 0,
  analysis          TEXT NOT NULL,
  reason            TEXT NOT NULL,
  reviewer          TEXT NOT NULL,
  pushed_at         TEXT,
  pushed_by         TEXT,
  main_invoice_no   TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
`);

const dualBillColumns = new Set(db.prepare("PRAGMA table_info(bills)").all().map(c => c.name));
if (!dualBillColumns.has("dual_state")) db.exec("ALTER TABLE bills ADD COLUMN dual_state TEXT");
for (const [table, columns] of [
  ["customer_receipts", { ledger: "TEXT NOT NULL DEFAULT 'official'", applied_official: "REAL NOT NULL DEFAULT 0", applied_actual: "REAL NOT NULL DEFAULT 0" }],
  ["account_allocations", { ledger: "TEXT NOT NULL DEFAULT 'official'", applied_official: "REAL NOT NULL DEFAULT 0", applied_actual: "REAL NOT NULL DEFAULT 0" }]
]) {
  const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const [column, type] of Object.entries(columns)) {
    if (!present.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}
// Collections recorded before the split existed settle the invoice value of their time.
// Versioned (PRAGMA user_version): a genuine zero on one ledger is indistinguishable
// from an un-backfilled row, so the pass must run exactly once and repair, not patch zeros.
require("./migrations").run();
