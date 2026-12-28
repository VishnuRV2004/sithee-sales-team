import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ewayQrDetails, ewayQrSvg } = require("../src/eway-print");

const row = {
  ewb_no: "331234567890", ewb_dt: "2026-12-28 10:00:00", ewb_valid_till: "2026-12-29T04:30:00Z", ewb_status: "ACT",
  invoice_no: "changed", invoice_date: "2026-12-29", total: 1,
  ewb_payload: JSON.stringify({ docNo: "SN2627-0040", docDt: "28/12/2026", totInvValue: 112000, fromTrdGSTIN: "33AABCS1429P1Z8", toTrdGSTIN: "URP", vehicleNo: "TN01AB1234", transporterName: "Original transport" })
};

test("e-way details QR retains the generated invoice snapshot without an IRN", () => {
  const data = ewayQrDetails(row);
  assert.equal(data.type, "ERP e-way bill details");
  assert.equal(data.ewayBillNo, row.ewb_no); assert.equal(data.generatedAt, row.ewb_dt); assert.equal(data.validTill, row.ewb_valid_till);
  assert.equal(data.invoiceNo, "SN2627-0040"); assert.equal(data.invoiceDate, "28/12/2026"); assert.equal(data.invoiceTotal, 112000);
  assert.equal(data.buyerGstin, "URP"); assert.equal(data.supplierGstin, "33AABCS1429P1Z8");
  assert.ok(!Object.hasOwn(data, "irn"));
  const svg = ewayQrSvg(row); assert.match(svg, /<svg/); assert.match(svg, /E-way bill details/);
});

test("e-way QR reflects current vehicle, cancellation and extended validity", () => {
  const data = ewayQrDetails({ ...row, ewb_status: "CNL", ewb_valid_till: "2026-12-30T04:30:00Z", transporter: JSON.stringify({ vehicle: "TN02CD4321", name: "Updated transport" }) });
  assert.equal(data.status, "CNL"); assert.equal(data.vehicleNo, "TN02CD4321"); assert.equal(data.transporter, "Updated transport"); assert.equal(data.validTill, "2026-12-30T04:30:00Z");
});

test("e-way QR handles legacy records and rejects a bill without an e-way number", () => {
  assert.equal(ewayQrDetails({ ...row, ewb_payload: null }).invoiceNo, row.invoice_no);
  assert.throws(() => ewayQrDetails({ ...row, ewb_no: null }), error => error.status === 404);
});
