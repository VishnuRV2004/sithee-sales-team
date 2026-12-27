"use strict";
const { HttpError } = require("./http");
const METHODS = ["cash", "card", "upi", "credit"];
const cents = value => Math.round(Number(value) * 100);

// Records the chosen allocation only. This never initiates a payment or stores card credentials.
function normalizePaymentPlan(input, total, customerId) {
  if (!input) return null;
  const method = String(input.method || "").toLowerCase();
  if (![...METHODS, "split"].includes(method)) throw new HttpError(400, "Choose Cash, Card, UPI, Split or Credit");
  if (method === "credit" && !Number(customerId)) throw new HttpError(400, "Credit requires a saved customer");
  const parts = method === "split" || (method === "credit" && Array.isArray(input.parts)) ? input.parts : [{ method, amount: total, reference: input.reference || input.parts?.[0]?.reference || "" }];
  if (!Array.isArray(parts) || !parts.length || parts.length > 4) throw new HttpError(400, "Enter the split payment amounts");
  const seen = new Set();
  const clean = parts.map(part => {
    if (!METHODS.includes(part.method) || seen.has(part.method)) throw new HttpError(400, "Each payment method can appear once in a split");
    seen.add(part.method);
    const amount = Number(part.amount);
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - cents(amount)) > 0.00001) throw new HttpError(400, "Payment amounts must be positive with at most two decimals");
    if (part.method === "credit" && !Number(customerId)) throw new HttpError(400, "Credit requires a saved customer");
    return { method: part.method, amount, reference: String(part.reference || "").trim().slice(0, 100) };
  });
  if (clean.reduce((sum, part) => sum + cents(part.amount), 0) !== cents(total)) throw new HttpError(400, "Split payment amounts must add up to the invoice total");
  const plan = { method, parts: clean, total, creditAmount: clean.filter(p => p.method === "credit").reduce((sum, p) => sum + p.amount, 0), needsReview: false };
  if (input.cashReceived !== undefined && input.cashReceived !== null && input.cashReceived !== "") {
    const cashAmount = clean.find(p => p.method === "cash")?.amount || 0;
    const received = Number(input.cashReceived);
    if (!cashAmount || !Number.isFinite(received) || Math.abs(received * 100 - cents(received)) > .00001 || cents(received) < cents(cashAmount)) throw new HttpError(400, "Cash received must cover the cash amount, with at most two decimals");
    plan.cashReceived = received;
    plan.cashChange = (cents(received) - cents(cashAmount)) / 100;
  }
  return plan;
}

function repricePaymentPlan(stored, total, customerId) {
  if (!stored) return null;
  const input = typeof stored === "string" ? JSON.parse(stored) : stored;
  if (cents(input.total) === cents(total)) return input;
  if (!["split", "credit"].includes(input.method)) return { ...normalizePaymentPlan({ ...input, cashReceived: undefined }, total, customerId), needsReview: true };
  const parts = input.parts.map(p => ({ ...p, amount: Math.round(cents(total) * p.amount / input.total) / 100 }));
  const residue = cents(total) - parts.reduce((sum, p) => sum + cents(p.amount), 0);
  const largest = parts.reduce((a, p, i) => p.amount > parts[a].amount ? i : a, 0);
  parts[largest].amount = (cents(parts[largest].amount) + residue) / 100;
  return { ...normalizePaymentPlan({ method: input.method, parts: parts.filter(p => p.amount > 0) }, total, customerId), needsReview: true };
}
module.exports = { normalizePaymentPlan, repricePaymentPlan };
