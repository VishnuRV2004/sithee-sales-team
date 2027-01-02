"use strict";
/* Owner dashboard, GST reports, exports and audit trail. */

const { HttpError } = require("../http");
const { get, all } = require("../db");
const { getCompany, getGst, isGstSandbox } = require("../settings");
const { assess } = require("../gst/tax");
const { round2 } = require("../util");
const { register } = require("./core");
const { assertBillVisible } = require("../bills");

function monthKey(date) { return String(date || "").slice(0, 7); }
function monthLabel(key) {
  const [y, m] = key.split("-");
  if (!y || !m) return key;
  const d = new Date(Number(y), Number(m) - 1, 1);
  return d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

function registerRoutes(router) {
  register(router, "GET", "/api/owner/summary", ["l1", "l3"], (req, res, ctx) => {
    const company = getCompany();
    const gst = getGst();
    const postedRows = all("SELECT * FROM bills WHERE deleted_at IS NULL AND status = 'posted'");
    const pipeline = all("SELECT * FROM bills WHERE preparation_only=0 AND deleted_at IS NULL AND status IN ('preparing','awaiting','approved')");

    const invoiceTotal = postedRows.reduce((a, r) => a + Number(r.total), 0);
    const taxable = postedRows.reduce((a, r) => a + Number(r.taxable), 0);
    const cgst = postedRows.reduce((a, r) => a + Number(r.cgst), 0);
    const sgst = postedRows.reduce((a, r) => a + Number(r.sgst), 0);
    const igst = postedRows.reduce((a, r) => a + Number(r.igst), 0);
    const cess = postedRows.reduce((a, r) => a + Number(r.cess), 0);
    const cns = all("SELECT * FROM credit_notes");
    const adjustments = cns.reduce((a, c) => a + Number(c.amount), 0);
    const netInvoiced = round2(invoiceTotal - adjustments);
    const pipelineValue = pipeline.reduce((a, r) => a + Number(r.source_value), 0);
    const represented = round2(taxable + pipelineValue);

    let irnReq = 0, irnDone = 0, ewbReq = 0, ewbDone = 0;
    postedRows.forEach(r => {
      const a = assess(r, company, gst);
      if (a.einvRequired) { irnReq++; if (r.irn && r.irn_status === "ACT") irnDone++; }
      if (a.ewbRequired) { ewbReq++; if (r.ewb_no && r.ewb_status === "ACT") ewbDone++; }
    });

    const series = {};
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      series[key] = { key, label: monthLabel(key), total: 0, count: 0 };
    }
    postedRows.forEach(r => {
      const k = monthKey(r.invoice_date);
      if (series[k]) { series[k].total += Number(r.taxable); series[k].count += 1; }
    });

    const byCustomer = {};
    postedRows.forEach(r => {
      byCustomer[r.customer_name] = (byCustomer[r.customer_name] || 0) + Number(r.taxable);
    });
    const topCustomers = Object.entries(byCustomer)
      .map(([name, value]) => ({ name, value: round2(value) }))
      .sort((a, b) => b.value - a.value).slice(0, 5);

    const pendingDocs = all(`SELECT id, invoice_no, customer_name, total, irn, irn_status, ewb_no, ewb_status, status
      FROM bills WHERE deleted_at IS NULL AND status IN ('approved','posted') AND (irn_status IS NULL OR irn_status != 'ACT' OR ewb_status IS NULL OR ewb_status != 'ACT')
      ORDER BY updated_at DESC`).filter(r => {
      const a = assess(r, company, gst);
      return (a.einvRequired && !(r.irn && r.irn_status === "ACT")) || (a.ewbRequired && !(r.ewb_no && r.ewb_status === "ACT"));
    }).slice(0, 6);

    const activity = all(`SELECT a.bill_id, a.actor, a.role, a.action, a.created_at FROM audit a
      LEFT JOIN bills b ON b.id=a.bill_id WHERE a.bill_id IS NOT NULL AND COALESCE(b.preparation_only,0)=0 ORDER BY a.id DESC LIMIT 8`);

    return {
      status: 200,
      body: {
        ok: true,
        summary: {
          postedCount: postedRows.length,
          invoiceTotal: round2(invoiceTotal),
          taxable: round2(taxable), cgst: round2(cgst), sgst: round2(sgst), igst: round2(igst), cess: round2(cess),
          taxCollected: round2(cgst + sgst + igst + cess),
          adjustments: round2(adjustments), netInvoiced,
          pipelineCount: pipeline.length, pipelineValue: round2(pipelineValue),
          represented,
          representedBasis: "taxable",
          irnRequired: irnReq, irnIssued: irnDone,
          irnCompliance: irnReq ? Math.round(irnDone / irnReq * 100) : 100,
          ewbRequired: ewbReq, ewbIssued: ewbDone,
          ewbCompliance: ewbReq ? Math.round(ewbDone / ewbReq * 100) : 100
        },
        series: Object.values(series),
        topCustomers,
        pendingDocs,
        activity
      }
    };
  });

  register(router, "GET", "/api/reports/gst", ["l1", "l3"], (req, res, ctx) => {
    const company = getCompany(), gst = getGst();
    const rows = all("SELECT * FROM bills WHERE deleted_at IS NULL AND status = 'posted' ORDER BY invoice_date");
    const months = {};
    rows.forEach(r => {
      const k = monthKey(r.invoice_date);
      if (!months[k]) months[k] = {
        key: k, label: monthLabel(k), invoices: 0, b2b: 0, b2c: 0,
        taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, total: 0, creditNotes: 0, net: 0
      };
      const m = months[k];
      m.invoices++;
      if (r.customer_gstin) m.b2b++; else m.b2c++;
      m.taxable += Number(r.taxable); m.cgst += Number(r.cgst); m.sgst += Number(r.sgst);
      m.igst += Number(r.igst); m.cess += Number(r.cess); m.total += Number(r.total);
    });
    all("SELECT * FROM credit_notes").forEach(cn => {
      const bill = get("SELECT invoice_date FROM bills WHERE id = ?", cn.bill_id);
      const k = bill ? monthKey(bill.invoice_date) : monthKey(cn.created_at);
      if (months[k]) months[k].creditNotes += Number(cn.amount);
    });
    Object.values(months).forEach(m => {
      m.net = round2(m.total - m.creditNotes);
      ["taxable", "cgst", "sgst", "igst", "cess", "total", "creditNotes"].forEach(k => { m[k] = round2(m[k]); });
    });
    const list = Object.values(months);
    const totals = list.reduce((a, m) => {
      ["taxable", "cgst", "sgst", "igst", "cess", "total", "creditNotes", "net", "invoices", "b2b", "b2c"].forEach(k => { a[k] = round2((a[k] || 0) + m[k]); });
      return a;
    }, {});
    return { status: 200, body: { ok: true, months: list, totals, gstMode: gst.mode, gstSandbox: isGstSandbox(gst) } };
  });

  register(router, "GET", "/api/reports/export", ["l1", "l3"], (req, res, ctx) => {
    const rows = all(`SELECT id, invoice_no, invoice_date, customer_name, customer_gstin, place_of_supply,
      items, taxable, cgst, sgst, igst, cess, round_off, total, irn, irn_status, ewb_no, ewb_status, status, posted_at
      FROM bills WHERE preparation_only=0 AND deleted_at IS NULL AND (? IS NULL OR status = ?) ORDER BY invoice_date, id`,
      ctx.query.status || null, ctx.query.status || null);
    const cnMap = {};
    all("SELECT bill_id, SUM(amount) AS amt FROM credit_notes GROUP BY bill_id").forEach(r => { cnMap[r.bill_id] = r.amt; });
    const head = ["Transaction", "Invoice No", "Invoice Date", "Customer", "GSTIN", "Place of supply", "HSN", "Items",
      "Taxable value", "CGST", "SGST", "IGST", "Cess", "Round off", "Invoice total", "IRN", "IRN status",
      "E-way bill", "E-way bill status", "Status", "Credit notes", "Net invoiced", "Posted at"];
    const esc = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const lines = [head.map(esc).join(",")];
    rows.forEach(r => {
      const items = JSON.parse(r.items || "[]");
      const cn = cnMap[r.id] || 0;
      lines.push([
        r.id, r.invoice_no, r.invoice_date, r.customer_name, r.customer_gstin || "URP", r.place_of_supply,
        [...new Set(items.map(i => i.hsn))].join(" / "),
        items.map(i => i.description).join(" | "),
        r.taxable, r.cgst, r.sgst, r.igst, r.cess, r.round_off, r.total,
        r.irn || "", r.irn_status || "", r.ewb_no || "", r.ewb_status || "", r.status,
        cn ? -Math.abs(cn) : 0, round2(Number(r.total) - cn), r.posted_at || ""
      ].map(esc).join(","));
    });
    const csv = "\uFEFF" + lines.join("\r\n");
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="sithee-sales-register-${new Date().toISOString().slice(0, 10)}.csv"`,
      "X-Content-Type-Options": "nosniff"
    });
    res.end(csv);
    return null;
  });

  register(router, "GET", "/api/audit", ["l1", "l3"], (req, res, ctx) => {
    const limit = Math.min(200, Math.max(1, Number(ctx.query.limit) || 50));
    if (ctx.query.bill) assertBillVisible(ctx.query.bill, ctx.user);
    const rows = ctx.query.bill
      ? all("SELECT * FROM audit WHERE bill_id = ? ORDER BY id DESC LIMIT ?", ctx.query.bill, limit)
      : all(`SELECT a.* FROM audit a LEFT JOIN bills b ON b.id=a.bill_id
          WHERE a.action != 'Signed in' AND COALESCE(b.preparation_only,0)=0 ORDER BY a.id DESC LIMIT ?`, limit);
    return { status: 200, body: { ok: true, audit: rows } };
  });

  register(router, "GET", "/api/reports/outstanding", ["l1", "l3"], (req, res, ctx) => {
    const accountMap = new Map(require('../accounts').overview('customer').documents.map(d => [d.id, d]));
    const rows = all(`SELECT id, invoice_no, customer_name, customer_gstin, total, payment_terms, posted_at
      FROM bills WHERE deleted_at IS NULL AND status = 'posted' ORDER BY posted_at DESC`);
    const cnMap = {};
    all("SELECT bill_id, SUM(amount) AS amt FROM credit_notes GROUP BY bill_id").forEach(r => { cnMap[r.bill_id] = r.amt; });
    return {
      status: 200,
      body: {
        ok: true,
        invoices: rows.map(r => ({
          ...r, creditNotes: cnMap[r.id] || 0, net: round2(Number(r.total) - (cnMap[r.id] || 0)),
          paid: accountMap.get(r.id)?.paid || 0, outstanding: accountMap.get(r.id)?.outstanding ?? 0,
          dueDate: accountMap.get(r.id)?.dueDate || ''
        }))
      }
    };
  });
}

module.exports = { registerRoutes };
