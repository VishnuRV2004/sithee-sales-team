"use strict";
/* e-Way bill integration: sandbox simulator, GSP bridge, or NIC direct. */

const { buildEwbPayload, validateEwbPayload } = require("./payload");
const { ewbValidityDays } = require("./tax");
const { nicDateTime } = require("../util");
const { assertProductionGst } = require("../settings");
const { requestJson, logApi } = require("./provider-http");
const clearTax = require("./cleartax");
const nic = require("./nic");
const { HttpError } = require("../http");

function newEwbNo(stateCode) {
  const state = String(stateCode || "33").padStart(2, "0");
  return state + String(Math.floor(10000000000 + Math.random() * 89999999999)).slice(0, 10);
}

/** Generate an e-way bill. */
async function generateEwb({ bill, company, gst, transporter, now = new Date() }) {
  assertProductionGst(gst);
  const payload = buildEwbPayload(bill, company, transporter);
  const validation = validateEwbPayload(payload);
  if (!validation.ok) return { ok: false, error: "E-way bill payload failed validation: " + validation.errors.join("; "), payload };

  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") return clearTax.generateEwb({ bill, company, gst, payload });
  if (mode === "nic") return nic.generateEwb({ bill, company, gst, payload });
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 450 + Math.random() * 300));
    const days = ewbValidityDays(transporter.distance, now);
    const validTill = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const response = {
      statusCd: "0", statusDesc: "E-way bill generated successfully",
      ewbNo: newEwbNo(company.stateCode), ewbDt: nicDateTime(now),
      validUpto: nicDateTime(validTill), alert: "Generated via sandbox simulator"
    };
    logApi("EWB", "sandbox", gst.generateEwbPath || "/ewayapi/v1.03/genEwayBill", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, validTill: validTill.toISOString(), simulated: true };
  }

  if (mode === "gsp") {
    if (!gst.gspGatewayUrl) return { ok: false, error: "GSP gateway URL is not configured", payload };
    const res = await requestJson(gst.gspGatewayUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + (gst.gspToken || ""),
        "x-client-id": gst.clientId || "",
        "x-gstin": company.gstin
      },
      body: JSON.stringify({ action: "GENEWAYBILL", gstin: company.gstin, payload })
    });
    logApi("EWB", "gsp", gst.gspGatewayUrl, payload, res.body, res.status === 200 ? "success" : "failed");
    const b = res.body || {};
    const data = b.data || b;
    if (res.status !== 200 || b.status === 0 || b.status === "0" || b.error) {
      return { ok: false, error: data?.error?.message || b.error || "E-way bill generation failed", payload, response: res.body };
    }
    return {
      ok: true, ewbNo: data.ewbNo || data.ewayBillNo || data.num,
      ewbDt: data.ewbDt || data.ewayBillDate,
      validTill: data.validUpto || data.validTill || data.validUptoDate,
      response: res.body, payload, mode
    };
  }

  return { ok: false, error: "Unknown GST mode", payload };
}

async function cancelEwb({ bill, company, gst, reason }) {
  assertProductionGst(gst);
  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") return clearTax.cancelEwb({ bill, company, gst, reason });
  if (mode === "nic") return nic.cancelEwb({ bill, company, gst, reason });
  const payload = { ewbNo: bill.ewb_no, cancelReason: "Others", remark: String(reason).slice(0, 100) };
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 300));
    const response = { statusCd: "0", statusDesc: "E-way bill cancelled", ewbNo: bill.ewb_no, cancelledDt: nicDateTime() };
    logApi("EWB", "sandbox", gst.cancelEwbPath || "/ewayapi/v1.03/cancelEwayBill", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, simulated: true };
  }
  const url = gst.gspGatewayUrl;
  if (!url) return { ok: false, error: "GSP gateway URL is not configured" };
  const headers = { "content-type": "application/json", authorization: "Bearer " + (gst.gspToken || "") };
  let res;
  try {
    res = await requestJson(url, {
      method: "POST", headers,
      body: JSON.stringify({ action: "CANCELEWAYBILL", payload })
    });
  } catch (e) { return { ok: false, error: "Could not reach the e-way bill portal: " + e.message }; }
  logApi("EWB", mode, url, payload, res.body, res.status === 200 ? "success" : "failed");
  if (res.status !== 200 || res.body?.status === "0") return { ok: false, error: res.body?.error?.message || "E-way bill cancellation failed" };
  return { ok: true, ewbNo: bill.ewb_no, response: res.body };
}

