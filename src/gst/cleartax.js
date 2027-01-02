"use strict";

const { HttpError } = require("../http");
const { ddmmyyyy, round2 } = require("../util");
const { sellerDtls, buyerDtls } = require("./payload");
const { requestJson, logApi, portalTimestamp } = require("./provider-http");

function host(gst) {
  return gst.clearTaxEnvironment === "production" ? "https://api.clear.in" : "https://api-sandbox.clear.in";
}

function errorDetails(response) {
  const details = response?.ErrorDetails ?? response?.errorDetails ?? response?.errors;
  const first = Array.isArray(details) ? details[0] : details?.errors?.[0] ?? details;
  return { code: String(first?.error_code ?? ""), message: first?.error_message ?? response?.message };
}

async function send({ gst, company, kind, path, method = "POST", payload, read, accepted }) {
  if (!gst.clearTaxToken) throw new HttpError(409, "Save a ClearTax workspace token in GST integration");
  if (gst.clearTaxEnvironment === "production" && process.env.NODE_ENV !== "production") {
    throw new HttpError(409, "ClearTax production requires the production Sithee server");
  }
  const sandbox = gst.clearTaxEnvironment === "sandbox";
  const mode = sandbox ? "cleartax-sandbox" : "cleartax";
  const url = host(gst) + path;
  let result;
  try {
    result = await requestJson(url, {
      method,
      headers: {
        "content-type": "application/json", "x-cleartax-auth-token": gst.clearTaxToken,
        "x-cleartax-product": "EInvoice", gstin: company.gstin
      },
      body: JSON.stringify(payload)
    });
  } catch {
    const error = "ClearTax did not confirm the result. Check the ClearTax workspace before retrying.";
    logApi(kind, mode, url, payload, { error }, "failed");
    return { ok: false, uncertain: true, error, payload };
  }
  const data = read ? read(result.body) : result.body;
  const ok = result.status === 200 && accepted(data);
  const response = { result: result.body, clearTaxEnvironment: gst.clearTaxEnvironment, simulated: sandbox };
  logApi(kind, mode, url, payload, response, ok ? "success" : "failed");
  if (ok) return { ok: true, data, response, payload };
  const { code, message } = errorDetails(data ?? result.body);
  const reason = typeof message === "string"
    ? message.replaceAll(gst.clearTaxToken, "[redacted]").slice(0, 400)
    : "";
  const rejected = result.status >= 400 || data?.Success === "N" || Boolean(code);
  const uncertain = !rejected || ["2150", "4002"].includes(code) ||
    /duplicate|already|in progress|timed out|try again later/i.test(reason);
  return {
    ok: false, uncertain, response, payload,
    error: reason || (rejected ? `ClearTax rejected the request (HTTP ${result.status})` : "ClearTax returned an incomplete response")
  };
}

const party = ({ Stcd, Pos, Ph, Em, ...details }, invoice = false) => ({
  ...details, Stcd: String(Stcd).padStart(2, "0"),
  ...(invoice && Pos && { Pos: String(Pos).padStart(2, "0") }),
  ...(invoice && Ph && { Ph }), ...(invoice && Em && { Em })
});

function requireAddress(label, party) {
  if (!party.Addr1 || !party.Loc || !/^[1-9]\d{5}$/.test(String(party.Pin))) {
    throw new HttpError(400, `Save the ${label} address, city and six-digit PIN before generating a ClearTax document`);
  }
}

async function generateIrn({ bill, company, gst, payload }) {
  const seller = party(payload.SellerDtls, true);
  const buyer = party(payload.BuyerDtls, true);
  requireAddress("seller", seller);
  requireAddress("buyer", buyer);
  const items = Array.isArray(bill.items) ? bill.items : JSON.parse(bill.items);
  const request = {
    Version: "1.1",
    TranDtls: { TaxSch: "GST", SupTyp: payload.TranDtls.SupTyp, RegRev: "N", IgstOnIntra: "N" },
    DocDtls: { ...payload.DocDtls, Dt: ddmmyyyy(bill.invoice_date) },
    SellerDtls: seller,
    BuyerDtls: buyer,
    ItemList: payload.ItemList.map((item, index) => {
      const line = items[index];
      return {
        SlNo: item.SlNo, PrdDesc: item.PrdDesc, IsServc: "N", HsnCd: line.hsn,
        Qty: item.Qty, Unit: item.Unit, UnitPrice: Number(item.UnitPrice.toFixed(3)), TotAmt: item.TotAmt,
        Discount: round2(item.TotAmt - item.AssAmt), AssAmt: item.AssAmt,
        GstRt: Number(line.gstRate), CgstAmt: item.CgstAmt, SgstAmt: item.SgstAmt, IgstAmt: item.IgstAmt,
        TotItemVal: round2(item.AssAmt + item.CgstAmt + item.SgstAmt + item.IgstAmt)
      };
    }),
    ValDtls: {
      AssVal: payload.ValDtls.AssVal, CgstVal: payload.ValDtls.CgstVal, SgstVal: payload.ValDtls.SgstVal,
      IgstVal: payload.ValDtls.IgstVal, CesVal: payload.ValDtls.CessVal,
      RndOffAmt: payload.ValDtls.RndOff, TotInvVal: payload.ValDtls.TotInvVal
    },
    ...(bill.precedingInvoice && { RefDtls: { PrecDocDtls: [bill.precedingInvoice] } })
  };
  const result = await send({
    gst, company, kind: "IRP", path: "/einv/v1/govt/api/Invoice/", payload: request,
    accepted: data => data?.Success === "Y"
  });
  if (!result.ok) return result;
  const { Irn, AckNo, AckDt, SignedInvoice, SignedQRCode, Status } = result.data;
  return {
    ...result, irn: Irn, ackNo: AckNo, ackDt: AckDt,
    signedInvoice: SignedInvoice, signedQr: SignedQRCode, status: Status
  };
}

