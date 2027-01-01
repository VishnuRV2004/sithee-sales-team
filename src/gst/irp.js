"use strict";
/* e-Invoice (IRP) integration: sandbox simulator, GSP bridge, or NIC direct. */

const crypto = require("node:crypto");
const qrcode = require("../../public/vendor/qrcode.js");
const { buildIrnPayload, validateIrnPayload } = require("./payload");
const { nicDateTime } = require("../util");
const { run } = require("../db");

function logApi(provider, mode, endpoint, request, response, status) {
  try {
    run(`INSERT INTO api_log(provider,mode,endpoint,request,response,status,created_at)
         VALUES(?,?,?,?,?,?,?)`,
      provider, mode, endpoint,
      typeof request === "string" ? request.slice(0, 12000) : JSON.stringify(request).slice(0, 12000),
      typeof response === "string" ? response.slice(0, 12000) : JSON.stringify(response).slice(0, 12000),
      status, new Date().toISOString());
  } catch (e) { /* logging must never break a document call */ }
}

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

/** Build a NIC-style RS256 JWT from the configured private key (NIC direct mode). */
function makeNicJwt(gstConfig) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "RS256", typ: "JWT" });
  const payload = b64({
    iss: gstConfig.gstinUsername || gstConfig.clientId,
    sub: gstConfig.gstinUsername || gstConfig.clientId,
    exp: now + 3600,
    iat: now
  });
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(gstConfig.privateKeyPem).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function requestJson(url, options) {
  return fetch(url, options).then(async res => {
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch (_) { body = text; }
    return { status: res.status, body };
  });
}

/**
 * Generate an IRN.
 * Returns { ok, irn, ackNo, ackDt, signedInvoice, signedQr, status, error, payload, response, mode }
 */
async function generateIrn({ bill, company, gst, docType = "INV" }) {
  const payload = buildIrnPayload(bill, company, docType);
  const validation = validateIrnPayload(payload);
  if (!validation.ok) {
    return { ok: false, error: "Invoice payload failed validation: " + validation.errors.join("; "), payload };
  }

  const mode = gst.mode || "sandbox";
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

  // NIC direct
  if (!gst.privateKeyPem) return { ok: false, error: "NIC private key is not configured", payload };
  const url = (gst.irpBaseUrl || "").replace(/\/$/, "") + (gst.irnPath || "/v1.03/Invoice");
  let res;
  try {
    res = await requestJson(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + makeNicJwt(gst),
        "client_id": gst.clientId || "",
        "client_secret": gst.clientSecret || "",
        "gstin": company.gstin,
        "user_name": gst.gstinUsername || ""
      },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    logApi("IRP", "nic", url, payload, { error: e.message }, "failed");
    return { ok: false, error: "Could not reach the IRP: " + e.message, payload };
  }
  logApi("IRP", "nic", url, payload, res.body, res.status === 200 ? "success" : "failed");
  const b = res.body || {};
  if (res.status !== 200 || b.Status === 0 || b.Status === "0") {
    return { ok: false, error: b.ErrorMessage || b.InfoDtls || "IRP rejected the invoice", payload, response: res.body };
  }
  return {
    ok: true, irn: b.Irn, ackNo: b.AckNo, ackDt: b.AckDt,
    signedInvoice: b.SignedInvoice || "", signedQr: b.SignedQRCode || "",
    status: b.IrnStatus || b.Status || "ACT", payload, response: res.body, mode,
    qrSvg: b.SignedQRCode ? makeQrSvg(b.SignedQRCode) : ""
  };
}

async function cancelIrn({ bill, company, gst, reason }) {
  const mode = gst.mode || "sandbox";
  const payload = { Irn: bill.irn, CnlRsn: "2", CnlRem: String(reason).slice(0, 100) };
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 350));
    const response = { Status: 1, Irn: bill.irn, CnlDt: nicDateTime(), IrnStatus: "CNL" };
    logApi("IRP", "sandbox", gst.cancelIrnPath || "/v1.03/CancelIRN", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, simulated: true };
  }
  const base = gst.irpBaseUrl?.replace(/\/$/, "");
  const url = mode === "gsp" ? gst.gspGatewayUrl : base + (gst.cancelIrnPath || "/v1.03/CancelIRN");
  if (!url) return { ok: false, error: "GSP gateway URL is not configured" };
  const headers = mode === "gsp"
    ? { "content-type": "application/json", authorization: "Bearer " + (gst.gspToken || "") }
    : { "content-type": "application/json", authorization: "Bearer " + makeNicJwt(gst), client_id: gst.clientId || "", client_secret: gst.clientSecret || "", gstin: company.gstin };
  let res;
  try { res = await requestJson(url, { method: "POST", headers, body: JSON.stringify(mode === "gsp" ? { action: "CANCELIRN", payload } : payload) }); }
  catch (e) { return { ok: false, error: "Could not reach the IRP: " + e.message }; }
  logApi("IRP", mode, url, payload, res.body, res.status === 200 ? "success" : "failed");
  if (res.status !== 200 || res.body?.Status === 0) return { ok: false, error: res.body?.ErrorMessage || "IRP cancellation failed" };
  return { ok: true, irn: bill.irn, status: "CNL", response: res.body };
}

module.exports = { generateIrn, cancelIrn, makeQrSvg, logApi };