async function extendEwb({ bill, company, gst, hours, reason }) {
  assertProductionGst(gst);
  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") throw new HttpError(400, "Extend this e-way bill in ClearTax. ClearTax requires current transport details.");
  if (mode === "nic") throw new HttpError(400, "Extend this e-way bill in the NIC portal. NIC needs the current location and remaining distance.");
  const payload = { ewbNo: bill.ewb_no, extnRsnCode: "1", extnRemark: String(reason).slice(0, 100), remainingHours: hours };
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 300));
    const current = new Date(bill.ewb_valid_till);
    const next = new Date(current.getTime() + hours * 60 * 60 * 1000);
    const response = { statusCd: "0", statusDesc: "E-way bill extended", ewbNo: bill.ewb_no, validUpto: nicDateTime(next), alert: "Generated via sandbox simulator" };
    logApi("EWB", "sandbox", gst.extendEwbPath || "/ewayapi/v1.03/extendEwayBill", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, validTill: next.toISOString(), simulated: true };
  }
  const url = gst.gspGatewayUrl;
  if (!url) return { ok: false, error: "GSP gateway URL is not configured" };
  const headers = { "content-type": "application/json", authorization: "Bearer " + (gst.gspToken || "") };
  let res;
  try {
    res = await requestJson(url, { method: "POST", headers, body: JSON.stringify({ action: "EXTENDEWAYBILL", payload }) });
  } catch (e) { return { ok: false, error: "Could not reach the e-way bill portal: " + e.message }; }
  logApi("EWB", mode, url, payload, res.body, res.status === 200 ? "success" : "failed");
  if (res.status !== 200 || res.body?.status === "0") return { ok: false, error: res.body?.error?.message || "E-way bill extension failed" };
  return { ok: true, ewbNo: bill.ewb_no, validTill: res.body?.validUpto, response: res.body };
}

async function updateTransporter({ bill, company, gst, transporter }) {
  assertProductionGst(gst);
  const mode = gst.mode || "sandbox";
  if (mode === "cleartax") throw new HttpError(400, "Update transport details for this e-way bill in ClearTax.");
  if (mode === "nic") return nic.updateTransporter({ bill, company, gst, transporter });
  const payload = {
    ewbNo: bill.ewb_no,
    transporterId: transporter.gstin || "",
    transporterName: transporter.name || "",
    transDocNo: transporter.docNo || "",
    transDocDt: transporter.docDate || "",
    vehicleNo: String(transporter.vehicle || "").toUpperCase().replace(/\s+/g, ""),
    transMode: transporter.mode || "1"
  };
  if (mode === "sandbox") {
    await new Promise(r => setTimeout(r, 250));
    const response = { statusCd: "0", statusDesc: "Transporter details updated", ewbNo: bill.ewb_no, updatedDt: nicDateTime(), alert: "Generated via sandbox simulator" };
    logApi("EWB", "sandbox", gst.updateTransporterPath || "/ewayapi/v1.03/updateTransporter", payload, response, "success");
    return { ok: true, ...response, payload, response, mode, simulated: true };
  }
  const url = gst.gspGatewayUrl;
  if (!url) return { ok: false, error: "GSP gateway URL is not configured" };
  const headers = { "content-type": "application/json", authorization: "Bearer " + (gst.gspToken || "") };
  let res;
  try {
    res = await requestJson(url, { method: "POST", headers, body: JSON.stringify({ action: "UPDATETRANSPORTER", payload }) });
  } catch (e) { return { ok: false, error: "Could not reach the e-way bill portal: " + e.message }; }
  logApi("EWB", mode, url, payload, res.body, res.status === 200 ? "success" : "failed");
  if (res.status !== 200 || res.body?.status === "0") return { ok: false, error: res.body?.error?.message || "Transporter update failed" };
  return { ok: true, response: res.body };
}

module.exports = { generateEwb, cancelEwb, extendEwb, updateTransporter };
