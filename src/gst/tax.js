"use strict";
/* GST tax computation and document applicability rules. */

const { round2 } = require("../util");

/**
 * Compute an invoice from line items.
 * items: [{ description, hsn, qty, rate, gstRate, unit, inclusiveRate? }]
 * opts:  { discount, supplierStateCode, placeOfSupply }
 */
function computeInvoice(items, opts = {}) {
  const lines = (items || []).map((it, idx) => {
    const qty = Math.max(0, Number(it.qty) || 0);
    const gstRate = Number(it.gstRate) || 0;
    const inclusiveRate = it.inclusiveRate == null ? null : Number(it.inclusiveRate);
    const factor = 1 + gstRate / 100;
    const rate = inclusiveRate === null ? Math.max(0, Number(it.rate) || 0) : inclusiveRate / factor;
    const inclusiveAmount = inclusiveRate === null ? null : round2(qty * inclusiveRate);
    return {
      slNo: idx + 1,
      ...(it.productId ? { productId: Number(it.productId) } : {}),
      description: String(it.description || "").trim(),
      hsn: String(it.hsn || "").trim(),
      unit: String(it.unit || "PCS").toUpperCase(),
      qty,
      rate,
      gstRate,
      gross: round2(inclusiveAmount === null ? qty * rate : inclusiveAmount / factor),
      ...(inclusiveRate === null ? {} : { inclusiveRate })
    };
  });

  const subtotal = round2(lines.reduce((a, l) => a + l.gross, 0));
  const discount = round2(Math.max(0, Number(opts.discount) || 0));
  const discountable = Math.min(discount, subtotal);

  const supplierState = String(opts.supplierStateCode || "33");
  const placeOfSupply = String(opts.placeOfSupply || supplierState);
  const intra = supplierState === placeOfSupply;

  const allocatedDiscount = lines.map(l =>
    subtotal > 0 ? round2(discountable * l.gross / subtotal) : 0);
  // Put the rounding residue on the largest line so totals tie exactly.
  const diff = round2(discountable - allocatedDiscount.reduce((a, b) => a + b, 0));
  if (diff && lines.length) {
    let maxIdx = 0;
    lines.forEach((l, i) => { if (l.gross > lines[maxIdx].gross) maxIdx = i; });
    allocatedDiscount[maxIdx] = round2(allocatedDiscount[maxIdx] + diff);
  }

  let taxable = 0, cgst = 0, sgst = 0, igst = 0, cess = 0;
  const computed = lines.map((l, i) => {
    const taxableLine = round2(l.gross - allocatedDiscount[i]);
    // Keep the quoted GST-inclusive line amount exact before discounts.
    const tax = l.inclusiveRate == null || allocatedDiscount[i]
      ? round2(taxableLine * l.gstRate / 100)
      : round2(round2(l.qty * l.inclusiveRate) - taxableLine);
    const half = round2(tax / 2);
    let cgstAmt = 0, sgstAmt = 0, igstAmt = 0;
    if (intra) { cgstAmt = half; sgstAmt = round2(tax - half); }
    else igstAmt = tax;
    taxable = round2(taxable + taxableLine);
    cgst = round2(cgst + cgstAmt);
    sgst = round2(sgst + sgstAmt);
    igst = round2(igst + igstAmt);
    return {
      ...l,
      discount: allocatedDiscount[i],
      taxable: taxableLine,
      cgstRate: intra ? round2(l.gstRate / 2) : 0,
      sgstRate: intra ? round2(l.gstRate / 2) : 0,
      igstRate: intra ? 0 : l.gstRate,
      cgstAmount: cgstAmt,
      sgstAmount: sgstAmt,
      igstAmount: igstAmt,
      cessRate: 0,
      cessAmount: 0,
      amount: round2(taxableLine + cgstAmt + sgstAmt + igstAmt)
    };
  });

  const rawTotal = round2(taxable + cgst + sgst + igst + cess);
  const roundedTotal = Math.round(rawTotal);
  const roundOff = round2(roundedTotal - rawTotal);

  return {
    items: computed,
    subtotal,
    discount: discountable,
    taxable: round2(taxable),
    cgst: round2(cgst),
    sgst: round2(sgst),
    igst: round2(igst),
    cess: round2(cess),
    taxTotal: round2(cgst + sgst + igst + cess),
    roundOff,
    total: roundedTotal,
    supplierState,
    placeOfSupply,
    intraState: intra
  };
}

/** Value used by e-way bill / review thresholds: taxable + GST. */
function assessableValue(bill) {
  return round2(Number(bill.taxable || 0) + Number(bill.cgst || 0) + Number(bill.sgst || 0) + Number(bill.igst || 0));
}

/**
 * GST document assessment for a bill.
 * Rules applied:
 *  - IRN: required for a registered buyer when the supplier's turnover exceeds ₹5 crore.
 *  - E-way bill: ordinary TN intra-state supplies use ₹1 lakh; general/interstate supplies use ₹50,000.
 *  - The ₹1,00,000 marker is a review flag only; it never changes which documents apply.
 */
function assess(bill, company, gstConfig) {
  const tamilNaduIntraState = String(company?.stateCode) === "33" && String(bill.place_of_supply || bill.customer_state) === "33";
  const ewbThreshold = tamilNaduIntraState
    ? Number(gstConfig?.tnIntraEwbThreshold) || 100000
    : Number(gstConfig?.ewbThreshold) || 50000;
  const ewbBasis = tamilNaduIntraState ? "Tamil Nadu intra-state" : "general / interstate";
  const reviewThreshold = Number(gstConfig?.reviewThreshold) || 100000;
  const registered = !!bill.customer_gstin;
  const overTurnover = company?.turnoverOver5Cr !== false;
  const value = assessableValue(bill);

  const einvRequired = registered && overTurnover;
  const einvReason = !registered
    ? "Unregistered buyer (B2C). Issue a regular tax invoice. This sale is ineligible for an IRN."
    : overTurnover
      ? "GST-registered buyer and supplier marked as eligible for e-invoicing."
      : "The supplier is marked below the e-invoicing turnover threshold.";

  const ewbRequired = value > ewbThreshold;
  const ewbReason = ewbRequired
    ? `Required — consignment value ${fmt2(value)} exceeds the ${ewbBasis} threshold of ₹${ewbThreshold.toLocaleString("en-IN")}`
    : `Not required — consignment value ${fmt2(value)} is within the ${ewbBasis} threshold of ₹${ewbThreshold.toLocaleString("en-IN")}`;

  return {
    registered,
    value,
    einvRequired,
    einvReason,
    ewbRequired,
    ewbReason,
    reviewFlag: !registered && value >= reviewThreshold,
    reviewThreshold,
    ewbThreshold,
    ewbBasis
  };
}

function fmt2(n) {
  return "₹" + round2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** E-way bill validity: 1 day up to 200 km, then one day per 200 km (max 30 days). */
function ewbValidityDays(distanceKm, from = new Date()) {
  const km = Math.max(1, Number(distanceKm) || 1);
  const days = Math.min(30, Math.max(1, Math.ceil(km / 200)));
  return days;
}

module.exports = { computeInvoice, assessableValue, assess, ewbValidityDays };
