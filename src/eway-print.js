"use strict";
/* QR for the ERP transport copy, separate from the IRP-signed invoice QR. */
const qrcode = require("../public/vendor/qrcode");
const { HttpError } = require("./http");

function ewayQrDetails(row) {
  if (!row.ewb_no) throw new HttpError(404, "Generate an e-way bill before printing it");
  const payload = row.ewb_payload ? JSON.parse(row.ewb_payload) : {};
  const transporter = row.transporter ? JSON.parse(row.transporter) : {};
  return {
    type: "ERP e-way bill details",
    ewayBillNo: String(row.ewb_no), generatedAt: row.ewb_dt, validTill: row.ewb_valid_till,
    status: row.ewb_status, invoiceNo: payload.docNo || row.invoice_no,
    invoiceDate: payload.docDt || row.invoice_date, invoiceTotal: payload.totInvValue ?? row.total,
    supplierGstin: payload.fromTrdGSTIN || "", buyerGstin: payload.toTrdGSTIN || row.customer_gstin || "URP",
    vehicleNo: transporter.vehicle || payload.vehicleNo || "",
    transporter: transporter.name || payload.transporterName || ""
  };
}

function ewayQrSvg(row) {
  const qr = qrcode(0, "M");
  qr.addData(JSON.stringify(ewayQrDetails(row)), "Byte");
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true, alt: "ERP e-way bill details QR", title: "E-way bill details" });
}

module.exports = { ewayQrDetails, ewayQrSvg };
