"use strict";
/* SQLite persistence (Node built-in driver, no external dependencies). */

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = path.join(__dirname, "..", "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o750 });
const DB_PATH = process.env.SITHEE_DB || path.join(DATA_DIR, "sithee.db");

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
`);

// Existing databases predate the explicit customer locality field.
if (!db.prepare("PRAGMA table_info(customers)").all().some(c => c.name === "city")) {
  db.exec("ALTER TABLE customers ADD COLUMN city TEXT NOT NULL DEFAULT ''");
}
const billColumns = new Set(db.prepare("PRAGMA table_info(bills)").all().map(c => c.name));
for (const [column, type] of Object.entries({ created_role: "TEXT", original_snapshot: "TEXT", active_regeneration_id: "INTEGER" })) {
  if (!billColumns.has(column)) db.exec(`ALTER TABLE bills ADD COLUMN ${column} ${type}`);
}
db.exec(`UPDATE bills SET created_role = (SELECT role FROM users WHERE username = bills.created_by)
  WHERE created_role IS NULL`);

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

/** Run `fn` inside a transaction; rolls back on any error. */
function transaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch (_) {}
    throw e;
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
  db, DB_PATH, get, all, run, prepare, transaction, nextCounter, parse
};
