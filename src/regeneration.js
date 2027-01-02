"use strict";
/* User-directed unit price proposals, calculated by the existing tax engine. */
const { get, run, transaction } = require("./db");
const { HttpError } = require("./http");
const { getBill, serialize, appendAudit, REGENERATION_THRESHOLD } = require("./bills");
const { computeInvoice } = require("./gst/tax");
const { getCompany } = require("./settings");
const { isoNow, round2 } = require("./util");
const { repricePaymentPlan, normalizePaymentPlan } = require("./payment-plan");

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
  const options = { supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply };
  const scaledItems = factor => items.map(item => {
    const field = item.inclusiveRate == null ? "rate" : "inclusiveRate";
    const price = item[field];
    return { ...item, [field]: Math.min(price, round2(price * factor)) };
  });

  // Find the lowest proportional prices that still cover the target at paise precision.
  const scaleSteps = 1_000_000_000;
  let minScale = 0, maxScale = scaleSteps;
  while (minScale < maxScale) {
    const mid = Math.floor((minScale + maxScale) / 2);
    const candidate = computeInvoice(scaledItems(mid / scaleSteps), { ...options, discount: row.discount });
    if (candidate.total >= targetTotal) maxScale = mid;
    else minScale = mid + 1;
  }
  const proposedItems = minScale === scaleSteps ? items : scaledItems(minScale / scaleSteps);
  const compute = cents => computeInvoice(proposedItems, { ...options, discount: cents / 100 });
  const atExistingDiscount = compute(Math.round(row.discount * 100));
  if (atExistingDiscount.total === targetTotal) return atExistingDiscount;

  // A one-paise change on a bulk line can jump over the target. Reconcile that gap separately.
  let low = Math.round(row.discount * 100), high = Math.round(atExistingDiscount.subtotal * 100) - 1;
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
  const unitPrices = JSON.parse(row.items).map((item, index) => {
    const revised = proposed.items[index];
    return {
      description: item.description, inclusive: item.inclusiveRate != null,
      original: item.inclusiveRate ?? item.rate, revised: revised.inclusiveRate ?? revised.rate
    };
  });
  return {
    billId: id, expectedUpdatedAt: row.updated_at, currentTotal: row.total,
    currentTaxable: row.taxable, currentDiscount: row.discount, targetTotal: proposed.total,
    reduction: round2(row.total - proposed.total), additionalDiscount: round2(proposed.discount - row.discount), unitPrices, proposed
  };
}
// The collection stays intact: cap what was already taken at the reduced total and
// carry the excess on the prepaid ledger instead of scaling every part by ratio.
function cappedPlan(stored, total, customerId, prepaid) {
  if (!stored) return null;
  const input = JSON.parse(stored);
  const cash = round2(input.parts.filter(p => p.method !== "credit").reduce((s, p) => s + p.amount, 0));
  let left = round2(Math.min(cash, total));
  const parts = [];
  for (const part of input.parts.filter(p => p.method !== "credit")) {
    const amount = round2(Math.min(part.amount, left));
    if (amount > 0) { parts.push({ ...part, amount }); left = round2(left - amount); }
  }
  const credit = round2(total - round2(parts.reduce((s, p) => s + p.amount, 0)));
  if (credit > 0) parts.push({ method: "credit", amount: credit, reference: "" });
  return { ...normalizePaymentPlan({ method: parts.length > 1 ? "split" : parts[0].method, parts }, total, customerId), needsReview: false };
}
function accept(id, input, user) {
  const reason = String(input.reason || "").trim();
  const reviewer = String(input.reviewer || "").trim();
  if (reason.length < 5 || reason.length > 300) throw new HttpError(400, "Enter a reduction reason of 5–300 characters");
  if (reviewer.length < 3 || reviewer.length > 80) throw new HttpError(400, "Enter a reviewer name of 3–80 characters");
  if (input.destination !== undefined && !["prep", "main"].includes(input.destination)) {
    throw new HttpError(400, "Choose where to save the revised draft");
  }
  return transaction(() => {
    const row = getBill(id);
    eligible(row, user);
    if (!input.expectedUpdatedAt || input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "The bill changed. Preview the reduction again before accepting");
    const proposed = calculate(row, input.targetTotal);
    const preparationOnly = input.destination === undefined ? row.preparation_only : Number(input.destination === "prep");
    const now = isoNow();
    // The money was already collected at the original total. Keep that collection
    // intact and point only the booked value at the reduced total, so Bill
    // preparation still carries the full amount while Main records the reduction.
    const collected = row.payment_plan
      ? round2(JSON.parse(row.payment_plan).parts.filter(p => p.method !== "credit").reduce((sum, p) => sum + p.amount, 0))
      : 0;
    const prepaid = Math.max(0, round2(collected - proposed.total));
    const plan = cappedPlan(row.payment_plan, proposed.total, row.customer_id, prepaid);
    const after = {
      ...row, items: JSON.stringify(proposed.items), discount: proposed.discount, preparation_only: preparationOnly,
      payment_plan: plan ? JSON.stringify(plan) : null,
      subtotal: proposed.subtotal, taxable: proposed.taxable, cgst: proposed.cgst, sgst: proposed.sgst,
      igst: proposed.igst, cess: proposed.cess, round_off: proposed.roundOff, total: proposed.total,
      ai_revised: 1, ai_reason: reason, ai_reviewer: reviewer,
      ai_analysis: JSON.stringify({ kind: "regeneration", originalTotal: row.total, targetTotal: proposed.total, appliedBy: user.username, appliedAt: now })
    };
    const inserted = run(`INSERT INTO bill_regenerations(bill_id,target_total,reason,reviewer,before_snapshot,after_snapshot,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?)`, id, proposed.total, reason, reviewer, JSON.stringify(row), JSON.stringify(after), user.username, now);
    run(`UPDATE bills SET ${valueFields.map(f => `${f}=?`).join(",")}, original_snapshot=COALESCE(original_snapshot,?), active_regeneration_id=?, preparation_only=?, updated_at=? WHERE id=?`,
      ...valueFields.map(f => after[f]), JSON.stringify(row), Number(inserted.lastInsertRowid), preparationOnly, now, id);
      // Full value stays on the preparation ledger; the reduced value is what Main sees.
    run(`INSERT INTO bill_dual_values(bill_id,state,threshold,threshold_basis,safety_margin,actual_total,actual_taxable,
      actual_cgst,actual_sgst,actual_igst,actual_cess,actual_round_off,actual_discount,actual_items,actual_plan,
      official_total,official_taxable,official_discount,target_total,prepaid,analysis,reason,reviewer,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(bill_id) DO UPDATE SET state='applied', threshold=excluded.threshold,
      threshold_basis=excluded.threshold_basis, actual_total=excluded.actual_total, actual_taxable=excluded.actual_taxable,
      actual_cgst=excluded.actual_cgst, actual_sgst=excluded.actual_sgst, actual_igst=excluded.actual_igst,
      actual_cess=excluded.actual_cess, actual_round_off=excluded.actual_round_off, actual_discount=excluded.actual_discount,
      actual_items=excluded.actual_items, actual_plan=excluded.actual_plan, official_total=excluded.official_total,
      official_taxable=excluded.official_taxable, official_discount=excluded.official_discount,
      target_total=excluded.target_total, prepaid=excluded.prepaid, analysis=excluded.analysis,
      reason=excluded.reason, reviewer=excluded.reviewer, updated_at=excluded.updated_at`,
      id, "applied", 0, "regeneration", 0, row.total, row.taxable, row.cgst, row.sgst, row.igst, row.cess,
      row.round_off, row.discount, row.items, row.payment_plan, proposed.total, proposed.taxable, proposed.discount,
      proposed.total, prepaid, JSON.stringify({ kind: "regeneration" }), reason.slice(0, 300),
      reviewer.slice(0, 80), user.username, now, now);
    appendAudit(id, user.username, user.role, `Regenerated draft accepted — ₹${row.total} → ₹${proposed.total}`, JSON.stringify({ reason, reviewer, discount: proposed.discount, reduction: row.total - proposed.total, destination: preparationOnly ? "prep" : "main" }));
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
    run("DELETE FROM bill_dual_values WHERE bill_id=?", id);
    appendAudit(id, user.username, user.role, "Regenerated draft discarded — original working bill restored", JSON.stringify({ regenerationId: revision.id }));
    require("./bill-history").checkpoint(row, getBill(id), user, "Regeneration discarded");
    return serialize(getBill(id));
  });
}

module.exports = { preview, accept, discard };
