import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { computeInvoice } = require("../src/gst/tax.js");
const { normalizePaymentPlan, repricePaymentPlan } = require("../src/payment-plan.js");
const source = await readFile(new URL("../public/js/billing-calculations.js", import.meta.url), "utf8");
const { calculateBill } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("billing preview matches authoritative line rounding with mixed rates and discount residue", () => {
  const items = [
    { description: "One", hsn: "19023090", unit: "PCS", qty: 3, rate: 10.13, gstRate: 12 },
    { description: "Two", hsn: "19023090", unit: "PCS", qty: 7, rate: 30.17, gstRate: 18 },
    { description: "Three", hsn: "19023090", unit: "PCS", qty: 13, rate: 7.19, gstRate: 5 }
  ];
  for (const state of ["33", "31"]) for (const discount of [0, .01, 1, 17.33, 100]) {
    const preview = calculateBill(items, discount, "33", state);
    const server = computeInvoice(items, { discount, supplierStateCode: "33", placeOfSupply: state });
    for (const key of ["total", "taxable", "cgst", "sgst", "igst", "roundOff", "discount", "subtotal"]) assert.equal(preview[key], server[key], `${key}/${state}/${discount}`);
    assert.deepEqual(preview.lines.map(l => l.amount), server.items.map(l => l.amount));
  }
});

test("payment allocation validates cash, card, UPI, saved-customer credit and exact split totals", () => {
  for (const method of ["cash", "card", "upi", "credit"]) {
    const p = normalizePaymentPlan({ method, reference: "Reference" }, 80000, 6);
    assert.equal(p.parts[0].amount, 80000); assert.equal(p.total, 80000);
  }
  assert.throws(() => normalizePaymentPlan({ method: "credit" }, 100, null), /saved customer/);
  assert.throws(() => normalizePaymentPlan({ method: "split", parts: [{ method: "cash", amount: 99 }] }, 100, 1), /add up/);
  assert.throws(() => normalizePaymentPlan({ method: "split", parts: [{ method: "card", amount: -1 }] }, 100, 1), /positive/);
  const plan = normalizePaymentPlan({ method: "split", parts: [{ method: "cash", amount: 30000 }, { method: "upi", amount: 20000, reference: "UPI-42" }, { method: "credit", amount: 30000 }] }, 80000, 1);
  assert.equal(plan.creditAmount, 30000);
  const resized = repricePaymentPlan(plan, 60000, 1);
  assert.equal(resized.parts.reduce((sum, p) => sum + p.amount, 0), 60000);
  assert.equal(resized.needsReview, true); assert.equal(plan.total, 80000);
});

test("cash received and change are validated and invalidated when the bill total changes", () => {
  const cash = normalizePaymentPlan({ method: "cash", cashReceived: 200 }, 156, 1);
  assert.equal(cash.cashReceived, 200); assert.equal(cash.cashChange, 44);
  assert.throws(() => normalizePaymentPlan({ method: "cash", cashReceived: 155 }, 156, 1), /cover/);
  assert.throws(() => normalizePaymentPlan({ method: "cash", cashReceived: 200.001 }, 156, 1), /two decimals/);
  assert.throws(() => normalizePaymentPlan({ method: "card", cashReceived: 200 }, 156, 1), /Cash received/);
  const split = normalizePaymentPlan({ method: "split", parts: [{ method: "cash", amount: 50 }, { method: "upi", amount: 106 }], cashReceived: 100 }, 156, 1);
  assert.equal(split.cashChange, 50);
  for (const plan of [cash, split]) {
    const resized = repricePaymentPlan(plan, 300, 1);
    assert.equal(resized.cashReceived, undefined); assert.equal(resized.needsReview, true);
    assert.equal(plan.cashReceived, plan === cash ? 200 : 100);
  }
});

test("saved customers can pay part now and retain the remaining balance as credit", () => {
  assert.equal(normalizePaymentPlan({ method: "credit" }, 1000, 1).creditAmount, 1000);
  for (const method of ["cash", "card", "upi"]) {
    const plan = normalizePaymentPlan({ method: "credit", parts: [{ method, amount: 300, reference: "Receipt" }, { method: "credit", amount: 700 }], ...(method === "cash" ? { cashReceived: 350 } : {}) }, 1000, 1);
    assert.equal(plan.method, "credit"); assert.equal(plan.creditAmount, 700); assert.equal(plan.parts[0].amount, 300);
    if (method === "cash") assert.equal(plan.cashChange, 50);
    const resized = repricePaymentPlan(plan, 800, 1);
    assert.equal(resized.parts.reduce((sum, p) => sum + p.amount, 0), 800); assert.equal(resized.needsReview, true);
  }
  const split = normalizePaymentPlan({ method: "credit", parts: [{ method: "cash", amount: 100 }, { method: "card", amount: 100 }, { method: "upi", amount: 100 }, { method: "credit", amount: 700 }] }, 1000, 1);
  assert.equal(split.creditAmount, 700);
  assert.equal(normalizePaymentPlan({ method: "credit", parts: [{ method: "card", amount: 1000 }] }, 1000, 1).creditAmount, 0);
  assert.throws(() => normalizePaymentPlan({ method: "credit", parts: [{ method: "card", amount: 1000 }] }, 1000, null), /saved customer/);
  assert.throws(() => normalizePaymentPlan({ method: "credit", parts: [{ method: "card", amount: 300 }, { method: "credit", amount: 600 }] }, 1000, 1), /add up/);
});
