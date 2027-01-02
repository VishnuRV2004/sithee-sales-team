"use strict";

const { HttpError } = require("../http");
const { round2 } = require("../util");
const { officialIrnPayload } = require("./payload");
const { send } = require("./nic-session");
const { portalTimestamp } = require("./provider-http");

const ewayPath = "/v1.03/ewayapi";
const hasEwb = (data, number) => String(data?.ewayBillNo ?? data?.ewbNo ?? data?.EwbNo) === String(number);

async function generateIrn({ bill, company, gst, payload }) {
  const result = await send({
    gst, company, service: "irp", path: "/eicore/v1.03/Invoice",
    payload: officialIrnPayload(bill, payload, "NIC"),
    accept: data => /^[a-f0-9]{64}$/i.test(data?.Irn) && /^\d{12,}$/.test(data?.AckNo) &&
      Boolean(portalTimestamp(data?.AckDt) && data?.SignedInvoice && data?.SignedQRCode) && data?.Status !== "CNL"
  });
  if (!result.ok) return result;
  const { Irn, AckNo, AckDt, SignedInvoice, SignedQRCode } = result.data;
  return { ...result, irn: Irn, ackNo: AckNo, ackDt: AckDt, signedInvoice: SignedInvoice, signedQr: SignedQRCode, status: "ACT" };
}

function cancelIrn({ bill, company, gst, reason }) {
  return send({
    gst, company, service: "irp", path: "/eicore/v1.03/Invoice/Cancel",
    payload: { Irn: bill.irn, CnlRsn: "4", CnlRem: String(reason).trim().slice(0, 100) },
    accept: data => data?.Irn === bill.irn && Boolean(portalTimestamp(data.CancelDate ?? data.CnlDt))
  });
}

function standalonePayload(payload, bill) {
  const from = payload.fromTrdAddr;
  const to = payload.toTrdAddr;
  if ([from, to].some(party => !party.Addr1 || !party.Loc || !/^[1-9]\d{5}$/.test(String(party.Pin)))) {
    throw new HttpError(400, "Save the seller and buyer addresses, cities and six-digit PINs before generating the NIC e-way bill");
  }
  const items = Array.isArray(bill.items) ? bill.items : JSON.parse(bill.items);
  return {
    supplyType: "O", subSupplyType: "1", docType: payload.docType, docNo: payload.docNo, docDate: payload.docDt,
    fromGstin: payload.fromTrdGSTIN, fromTrdName: payload.fromTrdName, fromAddr1: from.Addr1, fromAddr2: from.Addr2,
    fromPlace: from.Loc, fromPincode: from.Pin, fromStateCode: from.Stcd, actFromStateCode: from.Stcd,
    toGstin: payload.toTrdGSTIN, toTrdName: payload.toTrdName, toAddr1: to.Addr1, toAddr2: to.Addr2,
    toPlace: to.Loc, toPincode: to.Pin, toStateCode: Number(bill.customer_gstin?.slice(0, 2)) || to.Stcd, actToStateCode: to.Stcd,
    transactionType: 1, totalValue: payload.totalValue, totInvValue: payload.totInvValue,
    cgstValue: payload.cgstValue, sgstValue: payload.sgstValue, igstValue: payload.igstValue,
    cessValue: payload.cessValue, cessNonAdvolValue: 0, otherValue: round2(Number(bill.round_off) || 0),
    transMode: payload.transMode, transDistance: payload.transDistance,
    transporterName: payload.transporterName, transporterId: payload.transporterId,
    transDocNo: payload.transporterDocNo, transDocDate: payload.transporterDocDt,
    vehicleNo: payload.transMode === "1" ? payload.vehicleNo : "", vehicleType: payload.transMode === "1" ? "R" : "",
    itemList: payload.itemList.map((item, index) => ({
      productName: item.productName, productDesc: item.productDesc, hsnCode: Number(items[index].hsn),
      quantity: item.qty, qtyUnit: item.qtyUnit, taxableAmount: item.taxableAmt,
      cgstRate: item.cgstRate, sgstRate: item.sgstRate, igstRate: item.igstRate, cessRate: 0, cessNonadvol: 0
    }))
  };
}

async function generateEwb({ bill, company, gst, payload }) {
  if (Number(payload.transDistance) > 4000) throw new HttpError(400, "NIC accepts a transport distance of up to 4,000 km");
  if (payload.transMode !== "1" && (!payload.transporterDocNo || !payload.transporterDocDt)) {
    throw new HttpError(400, "Enter the transport document number and date for rail, air or ship");
  }
  const linked = Boolean(bill.irn && bill.irn_status === "ACT");
  const shipment = {
    Irn: bill.irn, Distance: Number(payload.transDistance), TransMode: payload.transMode,
    ...(payload.transporterId && { TransId: payload.transporterId }),
    ...(payload.transporterDocNo && { TransDocNo: payload.transporterDocNo }),
    ...(payload.transporterDocDt && { TransDocDt: payload.transporterDocDt }),
    ...(payload.transMode === "1" && { VehNo: payload.vehicleNo, VehType: "R" })
  };
  const result = await send({
    gst, company, service: linked ? "irp" : "ewb", provider: "EWB",
    path: linked ? "/eiewb/v1.03/ewaybill" : ewayPath, action: "GENEWAYBILL",
    payload: linked ? shipment : standalonePayload(payload, bill),
    accept: data => /^\d{12}$/.test(data?.EwbNo ?? data?.ewayBillNo) &&
      Boolean(portalTimestamp(data?.EwbDt ?? data?.ewayBillDate) && portalTimestamp(data?.EwbValidTill ?? data?.validUpto))
  });
  if (!result.ok) return result;
  const data = result.data;
  return {
    ...result, payload, ewbNo: data.EwbNo ?? data.ewayBillNo,
    ewbDt: data.EwbDt ?? data.ewayBillDate, validTill: data.EwbValidTill ?? data.validUpto
  };
}

function cancelEwb({ bill, company, gst, reason }) {
  return send({
    gst, company, service: "ewb", path: ewayPath, action: "CANEWB",
    payload: { ewbNo: Number(bill.ewb_no), cancelRsnCode: 4, cancelRmrk: String(reason).trim().slice(0, 50) },
    accept: data => hasEwb(data, bill.ewb_no) && Boolean(portalTimestamp(data.cancelDate))
  });
}

function updateTransporter({ bill, company, gst, transporter }) {
  if (!transporter.gstin) throw new HttpError(400, "Enter the new transporter’s GSTIN");
  return send({
    gst, company, service: "ewb", path: ewayPath, action: "UPDATETRANSPORTER",
    payload: { ewbNo: Number(bill.ewb_no), transporterId: transporter.gstin },
    accept: data => hasEwb(data, bill.ewb_no) && data.transporterId === transporter.gstin
  });
}

module.exports = { generateIrn, cancelIrn, generateEwb, cancelEwb, updateTransporter };
