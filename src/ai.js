"use strict";
/* Deterministic GST assistant for bill preparation.
   It checks HSN codes and GST rates against the product master, recomputes the
   invoice, and proposes a corrected draft. It never changes a bill silently. */

const { all, run } = require("./db");
const { HttpError } = require("./http");
const { computeInvoice } = require("./gst/tax");
const { getBill, appendAudit, serialize } = require("./bills");
const { getCompany, getGst } = require("./settings");
const { round2 } = require("./util");
const { repricePaymentPlan } = require("./payment-plan");

function analyze(id) {
  const row = getBill(id);
  const items = JSON.parse(row.items || "[]");
  const products = all("SELECT * FROM products WHERE active = 1");
  const issues = [];
  const proposals = [];

  items.forEach((it, i) => {
    const hsn = String(it.hsn || "").replace(/\D/g, "");
    const product = products.find(p => String(p.hsn) === hsn && p.name.toLowerCase() === String(it.description).toLowerCase())
      || products.find(p => String(p.hsn) === hsn);
    if (!/^\d{4,8}$/.test(hsn)) {
      issues.push({ item: i + 1, field: "HSN", severity: "high", message: `Invalid HSN code "${it.hsn || "—"}" (must be 4-8 digits).` });
    } else if (!product) {
      issues.push({ item: i + 1, field: "HSN", severity: "medium", message: `HSN ${hsn} is not in the product master.` });
    }
    if (product && Number(it.gstRate) !== Number(product.gst_rate)) {
      issues.push({
        item: i + 1, field: "GST rate", severity: "high",
        message: `GST ${it.gstRate}% does not match the ${product.gst_rate}% rate on the product master for "${product.name}".`
      });
      proposals.push({ index: i, gstRate: Number(product.gst_rate) });
    }
    if (!(Number(it.qty) > 0)) issues.push({ item: i + 1, field: "Quantity", severity: "high", message: "Quantity must be positive." });
    if (!(Number(it.rate) >= 0)) issues.push({ item: i + 1, field: "Rate", severity: "high", message: "Rate cannot be negative." });
  });

  if (Number(row.discount) > 0 && !row.notes && !row.ai_reason) {
    issues.push({ item: 0, field: "Discount", severity: "medium", message: "A discount is applied but no supporting note is recorded." });
  }

  if (proposals.length === 0) {
    return {
      ok: true,
      revised: false,
      issues,
      message: issues.length ? "No rate corrections needed; resolve the listed observations before submitting." : "The draft matches the product master and GST rules. No revision required.",
      proposedItems: items,
      totals: null,
      variance: 0
    };
  }

  const proposedItems = items.map((it, i) => {
    const p = proposals.find(x => x.index === i);
    return p ? { ...it, gstRate: p.gstRate } : it;
  });
  const company = getCompany();
  const computed = computeInvoice(proposedItems, {
    discount: row.discount, supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply
  });
  const variance = round2(computed.taxable - row.taxable);
  return {
    ok: true,
    revised: true,
    issues,
    message: proposals.length === 1
      ? `One GST rate correction proposed. Taxable value changes by ${variance >= 0 ? "+" : "−"}₹${Math.abs(variance).toLocaleString("en-IN")}.`
      : `${proposals.length} GST rate corrections proposed. Taxable value changes by ${variance >= 0 ? "+" : "−"}₹${Math.abs(variance).toLocaleString("en-IN")}.`,
    proposedItems: computed.items,
    totals: {
      subtotal: computed.subtotal, discount: computed.discount, taxable: computed.taxable,
      cgst: computed.cgst, sgst: computed.sgst, igst: computed.igst, cess: computed.cess,
      taxTotal: round2(computed.cgst + computed.sgst + computed.igst + computed.cess),
      roundOff: computed.roundOff, total: computed.total
    },
    current: { taxable: row.taxable, total: row.total },
    variance
  };
}

function apply(id, input, user) {
  if (user.role !== "l2") throw new HttpError(403, "Only bill preparation (Login 2) can accept an AI-assisted draft");
  const row = getBill(id);
  if (row.status !== "preparing") throw new HttpError(400, "Only a bill in preparation can be revised");
  if (row.active_regeneration_id) throw new HttpError(400, "Discard the regenerated draft before applying other corrections");
  const reason = String(input.reason || "").trim();
  const reviewer = String(input.reviewer || "").trim();
  if (reason.length < 5) throw new HttpError(400, "A reason of at least 5 characters is required to accept a revised draft");
  if (reviewer.length < 3) throw new HttpError(400, "A reviewer name is required (operator or supervisor)");
  const analysis = analyze(id);
  if (!analysis.revised) throw new HttpError(400, "No AI revision is available for this bill");
  const company = getCompany();
  const gst = getGst();
  const computed = computeInvoice(analysis.proposedItems, {
    discount: row.discount, supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply
  });
  run(`UPDATE bills SET items=?, taxable=?, cgst=?, sgst=?, igst=?, cess=?, round_off=?, total=?,
       ai_revised=1, ai_reason=?, ai_reviewer=?, ai_analysis=?, payment_plan=?, updated_at=? WHERE id=?`,
    JSON.stringify(computed.items), computed.taxable, computed.cgst, computed.sgst,
    computed.igst, computed.cess, computed.roundOff, computed.total,
    reason.slice(0, 300), reviewer.slice(0, 80), JSON.stringify({
      issues: analysis.issues, variance: analysis.variance,
      appliedBy: user.username, appliedAt: new Date().toISOString()
    }), row.payment_plan ? JSON.stringify(repricePaymentPlan(row.payment_plan, computed.total, row.customer_id)) : null, new Date().toISOString(), id);
  appendAudit(id, user.username, user.role,
    `AI-assist draft accepted — taxable ${computed.taxable.toLocaleString("en-IN")}; variance ${analysis.variance >= 0 ? "+" : "−"}${Math.abs(analysis.variance).toLocaleString("en-IN")} — ${reason.slice(0, 90)}`, null);
    require("./bill-history").checkpoint(row, getBill(id), user, "AI correction applied");
    return serialize(getBill(id), { company, gst });
}

module.exports = { analyze, apply };
