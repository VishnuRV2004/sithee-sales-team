"use strict";
/* Value split: keep the real value on the customer's actual ledger while the
   printed, registered and GST-relevant invoice carries a lower value. */
const { get, run, transaction } = require("./db");
const { HttpError } = require("./http");
const { computeInvoice, assess } = require("./gst/tax");
const { getCompany, getGst } = require("./settings");
const { isoNow, round2 } = require("./util");
const { repricePaymentPlan } = require("./payment-plan");
const bills = require("./bills");

const SAFETY_MARGIN = 500;
const MAX_DISCOUNT_PCT = 35;

const dualRow = id => get("SELECT * FROM bill_dual_values WHERE bill_id = ?", id);

function guard(row, user) {
  if (!["l1", "l2"].includes(user.role)) throw new HttpError(403, "Only main records or bill preparation can split a bill value");
  if (row.deleted_at) throw new HttpError(410, "Restore this bill before splitting its value");
  if (row.customer_gstin || get("SELECT gstin FROM customers WHERE id=?", row.customer_id)?.gstin) {
    throw new HttpError(400, "A value split applies to unregistered customers only");
  }
  if (row.irn) throw new HttpError(400, "An issued e-invoice fixes the invoice value; cancel the IRN first");
  if (row.ewb_no && row.ewb_status !== "CNL") throw new HttpError(400, "Cancel the active e-way bill before splitting the value");
  if (get("SELECT id FROM credit_notes WHERE bill_id=? LIMIT 1", row.id)) throw new HttpError(400, "Credit notes already reduce this invoice; split it before adjusting");
  if (!["preparing", "posted"].includes(row.status)) throw new HttpError(400, "Split the value on a draft or a saved sale");
}

function thresholdOf(row) {
  const a = assess(row, getCompany(), getGst());
  return { limit: a.ewbThreshold, basis: a.ewbBasis, value: a.value, required: a.ewbRequired };
}

function costOf(items) {
  let cost = 0; const missing = [];
  for (const it of items) {
    const acc = it.productId ? get("SELECT average_cost FROM inventory_accounts WHERE product_id=?", it.productId) : null;
    if (!acc || !(acc.average_cost > 0)) { missing.push(it.description); continue; }
    cost = round2(cost + acc.average_cost * Number(it.qty));
  }
  return { cost, missing };
}

function suggestions(row) {
  const t = thresholdOf(row);
  const ceiling = round2(t.limit - SAFETY_MARGIN);
  const floorByDiscount = round2(row.subtotal * (1 - MAX_DISCOUNT_PCT / 100));
  const floor = Math.max(1, Math.round(Math.min(ceiling, floorByDiscount)));
  const suggested = Math.max(floor, Math.floor(ceiling / 100) * 100);
  return { threshold: t, suggested, ceiling, floor };
}

function calculate(row, target) {
  const total = Number(target);
  if (!Number.isSafeInteger(total) || total < 1) throw new HttpError(400, "Enter the value to show in whole rupees");
  if (total >= row.total) throw new HttpError(400, `The value to show must be below the full value of ₹${row.total.toLocaleString("en-IN")}`);
  const t = thresholdOf(row);
  if (total > t.limit) throw new HttpError(400, `₹${total.toLocaleString("en-IN")} still crosses the ${t.basis} e-way threshold of ₹${t.limit.toLocaleString("en-IN")}`);
  const items = JSON.parse(row.items);
  const company = getCompany();
  const compute = d => computeInvoice(items, { discount: d / 100, supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply });
  let low = Math.round(row.discount * 100), high = Math.round(row.subtotal * 100) - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (compute(mid).total > total) low = mid + 1; else high = mid;
  }
  const computed = compute(low);
  if (computed.total !== total) throw new HttpError(400, "This exact amount is unreachable with the line rounding; try a nearby rupee");
  return computed;
}

function analyse(id, user) {
  const row = bills.getBill(id);
  guard(row, user);
  const { threshold, suggested, ceiling, floor } = suggestions(row);
  const { cost, missing } = costOf(JSON.parse(row.items));
  const warnings = [];
  if (!threshold.required) warnings.push(`The full value is already within the ${threshold.basis} threshold — a split is optional.`);
  if (cost && suggested < cost) warnings.push("The suggested value is below the weighted average cost of these goods.");
  if (missing.length) warnings.push(`No stock cost is recorded for ${missing.length} line(s); the margin check is partial.`);
  if (row.total && round2((row.total - suggested) / row.total * 100) > MAX_DISCOUNT_PCT) warnings.push(`The reduction exceeds the usual ${MAX_DISCOUNT_PCT}% discount band.`);
  if (dualRow(id)) warnings.push("A split is already applied; applying again replaces it.");
  return {
    ok: true,
    currentTotal: row.total,
    subtotal: row.subtotal,
    currentDiscount: row.discount,
    currentDiscountPct: row.subtotal ? round2(row.discount / row.subtotal * 100) : 0,
    threshold,
    headroom: round2(row.total - threshold.limit),
    safetyMargin: SAFETY_MARGIN,
    range: { lowest: Math.max(floor, cost || 1), highest: Math.min(ceiling, row.total - 1) },
    cost: { value: cost, missing, marginPct: suggested ? round2((suggested - cost) / suggested * 100) : 0 },
    suggestedTarget: suggested,
    warnings,
    reasonDraft: `Value shown below the ${threshold.basis} e-way threshold of ₹${threshold.limit.toLocaleString("en-IN")}; the full ₹${row.total.toLocaleString("en-IN")} stays on the customer account.`
  };
}

