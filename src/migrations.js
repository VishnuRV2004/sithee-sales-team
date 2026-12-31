"use strict";
/* One-time data repairs, tracked by PRAGMA user_version. */

const { get, all, run, transaction } = require("./db");

const APPLIED_SPLIT_BACKFILL = 1;
const CREDIT_LEDGER_PARITY = 2;
const NEGATIVE_STOCK = 3;
const round2 = n => Math.round(Number(n || 0) * 100) / 100;

function cashFromPlan(bill) {
  if (!bill || !bill.payment_plan) return 0;
  let plan;
  try { plan = JSON.parse(bill.payment_plan); } catch (_) { return 0; }
  if (!plan || plan.needsReview) return 0;
  return round2((plan.parts || [])
    .filter(p => p.method !== "credit")
    .reduce((s, p) => s + Number(p.amount || 0), 0));
}

/* Reproduce the live allocation rule for a split bill, in collection order. */
function repairSplitAllocations() {
  for (const d of all("SELECT bill_id, official_total, actual_total, prepaid FROM bill_dual_values")) {
    const bill = get("SELECT payment_plan FROM bills WHERE id=?", d.bill_id);
    if (!bill) continue;
    const credits = round2(get("SELECT COALESCE(SUM(amount),0) AS s FROM credit_notes WHERE bill_id=?", d.bill_id).s);
    const cash = cashFromPlan(bill);
    const prepaid = round2(d.prepaid);
    let official = round2(d.official_total - credits - cash);
    let actual = round2(d.actual_total - credits - cash - prepaid);

    for (const r of all("SELECT id, amount FROM customer_receipts WHERE bill_id=? ORDER BY receipt_date, id", d.bill_id)) {
      const off = round2(Math.min(Number(r.amount), Math.max(0, official)));
      const act = round2(Math.min(Number(r.amount), Math.max(0, actual)));
      run("UPDATE customer_receipts SET applied_official=?, applied_actual=? WHERE id=?", off, act, r.id);
      official = round2(official - off);
      actual = round2(actual - act);
    }

    const allocs = all(`SELECT a.payment_id, a.bill_id, a.amount FROM account_allocations a
      JOIN account_payments p ON p.id=a.payment_id
      WHERE a.bill_id=? AND p.party_type='customer' AND p.state='confirmed'
      ORDER BY p.payment_date, p.created_at, a.payment_id`, d.bill_id);
    for (const a of allocs) {
      const off = round2(Math.min(Number(a.amount), Math.max(0, official)));
      const act = round2(Math.min(Number(a.amount), Math.max(0, actual)));
      run("UPDATE account_allocations SET applied_official=?, applied_actual=? WHERE payment_id=? AND bill_id=?",
        off, act, a.payment_id, a.bill_id);
      official = round2(official - off);
      actual = round2(actual - act);
    }

    // A pending cheque settles nothing until clearance; the live code re-checks it then.
    run(`UPDATE account_allocations SET applied_official=0, applied_actual=0 WHERE bill_id=?
      AND payment_id IN (SELECT id FROM account_payments WHERE party_type='customer' AND state='pending')`,
      d.bill_id);
  }
}

function migrate() {
  let version = get("PRAGMA user_version")?.user_version || 0;
  if (version >= NEGATIVE_STOCK) return;

  if (version < APPLIED_SPLIT_BACKFILL) {
    transaction(() => {
      // Without a split both ledgers carry the invoice value, so a collection settles both.
      run(`UPDATE customer_receipts SET applied_official=amount, applied_actual=amount
        WHERE bill_id NOT IN (SELECT bill_id FROM bill_dual_values)`);
      run(`UPDATE account_allocations SET applied_official=amount, applied_actual=amount
        WHERE bill_id NOT IN (SELECT bill_id FROM bill_dual_values)`);
      repairSplitAllocations();
      run(`UPDATE bills SET dual_state='pushed'
        WHERE dual_state IS NULL AND id IN (SELECT bill_id FROM bill_dual_values WHERE state='pushed')`);
      run(`PRAGMA user_version = ${APPLIED_SPLIT_BACKFILL}`);
    });
    version = APPLIED_SPLIT_BACKFILL;
  }

  if (version < CREDIT_LEDGER_PARITY) {
    // Credit notes now reduce the customer's actual balance as well as the invoice value,
    // so collections already applied to a credited split bill are re-shared.
    transaction(() => {
      repairSplitAllocations();
      run(`PRAGMA user_version = ${CREDIT_LEDGER_PARITY}`);
    });
  }

  // SQLite cannot drop a CHECK in place, so rebuild the table without quantity >= 0.
  transaction(() => {
    run(`CREATE TABLE inventory_accounts_new (
      product_id INTEGER PRIMARY KEY REFERENCES products(id),
      quantity REAL NOT NULL DEFAULT 0,
      average_cost REAL NOT NULL DEFAULT 0 CHECK(average_cost >= 0),
      reorder_level REAL NOT NULL DEFAULT 0 CHECK(reorder_level >= 0)
    )`);
    run(`INSERT INTO inventory_accounts_new(product_id,quantity,average_cost,reorder_level)
      SELECT product_id,quantity,average_cost,reorder_level FROM inventory_accounts`);
    run("DROP TABLE inventory_accounts");
    run("ALTER TABLE inventory_accounts_new RENAME TO inventory_accounts");
    run(`PRAGMA user_version = ${NEGATIVE_STOCK}`);
  });
}

module.exports = { run: migrate, APPLIED_SPLIT_BACKFILL, CREDIT_LEDGER_PARITY, NEGATIVE_STOCK };
