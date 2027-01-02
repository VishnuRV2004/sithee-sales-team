"use strict";
/* e-Invoice (IRP) integration: sandbox simulator, GSP bridge, or NIC direct. */

const crypto = require("node:crypto");
const qrcode = require("../../public/vendor/qrcode.js");
const { buildIrnPayload, validateIrnPayload } = require("./payload");
const { nicDateTime } = require("../util");
const { assertProductionGst } = require("../settings");
const { requestJson, logApi } = require("./provider-http");
const clearTax = require("./cleartax");
const nic = require("./nic");

function simulateJwt(claims) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64(claims);
  const sig = crypto.createHmac("sha256", "sithee-sandbox-signing-key").update(head + "." + body).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function makeQrSvg(token, cellSize = 3) {
  const qr = qrcode(0, "M");
  qr.addData(token, "Byte");
  qr.make();
  return qr.createSvgTag({ cellSize, margin: cellSize * 2, scalable: true, alt: "e-Invoice signed QR", title: "GST e-Invoice" });
}

/**
 * Generate an IRN.
 * Returns { ok, irn, ackNo, ackDt, signedInvoice, signedQr, status, error, payload, response, mode }
 */
async function generateIrn({ bill, company, gst, docType = "INV" }) {
  assertProductionGst(gst);
  const payload = buildIrnPayload(bill, company, docType);
  const validation = validateIrnPayload(payload);
  if (!validation.ok) {
    return { ok: false, error: "Invoice payload failed validation: " + validation.errors.join("; "), payload };
  }

  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") return clearTax.generateIrn({ bill, company, gst, payload });
  if (mode === "nic") {
    const result = await nic.generateIrn({ bill, company, gst, payload });
    return result.ok ? { ...result, qrSvg: makeQrSvg(result.signedQr) } : result;
  }
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 500 + Math.random() * 350));
    const irn = crypto.createHash("sha256")
      .update(`${company.gstin}|${bill.invoice_no}|${bill.invoice_date}|${Date.now()}`)
      .digest("hex");
    const ackNo = String(Math.floor(1000000000000 + Math.random() * 8999999999999));
    const ackDt = nicDateTime();
    const claims = {
      Irn: irn, AckNo: ackNo, AckDt: ackDt,
      Gstin: company.gstin, DocNo: bill.invoice_no, DocDt: bill.invoice_date,
      TotInvVal: Number(bill.total), IrnSt: "ACT",
      SgnTs: new Date().toISOString()
    };
    const signedQr = simulateJwt(claims);
    const signedInvoice = simulateJwt({ ...payload, Irn: irn, AckNo: ackNo, AckDt: ackDt });
    const response = { Status: 1, Irn: irn, AckNo: ackNo, AckDt: ackDt, SignedInvoice: signedInvoice, SignedQRCode: signedQr, IrnStatus: "ACT", InfoDtls: [] };
    logApi("IRP", "sandbox", gst.irnPath || "/v1.03/Invoice", payload, response, "success");
    return {
      ok: true, irn, ackNo, ackDt, signedInvoice, signedQr, status: "ACT",
      payload, response, mode, qrSvg: makeQrSvg(signedQr), simulated: true
    };
  }

  if (mode === "gsp") {
    if (!gst.gspGatewayUrl) return { ok: false, error: "GSP gateway URL is not configured", payload };
    const res = await requestJson(gst.gspGatewayUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + (gst.gspToken || ""),
        "x-client-id": gst.clientId || "",
        "x-gstin": company.gstin,
        "x-api-version": "1.03"
      },
      body: JSON.stringify({ action: "IRN", gstin: company.gstin, payload })
    });
    logApi("IRP", "gsp", gst.gspGatewayUrl, payload, res.body, res.status === 200 ? "success" : "failed");
    const b = res.body || {};
    const data = b.data || b.Data || b;
    if (res.status !== 200 || b.Status === 0 || b.Status === "0" || b.error) {
      return { ok: false, error: data?.ErrorMessage || b.error || "IRP rejected the invoice", payload, response: res.body };
    }
    return {
      ok: true,
      irn: data.Irn || data.irn, ackNo: data.AckNo || data.ackNo,
      ackDt: data.AckDt || data.ackDt,
      signedInvoice: data.SignedInvoice || data.signedInvoice || "",
      signedQr: data.SignedQRCode || data.signedQRCode || "",
      status: data.IrnStatus || data.Status || "ACT", payload, response: res.body, mode,
      qrSvg: data.SignedQRCode ? makeQrSvg(data.SignedQRCode) : ""
    };
  }

  return { ok: false, error: "Unknown GST mode", payload };
}

async function cancelIrn({ bill, company, gst, reason }) {
  assertProductionGst(gst);
  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") return clearTax.cancelIrn({ bill, company, gst, reason });
  if (mode === "nic") return nic.cancelIrn({ bill, company, gst, reason });
  const payload = { Irn: bill.irn, CnlRsn: "2", CnlRem: String(reason).slice(0, 100) };
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 350));
    const response = { Status: 1, Irn: bill.irn, CnlDt: nicDateTime(), IrnStatus: "CNL" };
    logApi("IRP", "sandbox", gst.cancelIrnPath || "/v1.03/CancelIRN", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, simulated: true };
  }
  const url = gst.gspGatewayUrl;
  if (!url) return { ok: false, error: "GSP gateway URL is not configured" };
  const headers = { "content-type": "application/json", authorization: "Bearer " + (gst.gspToken || "") };
  let res;
  try { res = await requestJson(url, { method: "POST", headers, body: JSON.stringify({ action: "CANCELIRN", payload }) }); }
  catch (e) { return { ok: false, error: "Could not reach the IRP: " + e.message }; }
  logApi("IRP", mode, url, payload, res.body, res.status === 200 ? "success" : "failed");
  if (res.status !== 200 || res.body?.Status === 0) return { ok: false, error: res.body?.ErrorMessage || "IRP cancellation failed" };
  return { ok: true, irn: bill.irn, status: "CNL", response: res.body };
}

module.exports = { generateIrn, cancelIrn, makeQrSvg, logApi };
