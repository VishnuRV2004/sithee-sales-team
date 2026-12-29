"use strict";
/* User-directed discount proposals. All totals are computed by the existing tax engine. */
const { get, run, transaction } = require("./db");
const { HttpError } = require("./http");
const { getBill, serialize, appendAudit, REGENERATION_THRESHOLD } = require("./bills");
const { computeInvoice } = require("./gst/tax");
const { getCompany } = require("./settings");
const { isoNow, round2 } = require("./util");
const { repricePaymentPlan } = require("./payment-plan");

const valueFields = ["items", "discount", "subtotal", "taxable", "cgst", "sgst", "igst", "cess", "round_off", "total", "ai_revised", "ai_reason", "ai_reviewer", "ai_analysis", "payment_plan"];

function eligible(row, user) {
  if (user.role !== "l2") throw new HttpError(403, "Only Bill preparation can regenerate bills");
  const origin = row.created_role || get("SELECT role FROM users WHERE username = ?", row.created_by)?.role;
  if (origin !== "l2") throw new HttpError(400, "Regeneration is available only for bills created in Bill preparation");
  if (row.customer_gstin || get("SELECT gstin FROM customers WHERE id=?", row.customer_id)?.gstin) throw new HttpError(400, "AI regeneration is not available for GST-registered customers");
  if (row.status !== "preparing") throw new HttpError(400, "Only a bill in preparation can be regenerated");
  if (row.invoice_no || row.irn || row.ewb_no) throw new HttpError(400, "An already numbered or documented invoice cannot be regenerated");
  if (row.active_regeneration_id) throw new HttpError(400, "Discard the current regenerated draft before making another proposal");
  if (!(row.total >= REGENERATION_THRESHOLD)) throw new HttpError(400, "Regeneration requires an invoice total of ₹1,00,000 or more (including GST)");
}

function calculate(row, target) {
  const targetTotal = Number(target);
  if (!Number.isSafeInteger(targetTotal) || targetTotal < 1 || targetTotal >= row.total) {
    throw new HttpError(400, "Enter a positive whole-rupee target below the current invoice total");
  }
  const items = JSON.parse(row.items);
  const company = getCompany();
  const compute = cents => computeInvoice(items, { discount: cents / 100, supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply });
  let low = Math.round(row.discount * 100), high = Math.round(row.subtotal * 100) - 1;
  // Find the smallest additional discount that reaches the chosen rounded total.
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (compute(mid).total > targetTotal) low = mid + 1;
    else high = mid;
  }
  const computed = compute(low);
  if (computed.total !== targetTotal) throw new HttpError(400, "This target cannot be reached with the invoice's line rounding; choose another amount");
  return computed;
}

function preview(id, input, user) {
  const row = getBill(id);
  eligible(row, user);
  const proposed = calculate(row, input.targetTotal);
  return {
    billId: id, expectedUpdatedAt: row.updated_at, currentTotal: row.total,
    currentTaxable: row.taxable, currentDiscount: row.discount, targetTotal: proposed.total,
    reduction: round2(row.total - proposed.total), additionalDiscount: round2(proposed.discount - row.discount), proposed
  };
}

function accept(id, input, user) {
  const reason = String(input.reason || "").trim();
  const reviewer = String(input.reviewer || "").trim();
  if (reason.length < 5 || reason.length > 300) throw new HttpError(400, "Enter a reduction reason of 5–300 characters");
  if (reviewer.length < 3 || reviewer.length > 80) throw new HttpError(400, "Enter a reviewer name of 3–80 characters");
  return transaction(() => {
    const row = getBill(id);
    eligible(row, user);
    if (!input.expectedUpdatedAt || input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "The bill changed. Preview the reduction again before accepting");
    const proposed = calculate(row, input.targetTotal);
    const now = isoNow();
    const after = {
      ...row, items: JSON.stringify(proposed.items), discount: proposed.discount,
      payment_plan: row.payment_plan ? JSON.stringify(repricePaymentPlan(row.payment_plan, proposed.total, row.customer_id)) : null,
      subtotal: proposed.subtotal, taxable: proposed.taxable, cgst: proposed.cgst, sgst: proposed.sgst,
      igst: proposed.igst, cess: proposed.cess, round_off: proposed.roundOff, total: proposed.total,
      ai_revised: 1, ai_reason: reason, ai_reviewer: reviewer,
      ai_analysis: JSON.stringify({ kind: "regeneration", originalTotal: row.total, targetTotal: proposed.total, appliedBy: user.username, appliedAt: now })
    };
    const inserted = run(`INSERT INTO bill_regenerations(bill_id,target_total,reason,reviewer,before_snapshot,after_snapshot,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?)`, id, proposed.total, reason, reviewer, JSON.stringify(row), JSON.stringify(after), user.username, now);
    run(`UPDATE bills SET ${valueFields.map(f => `${f}=?`).join(",")}, original_snapshot=COALESCE(original_snapshot,?), active_regeneration_id=?, updated_at=? WHERE id=?`,
      ...valueFields.map(f => after[f]), JSON.stringify(row), Number(inserted.lastInsertRowid), now, id);
    appendAudit(id, user.username, user.role, `Regenerated draft accepted — ₹${row.total} → ₹${proposed.total}`, JSON.stringify({ reason, reviewer, discount: proposed.discount, reduction: row.total - proposed.total }));
    require("./bill-history").checkpoint(row, getBill(id), user, "Regenerated bill applied");
    return serialize(getBill(id));
  });
}

function discard(id, user) {
  if (user.role !== "l2") throw new HttpError(403, "Only Bill preparation can discard a regenerated draft");
  return transaction(() => {
    const row = getBill(id);
    if (row.status !== "preparing") throw new HttpError(400, "Return the bill to preparation before discarding its regeneration");
    const revision = get("SELECT * FROM bill_regenerations WHERE id=? AND bill_id=? AND discarded_at IS NULL", row.active_regeneration_id || 0, id);
    if (!revision) throw new HttpError(400, "No active regenerated draft to discard");
    const before = JSON.parse(revision.before_snapshot);
    const now = isoNow();
    run(`UPDATE bills SET ${valueFields.map(f => `${f}=?`).join(",")}, active_regeneration_id=NULL, updated_at=? WHERE id=?`, ...valueFields.map(f => before[f]), now, id);
    run("UPDATE bill_regenerations SET discarded_at=? WHERE id=?", now, revision.id);
    appendAudit(id, user.username, user.role, "Regenerated draft discarded — original working bill restored", JSON.stringify({ regenerationId: revision.id }));
    require("./bill-history").checkpoint(row, getBill(id), user, "Regeneration discarded");
    return serialize(getBill(id));
  });
}

module.exports = { preview, accept, discard };
