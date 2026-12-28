/* Document register — IRN and e-way bill status across all bills. */

import { get } from "../api.js";
import {
  esc, money, fmtDateTime, icon, docChip, emptyState, toast
} from "../ui.js";

export async function render(root, ctx) {
  const [docs, summary] = await Promise.all([
    get("/api/documents"),
    get("/api/documents/summary")
  ]);
  const list = docs.documents;
  const s = summary.summary;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Documents &amp; e-way bills</div>
        <div class="page-sub">IRN, e-way bill numbers and validity — one place to audit compliance</div>
      </div>
      <div class="btn-row">
        <a class="btn" href="#/reports?tab=gst">${icon("reports")} GST report</a>
        ${ctx.state.user.role === "l1" ? `<a class="btn" href="#/audit">${icon("audit")} Audit trail</a>` : ""}
      </div>
    </div>

    <div class="doc-hero">
      <div class="card"><div class="ic">${icon("shield")}</div><div><b>${s.irnIssued}</b><small>IRN issued · ${s.irnCompliance}% compliance</small></div></div>
      <div class="card"><div class="ic">${icon("truck")}</div><div><b>${s.ewbIssued}</b><small>e-way bills issued · ${s.ewbActive} active</small></div></div>
      <div class="card"><div class="ic">${icon("invoice")}</div><div><b>${s.posted}</b><small>posted sales on record</small></div></div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><div class="card-title">Document register</div><div class="card-sub">Latest documents first · expired e-way bills need extension or a fresh bill</div></div>
        <span class="pill muted">${list.length} record${list.length === 1 ? "" : "s"}</span>
      </div>
      ${list.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Bill / invoice</th><th>Customer</th><th class="num">Invoice total</th><th>IRN</th><th>E-way bill</th><th>Validity</th><th></th></tr></thead>
        <tbody>${list.map(d => {
          const expired = d.ewbValidTill && new Date(d.ewbValidTill) < new Date();
          return `<tr class="table-click" data-id="${d.id}">
            <td><span class="mono">${esc(d.invoiceNo || d.id)}</span><div class="tiny muted">${esc(d.id)}</div></td>
            <td><b>${esc(d.customerName)}</b><div class="tiny muted">${d.irnRequired ? "IRN required" : "B2C · IRN not required"}</div></td>
            <td class="num">${money(d.total)}</td>
            <td>${d.irn ? `<div class="mono">${esc(d.irn.slice(0, 18))}…</div>${docChip("irn", { irn: d.irn, irnStatus: d.irnStatus })}` : '<span class="muted">Not required</span>'}</td>
            <td>${d.ewbNo ? `<div class="mono">${esc(d.ewbNo)}</div>${docChip("ewb", { ewbNo: d.ewbNo, ewbStatus: d.ewbStatus, ewbExpired: expired })}` : `<span class="muted">${d.ewbRequired ? "Pending" : "Not required"}</span>`}</td>
            <td>${d.ewbValidTill ? `<span class="tiny" style="color:${expired ? "var(--danger)" : "var(--ink-3)"}">${fmtDateTime(d.ewbValidTill)}</span>` : "—"}</td>
            <td class="actions"><button class="btn btn-sm" data-open="${d.id}">Open</button>${d.ewbNo ? ` <a class="btn btn-sm" href="#/eway-bill/${encodeURIComponent(d.id)}?print=1">Print E-way Bill</a>` : ""}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>` : emptyState("No documents generated yet", "Approve a bill and generate its IRN or e-way bill.", "documents")}
    </div>

    <p class="help-note mt-2">IRN cancellation is allowed only within 24 hours of generation. E-way bill extension is allowed within 8 hours before or after expiry. All document calls are logged.</p>`;

  root.querySelectorAll("tr[data-id]").forEach(tr => {
    tr.onclick = e => { if (!e.target.closest("button, a")) location.hash = "#/bills/" + tr.dataset.id; };
  });
  root.querySelectorAll("[data-open]").forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); location.hash = "#/bills/" + btn.dataset.open; };
  });
}