function preview(id, target, user) {
  const row = bills.getBill(id);
  guard(row, user);
  const computed = calculate(row, target);
  const { cost } = costOf(JSON.parse(row.items));
  const warnings = [];
  if (cost && computed.total < cost) warnings.push(`Below weighted average cost by ₹${round2(cost - computed.total).toLocaleString("en-IN")}.`);
  return {
    ok: true,
    billId: id,
    expectedUpdatedAt: row.updated_at,
    currentTotal: row.total,
    targetTotal: computed.total,
    reduction: round2(row.total - computed.total),
    reductionPct: row.total ? round2((row.total - computed.total) / row.total * 100) : 0,
    additionalDiscount: round2(computed.discount - row.discount),
    effectiveDiscountPct: computed.subtotal ? round2(computed.discount / computed.subtotal * 100) : 0,
    thresholdHeadroom: round2(thresholdOf(row).limit - computed.total),
    marginPct: cost && computed.total ? round2((computed.total - cost) / computed.total * 100) : null,
    warnings,
    proposed: computed
  };
}

function apply(id, input, user) {
  const reason = String(input.reason || "").trim();
  const reviewer = String(input.reviewer || "").trim();
  if (reason.length < 5 || reason.length > 300) throw new HttpError(400, "Enter a reason of 5–300 characters");
  if (reviewer.length < 3 || reviewer.length > 80) throw new HttpError(400, "Enter a reviewer name of 3–80 characters");
  return transaction(() => {
    const row = bills.getBill(id);
    guard(row, user);
    if (input.expectedUpdatedAt && input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "The bill changed. Analyse it again");
    if (get("SELECT id FROM customer_receipts WHERE bill_id=? LIMIT 1", id)) throw new HttpError(400, "Receipts are already recorded; split the value before collecting");
    const current = dualRow(id);
    if (current && current.state === "pushed") throw new HttpError(400, "This split is already in the sales register");
    // A regeneration already set the full value; keep it instead of the reduced total.
    const keepActual = current?.threshold_basis === "regeneration" ? current.actual_total : row.total;
    const computed = calculate(row, input.targetTotal);
    const threshold = thresholdOf(row);

    // Cash already taken above the value to show becomes a prepayment on the actual ledger.
    const before = row.payment_plan ? JSON.parse(row.payment_plan) : null;
    const cashBefore = before ? round2(before.parts.filter(p => p.method !== "credit").reduce((s, p) => s + p.amount, 0)) : 0;
    const plan = row.payment_plan ? repricePaymentPlan(row.payment_plan, computed.total, row.customer_id) : null;
    const cashAfter = plan ? round2(plan.parts.filter(p => p.method !== "credit").reduce((s, p) => s + p.amount, 0)) : 0;
    const prepaid = Math.max(0, round2(cashBefore - cashAfter));
    const now = isoNow();

    run(`UPDATE bills SET items=?, discount=?, subtotal=?, taxable=?, cgst=?, sgst=?, igst=?, cess=?,
      round_off=?, total=?, ai_revised=1, ai_reason=?, ai_reviewer=?, ai_analysis=?, payment_plan=?,
      dual_state='applied', updated_at=? WHERE id=?`,
      JSON.stringify(computed.items), computed.discount, computed.subtotal, computed.taxable,
      computed.cgst, computed.sgst, computed.igst, computed.cess, computed.roundOff, computed.total,
      reason.slice(0, 300), reviewer.slice(0, 80),
      JSON.stringify({ kind: "value-split", actualTotal: keepActual, targetTotal: computed.total, appliedBy: user.username, appliedAt: now }),
      plan ? JSON.stringify(plan) : null, now, id);

    run(`INSERT INTO bill_dual_values(bill_id,state,threshold,threshold_basis,safety_margin,actual_total,actual_taxable,
      actual_cgst,actual_sgst,actual_igst,actual_cess,actual_round_off,actual_discount,actual_items,actual_plan,
      official_total,official_taxable,official_discount,target_total,prepaid,analysis,reason,reviewer,created_by,created_at,updated_at)
      VALUES(?,'applied',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(bill_id) DO UPDATE SET state='applied', threshold=excluded.threshold,
      threshold_basis=excluded.threshold_basis, actual_total=excluded.actual_total, actual_taxable=excluded.actual_taxable,
      actual_cgst=excluded.actual_cgst, actual_sgst=excluded.actual_sgst, actual_igst=excluded.actual_igst,
      actual_cess=excluded.actual_cess, actual_round_off=excluded.actual_round_off, actual_discount=excluded.actual_discount,
      actual_items=excluded.actual_items, actual_plan=excluded.actual_plan, official_total=excluded.official_total,
      official_taxable=excluded.official_taxable, official_discount=excluded.official_discount,
      target_total=excluded.target_total, prepaid=excluded.prepaid, analysis=excluded.analysis,
      reason=excluded.reason, reviewer=excluded.reviewer, updated_at=excluded.updated_at`,
      id, threshold.limit, threshold.basis, SAFETY_MARGIN, keepActual, row.taxable, row.cgst, row.sgst,
      row.igst, row.cess, row.round_off, row.discount, row.items, row.payment_plan, computed.total,
      computed.taxable, computed.discount, computed.total, prepaid,
      JSON.stringify({ threshold, cost: costOf(JSON.parse(row.items)) }), reason.slice(0, 300),
      reviewer.slice(0, 80), user.username, now, now);

    bills.appendAudit(id, user.username, user.role,
      `Value split — full ₹${keepActual.toLocaleString("en-IN")} kept on the customer account, invoice value ₹${computed.total.toLocaleString("en-IN")} — ${reason.slice(0, 80)}`,
      JSON.stringify({ actualTotal: keepActual, officialTotal: computed.total, prepaid, reviewer }));
    require("./bill-history").checkpoint(row, bills.getBill(id), user, "Value split applied");
    return bills.serialize(bills.getBill(id));
  });
}

