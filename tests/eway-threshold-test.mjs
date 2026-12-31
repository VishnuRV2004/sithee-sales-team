import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { assess } = createRequire(import.meta.url)("../src/gst/tax.js");
const { STATES, STATE_NAME_TO_CODE, nicDateTime } = createRequire(import.meta.url)("../src/util.js");
const company = { stateCode: "33", turnoverOver5Cr: true };
const gst = { ewbThreshold: 50000, tnIntraEwbThreshold: 100000 };

test("state filters use canonical codes and document timestamps use IST", () => {
  for (const [code, name] of [["29", "Karnataka"], ["30", "Goa"], ["31", "Lakshadweep"], ["32", "Kerala"], ["33", "Tamil Nadu"]]) {
    assert.equal(STATES[code], name); assert.equal(STATE_NAME_TO_CODE[name.toUpperCase()], code);
  }
  assert.equal(nicDateTime(new Date("2026-12-27T16:00:00Z")), "2026-12-27 21:30:00");
});

test("Tamil Nadu ordinary intra-state threshold is separate from interstate threshold", () => {
  const localBill = { place_of_supply: "33", taxable: 71429.01, cgst: 4285.75, sgst: 4285.73, igst: 0 };
  const local = assess(localBill, company, gst);
  assert.equal(local.value, 80000.49);
  assert.equal(local.ewbThreshold, 100000);
  assert.equal(local.ewbRequired, false);
  assert.match(local.ewbReason, /Tamil Nadu intra-state/);
  assert.equal(assess({ ...localBill, taxable: 100000, cgst: 0, sgst: 0 }, company, gst).ewbRequired, false);
  assert.equal(assess({ ...localBill, taxable: 100000.01, cgst: 0, sgst: 0 }, company, gst).ewbRequired, true);
  const interstate = assess({ ...localBill, place_of_supply: "31" }, company, gst);
  assert.equal(interstate.ewbThreshold, 50000);
  assert.equal(interstate.ewbRequired, true);
  assert.equal(assess({ place_of_supply: "31", taxable: 50000 }, company, gst).ewbRequired, false);
  assert.equal(assess({ place_of_supply: "31", taxable: 50000.01 }, company, gst).ewbRequired, true);
  assert.equal(assess(localBill, company, {}).ewbRequired, false);
  assert.equal(assess(localBill, company, { tnIntraEwbThreshold: 75000 }).ewbRequired, true);
});

test("the e-way bill value threshold does not determine IRN eligibility", () => {
  const retail = assess({ place_of_supply: "33", taxable: 137850, cgst: 8271.02, sgst: 8270.99 }, company, gst);
  assert.equal(retail.ewbRequired, true);
  assert.equal(retail.reviewFlag, true);
  assert.equal(retail.einvRequired, false);
  assert.match(retail.einvReason, /regular tax invoice/);

  const business = { customer_gstin: "33AACCA2211F1ZK", place_of_supply: "33", taxable: 25000 };
  const covered = assess(business, company, gst);
  assert.equal(covered.einvRequired, true);
  assert.equal(covered.ewbRequired, false);
  assert.equal(assess(business, { ...company, turnoverOver5Cr: false }, gst).einvRequired, false);
});
