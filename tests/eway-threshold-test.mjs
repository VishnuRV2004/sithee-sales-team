import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { assess } = createRequire(import.meta.url)("../src/gst/tax.js");
const company = { stateCode: "33", turnoverOver5Cr: true };
const gst = { ewbThreshold: 50000, tnIntraEwbThreshold: 100000 };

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