function transport(payload) {
  if (Number(payload.transDistance) > 4000) throw new HttpError(400, "ClearTax accepts a transport distance of up to 4,000 km");
  if (payload.transMode !== "1" && (!payload.transporterDocNo || !payload.transporterDocDt)) {
    throw new HttpError(400, "Enter the transport document number and date for rail, air or ship");
  }
  return {
    Distance: Number(payload.transDistance),
    TransMode: payload.transMode,
    TransName: payload.transporterName,
    ...(payload.transporterId && { TransId: payload.transporterId }),
    ...(payload.transporterDocNo && { TransDocNo: payload.transporterDocNo }),
    ...(payload.transporterDocDt && { TransDocDt: payload.transporterDocDt }),
    ...(payload.transMode === "1" && { VehNo: payload.vehicleNo, VehType: "R" })
  };
}

async function generateEwb({ bill, company, gst, payload }) {
  const shipment = transport(payload);
  const linked = bill.irn_status === "ACT" && Boolean(bill.irn);
  let result;
  if (linked) {
    result = await send({
      gst, company, kind: "EWB", path: "/einv/v1/govt/api/einvewb/ewaybill",
      payload: { Irn: bill.irn, ...shipment }, accepted: data => data?.Success === "Y"
    });
  } else {
    const buyer = party(buyerDtls(bill));
    const seller = party(sellerDtls(company));
    requireAddress("seller", seller);
    requireAddress("buyer", buyer);
    const items = Array.isArray(bill.items) ? bill.items : JSON.parse(bill.items);
    const request = {
      DocumentType: payload.docType, DocumentNumber: payload.docNo, DocumentDate: payload.docDt,
      SupplyType: "OUTWARD", SubSupplyType: "SUPPLY", TransactionType: "Regular",
      SellerDtls: seller, BuyerDtls: buyer,
      ItemList: payload.itemList.map((item, index) => ({
        ProdName: item.productName, ProdDesc: item.productDesc, HsnCd: items[index].hsn,
        Qty: item.qty, Unit: item.qtyUnit, AssAmt: item.taxableAmt,
        CgstRt: item.cgstRate, CgstAmt: item.cgstAmt, SgstRt: item.sgstRate, SgstAmt: item.sgstAmt,
        IgstRt: item.igstRate, IgstAmt: item.igstAmt
      })),
      TotalAssessableAmount: payload.totalValue, TotalCgstAmount: payload.cgstValue,
      TotalSgstAmount: payload.sgstValue, TotalIgstAmount: payload.igstValue,
      TotalCessAmount: payload.cessValue, TotalInvoiceAmount: payload.totInvValue, ...shipment,
      TransMode: { "1": "ROAD", "2": "RAIL", "3": "AIR", "4": "SHIP" }[shipment.TransMode],
      ...(shipment.VehType && { VehType: "REGULAR" })
    };
    result = await send({
      gst, company, kind: "EWB", path: "/einv/v3/ewaybill/generate", method: "PUT",
      payload: request, read: body => body?.govt_response, accepted: data => data?.Success === "Y"
    });
  }
  if (!result.ok) return result;
  const { EwbNo, EwbDt, EwbValidTill } = result.data;
  return { ...result, payload, ewbNo: EwbNo, ewbDt: EwbDt, validTill: EwbValidTill };
}

function cancelIrn({ bill, company, gst, reason }) {
  return send({
    gst, company, kind: "IRP", path: "/einv/v1/govt/api/Cancel",
    payload: { irn: bill.irn, CnlRsn: "4", CnlRem: String(reason).trim().slice(0, 100) },
    accepted: data => data?.Success === "Y" && data.Irn === bill.irn && portalTimestamp(data.CancelDate) !== null
  });
}

function cancelEwb({ bill, company, gst, reason }) {
  return send({
    gst, company, kind: "EWB", path: "/einv/v2/eInvoice/ewaybill/cancel",
    payload: { ewbNo: Number(bill.ewb_no), cancelRsnCode: "OTHERS", cancelRmrk: String(reason).trim().slice(0, 100) },
    accepted: data => data?.ewbStatus === "CANCELLED" && String(data.ewbNumber) === String(bill.ewb_no)
  });
}

module.exports = { host, generateIrn, generateEwb, cancelIrn, cancelEwb };
