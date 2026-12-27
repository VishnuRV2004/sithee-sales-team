"use strict";
/* e-Invoice and e-way bill document routes. */

const { HttpError } = require("../http");
const { get, all } = require("../db");
const { getCompany, getGst } = require("../settings");
const { buildIrnPayload, buildEwbPayload, validateIrnPayload, validateEwbPayload } = require("../gst/payload");
const { assess } = require("../gst/tax");
const bills = require("../bills");
const { register } = require("./core");

function registerRoutes(router) {
  const readOnly = ["l1", "l3"];

  register(router, "GET", "/api/bills/:id/irn", readOnly, (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    if (!row.irn) throw new HttpError(404, "No IRN has been generated for this bill");
    return {
      status: 200,
      body: {
        ok: true,
        document: {
          irn: row.irn, ackNo: row.ack_no, ackDt: row.ack_dt, status: row.irn_status,
          payload: JSON.parse(row.irn_payload || "null"),
          response: JSON.parse(row.irn_response || "null"),
          hasSignedInvoice: !!row.signed_invoice,
          hasSignedQr: !!row.signed_qr
        }
      }
    };
  });

  register(router, "GET", "/api/bills/:id/ewb", readOnly, (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    if (!row.ewb_no) throw new HttpError(404, "No e-way bill has been generated for this bill");
    return {
      status: 200,
      body: {
        ok: true,
        document: {
          ewbNo: row.ewb_no, ewbDt: row.ewb_dt, validTill: row.ewb_valid_till,
          status: row.ewb_status, transporter: JSON.parse(row.transporter || "null"),
          payload: JSON.parse(row.ewb_payload || "null"),
          response: JSON.parse(row.ewb_response || "null")
        }
      }
    };
  });

  register(router, "GET", "/api/bills/:id/irn-payload", ["l1"], (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    if (!row.invoice_no) throw new HttpError(400, "Approve the draft first — the invoice number is reserved at approval");
    const payload = buildIrnPayload(row, getCompany(), "INV");
    return { status: 200, body: { ok: true, payload, validation: validateIrnPayload(payload) } };
  });

  register(router, "GET", "/api/bills/:id/ewb-payload", ["l1"], (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    if (!row.invoice_no) throw new HttpError(400, "Approve the draft first — the invoice number is reserved at approval");
    const transporter = bills.validateTransporter({
      name: ctx.query.name, gstin: ctx.query.gstin, mode: ctx.query.mode,
      vehicle: ctx.query.vehicle, distance: ctx.query.distance,
      docNo: ctx.query.docNo, docDate: ctx.query.docDate
    });
    const payload = buildEwbPayload(row, getCompany(), transporter);
    return { status: 200, body: { ok: true, payload, transporter, validation: validateEwbPayload(payload) } };
  });

  register(router, "POST", "/api/bills/:id/irn", ["l1", "l2"], async (req, res, ctx) => {
    const bill = await bills.generateIrnFor(ctx.params.id, ctx.user);
    return { status: 200, body: { ok: true, bill, message: `E-invoice generated — IRN ${bill.irn.slice(0, 20)}…` } };
  });

  register(router, "POST", "/api/bills/:id/irn/cancel", ["l1"], async (req, res, ctx) => {
    const bill = await bills.cancelIrnFor(ctx.params.id, ctx.body.reason, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "IRN cancelled" } };
  });

  register(router, "POST", "/api/bills/:id/ewb", ["l1", "l2"], async (req, res, ctx) => {
    const bill = await bills.generateEwbFor(ctx.params.id, ctx.body.transporter || ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: `E-way bill ${bill.ewbNo} generated` } };
  });

  register(router, "POST", "/api/bills/:id/ewb/cancel", ["l1", "l2"], async (req, res, ctx) => {
    const bill = await bills.cancelEwbFor(ctx.params.id, ctx.body.reason, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "E-way bill cancelled" } };
  });

  register(router, "POST", "/api/bills/:id/ewb/extend", ["l1"], async (req, res, ctx) => {
    const bill = await bills.extendEwbFor(ctx.params.id, ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: `E-way bill extended — valid till ${bill.ewbValidTill}` } };
  });

  register(router, "POST", "/api/bills/:id/ewb/transporter", ["l1"], async (req, res, ctx) => {
    const bill = await bills.updateTransporterFor(ctx.params.id, ctx.body.transporter || ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "Transporter details updated" } };
  });

  register(router, "GET", "/api/documents", readOnly, (req, res, ctx) => {
    const rows = all(`SELECT id, invoice_no, customer_name, customer_gstin, taxable, cgst, sgst, igst,
      total, status, irn, ack_no, ack_dt, irn_status, ewb_no, ewb_dt, ewb_valid_till, ewb_status
      FROM bills WHERE deleted_at IS NULL AND (irn IS NOT NULL OR ewb_no IS NOT NULL) ORDER BY updated_at DESC`);
    const company = getCompany(), gst = getGst();
    return {
      status: 200,
      body: {
        ok: true,
        documents: rows.map(r => {
          const a = assess(r, company, gst);
          return {
            id: r.id, invoiceNo: r.invoice_no, customerName: r.customer_name, total: r.total,
            status: r.status, irn: r.irn, ackNo: r.ack_no, ackDt: r.ack_dt, irnStatus: r.irn_status,
            ewbNo: r.ewb_no, ewbDt: r.ewb_dt, ewbValidTill: r.ewb_valid_till, ewbStatus: r.ewb_status,
            ewbRequired: a.ewbRequired, irnRequired: a.einvRequired
          };
        })
      }
    };
  });

  register(router, "GET", "/api/api-logs", ["l1"], (req, res, ctx) => {
    const limit = Math.min(100, Math.max(1, Number(ctx.query.limit) || 50));
    const logs = all(`SELECT id, provider, mode, endpoint, request, response, status, created_at
      FROM api_log ORDER BY id DESC LIMIT ?`, limit);
    return {
      status: 200,
      body: {
        ok: true,
        logs: logs.map(l => ({
          ...l,
          request: truncateJson(l.request),
          response: truncateJson(l.response)
        }))
      }
    };
  });

  register(router, "GET", "/api/documents/summary", ["l1", "l3"], (req, res, ctx) => {
    const posted = all("SELECT * FROM bills WHERE deleted_at IS NULL AND status = 'posted'");
    const company = getCompany(), gst = getGst();
    let irnReq = 0, irnDone = 0, ewbReq = 0, ewbDone = 0, ewbActive = 0;
    posted.forEach(r => {
      const a = assess(r, company, gst);
      if (a.einvRequired) { irnReq++; if (r.irn && r.irn_status === "ACT") irnDone++; }
      if (a.ewbRequired) {
        ewbReq++;
        if (r.ewb_no && r.ewb_status === "ACT") { ewbDone++; if (new Date(r.ewb_valid_till) >= new Date()) ewbActive++; }
      }
    });
    return {
      status: 200,
      body: {
        ok: true,
        summary: {
          posted: posted.length,
          irnRequired: irnReq, irnIssued: irnDone,
          irnCompliance: irnReq ? Math.round(irnDone / irnReq * 100) : 100,
          ewbRequired: ewbReq, ewbIssued: ewbDone, ewbActive,
          ewbCompliance: ewbReq ? Math.round(ewbDone / ewbReq * 100) : 100
        }
      }
    };
  });
}

function truncateJson(value) {
  if (!value) return value;
  try {
    const parsed = JSON.parse(value);
    return parsed;
  } catch (_) {
    return String(value).slice(0, 2000);
  }
}

module.exports = { registerRoutes };
