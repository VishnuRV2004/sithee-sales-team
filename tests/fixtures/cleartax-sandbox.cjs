"use strict";

// Load only into a local preview or automated test. No requests go to ClearTax.
if (process.env.NODE_ENV === "production") throw new Error("ClearTax mock is for local testing");

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { nicDateTime } = require("../../src/util");
const actualFetch = globalThis.fetch;
const irns = new Map();
const eways = new Set();
let nextEwb = 331700000001;
const sandboxToken = "sithee-mock-cleartax-token";

function eway() {
  const EwbNo = nextEwb++;
  eways.add(String(EwbNo));
  return {
    Success: "Y", EwbNo, EwbDt: nicDateTime(),
    EwbValidTill: nicDateTime(new Date(Date.now() + 48 * 3600 * 1000))
  };
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.hostname === "api.clear.in") throw new Error("Live ClearTax calls are disabled in this fixture");
  if (url.hostname !== "api-sandbox.clear.in") return actualFetch(input, options);
  if (url.pathname === "/" && options.method === "GET") return Response.json({ workspace: "Local ClearTax mock" });
  const headers = new Headers(options.headers);
  if (headers.get("x-cleartax-auth-token") !== sandboxToken) {
    return Response.json({ Success: "N", ErrorDetails: [{ error_message: "Invalid ClearTax workspace token" }] }, { status: 401 });
  }
  assert.equal(headers.get("x-cleartax-product"), "EInvoice");
  assert.match(headers.get("gstin"), /^\d{2}[A-Z0-9]{13}$/);
  const request = JSON.parse(options.body);

  if (url.pathname === "/einv/v1/govt/api/Invoice/" && options.method === "POST") {
    assert.equal(request.Version, "1.1");
    assert.match(request.DocDtls.Dt, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.equal(request.SellerDtls.Gstin, headers.get("gstin"));
    assert.ok(request.BuyerDtls.Gstin && request.BuyerDtls.Pin && request.BuyerDtls.Pos);
    assert.ok(request.ItemList.every(item => item.IsServc === "N" && Number.isFinite(item.GstRt) &&
      Number.isFinite(item.TotItemVal) && Math.abs(item.TotAmt - item.Discount - item.AssAmt) < 0.01));
    assert.equal(Math.round(request.ItemList.reduce((sum, item) => sum + item.TotItemVal, request.ValDtls.RndOffAmt)), request.ValDtls.TotInvVal);
    if (request.DocDtls.No === "CT-NOACK-1") return Response.json({ Success: "Y", AckDt: nicDateTime() });
    if (request.DocDtls.No === "CT-DUP-1") {
      return Response.json({ Success: "N", ErrorDetails: [{ error_code: "2150", error_message: "Duplicate IRN" }] });
    }
    const Irn = createHash("sha256").update(JSON.stringify([headers.get("gstin"), request.DocDtls])).digest("hex");
    irns.set(Irn, request);
    return Response.json({
      Success: "Y", Status: "ACT", Irn, AckNo: 162710000001234, AckDt: nicDateTime(),
      SignedInvoice: "fixture-invoice." + Irn,
      SignedQRCode: "LOCAL-CLEARTAX-MOCK." + Irn
    });
  }
  if (url.pathname === "/einv/v1/govt/api/einvewb/ewaybill" && options.method === "POST") {
    assert.ok(irns.has(request.Irn));
    assert.equal(request.TransMode, "1");
    assert.equal(request.VehType, "R");
    assert.ok(request.VehNo && request.Distance > 0);
    return Response.json(eway());
  }
  if (url.pathname === "/einv/v3/ewaybill/generate" && options.method === "PUT") {
    assert.equal(request.DocumentType, "INV");
    assert.equal(request.TransactionType, "Regular");
    assert.equal(request.SellerDtls.Gstin, headers.get("gstin"));
    assert.equal(request.TransMode, "ROAD");
    assert.equal(request.VehType, "REGULAR");
    assert.ok(request.BuyerDtls.Gstin && request.BuyerDtls.Pin && request.ItemList[0].AssAmt);
    return Response.json({ ewb_status: "GENERATED", govt_response: { ...eway(), Status: "GENERATED" }, transaction_id: "local-clear-ewb" });
  }
  if (url.pathname === "/einv/v2/eInvoice/ewaybill/cancel" && options.method === "POST") {
    assert.ok(eways.delete(String(request.ewbNo)));
    assert.equal(request.cancelRsnCode, "OTHERS");
    return Response.json({ ewbNumber: request.ewbNo, ewbStatus: "CANCELLED", errorDetails: null });
  }
  if (url.pathname === "/einv/v1/govt/api/Cancel" && options.method === "POST") {
    assert.ok(irns.delete(request.irn));
    assert.equal(request.CnlRsn, "4");
    return Response.json({ Success: "Y", Irn: request.irn, CancelDate: nicDateTime() });
  }
  throw new Error("Unexpected ClearTax fixture request");
};