function push(id, user) {
  return transaction(() => {
    const row = bills.getBill(id);
    const d = dualRow(id);
    // A retried push returns the existing sale, even if a credit note or document now blocks a split.
    if (d && d.state === "pushed") return { bill: bills.serialize(row), alreadyPushed: true };
    guard(row, user);
    if (!d) throw new HttpError(400, "Apply a value split before adding the sale to main");
    if (row.status !== "posted") {
      bills.requireReviewedPayment(row);
      if (["preparing", "awaiting"].includes(row.status)) {
        // Main records may push a preparation bill; approve it under its own workspace role.
        const origin = row.created_role || get("SELECT role FROM users WHERE username=?", row.created_by)?.role;
        bills.approveBill(id, "Value-split bill approved for the sales register",
          origin === user.role ? user : { ...user, role: origin });
      }
      bills.postBill(id, user);
    }
    const now = isoNow();
    const final = bills.getBill(id);
    run("UPDATE bill_dual_values SET state='pushed', pushed_at=?, pushed_by=?, main_invoice_no=?, updated_at=? WHERE bill_id=?",
      now, user.username, final.invoice_no, now, id);
    run("UPDATE bills SET dual_state='pushed' WHERE id=?", id);
    bills.appendAudit(id, user.username, user.role,
      `Sales added to main — invoice value ₹${Number(final.total).toLocaleString("en-IN")} posted to the sales register`, null);
    return { bill: bills.serialize(bills.getBill(id)), alreadyPushed: false };
  });
}

function revert(id, user) {
  return transaction(() => {
    const row = bills.getBill(id);
    const d = dualRow(id);
    if (!d) throw new HttpError(400, "No value split to undo");
    if (d.state === "pushed") throw new HttpError(400, "The sale is already in the register; reopen the bill to change it");
    if (get("SELECT id FROM customer_receipts WHERE bill_id=? LIMIT 1", id)) throw new HttpError(400, "Receipts exist against this split");
    const now = isoNow();
    run(`UPDATE bills SET items=?, discount=?, taxable=?, cgst=?, sgst=?, igst=?, cess=?, round_off=?,
      total=?, ai_revised=0, ai_reason=NULL, ai_reviewer=NULL, ai_analysis=NULL, payment_plan=?,
      dual_state=NULL, updated_at=? WHERE id=?`, d.actual_items, d.actual_discount, d.actual_taxable,
      d.actual_cgst, d.actual_sgst, d.actual_igst, d.actual_cess, d.actual_round_off, d.actual_total,
      d.actual_plan, now, id);
    run("DELETE FROM bill_dual_values WHERE bill_id=?", id);
    bills.appendAudit(id, user.username, user.role, `Value split undone — full value ₹${d.actual_total.toLocaleString("en-IN")} restored`, null);
    return bills.serialize(bills.getBill(id));
  });
}

function summary(row) {
  const d = dualRow(row.id);
  if (!d) return null;
  return {
    state: d.state,
    actualTotal: d.actual_total,
    actualTaxable: d.actual_taxable,
    actualCgst: d.actual_cgst,
    actualSgst: d.actual_sgst,
    actualIgst: d.actual_igst,
    actualCess: d.actual_cess,
    actualRoundOff: d.actual_round_off,
    actualDiscount: d.actual_discount,
    actualItems: JSON.parse(d.actual_items),
    officialTotal: d.official_total,
    reduction: round2(d.actual_total - d.official_total),
    prepaid: d.prepaid,
    threshold: d.threshold,
    thresholdBasis: d.threshold_basis,
    reason: d.reason,
    reviewer: d.reviewer,
    pushedAt: d.pushed_at,
    pushedBy: d.pushed_by,
    mainInvoiceNo: d.main_invoice_no
  };
}

module.exports = { analyse, preview, apply, push, revert, summary, dualRow, thresholdOf, SAFETY_MARGIN, MAX_DISCOUNT_PCT };
