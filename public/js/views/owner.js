/* Owner view — reconciliation, GST liability and compliance. */

import { get, downloadCsv } from "../api.js";
import { showRevisionDetails, historyForRole } from "../presentation.js";
import {
  esc, money, money2, fmtDate, fmtDateTime, icon, emptyState, barChart, toast
} from "../ui.js";

export async function render(root, ctx) {
  const data = await get("/api/owner/summary");
  const { summary, series, topCustomers, pendingDocs } = data;
  const activity = historyForRole(data.activity, ctx.state.user.role);
  const showRevisions = showRevisionDetails(ctx.state.user.role);

  const postedShare = summary.represented ? (summary.taxable / summary.represented * 100) : 0;
  const pipeShare = 100 - postedShare;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Owner view</div>
        <div class="page-sub">Every rupee represented — posted invoices plus pipeline originals, never double-counted</div>
      </div>
      <div class="btn-row">
        <button class="btn" id="export-btn">${icon("download")} Export register</button>
        <a class="btn btn-primary" href="#/reports?tab=gst">${icon("reports")} GST report</a>
      </div>
    </div>

    <div class="hero-card">
      <div class="hero-label">Total sales value represented</div>
      <div class="hero-value">${money(summary.represented)}</div>
      <div class="hero-sub">Posted taxable value ${money(summary.taxable)} + Login 2 originals still in the pipeline ${money(summary.pipelineValue)}</div>
      <div class="hero-split">
        <div>
          <div class="stat-line"><span>Posted · Login 1 legit records</span><b>${money(summary.taxable)}</b></div>
          <div class="bar" style="margin-top:8px;background:rgba(255,255,255,.14)"><span style="width:${postedShare.toFixed(1)}%;background:#f6c453"></span></div>
          <div class="stat-line" style="margin-top:10px"><span>Pipeline · Login 2 originals</span><b>${money(summary.pipelineValue)}</b></div>
          <div class="bar" style="margin-top:8px;background:rgba(255,255,255,.14)"><span style="width:${pipeShare.toFixed(1)}%;background:#4fb3a5"></span></div>
          <div class="legend" style="color:#c6d9d4;margin-top:8px"><span><i style="background:#f6c453"></i>Posted invoices</span><span><i style="background:#4fb3a5"></i>Pipeline originals</span></div>
        </div>
        <div>
          <div class="stat-line"><span>Posted invoice count</span><b>${summary.postedCount}</b></div>
          <div class="stat-line"><span>Credit notes (separate)</span><b style="color:#ffb4ac">−${money(summary.adjustments)}</b></div>
          <div class="stat-line"><span>Net invoiced</span><b>${money(summary.netInvoiced)}</b></div>
          <div class="stat-line"><span>Pipeline records</span><b>${summary.pipelineCount}</b></div>
          <div class="stat-line"><span>GST collected on posted sales</span><b>${money(summary.taxCollected)}</b></div>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi accent"><div class="kpi-label">Posted invoices</div><div class="kpi-value">${summary.postedCount}</div><div class="kpi-sub">${money(summary.invoiceTotal)} invoiced</div></div>
      <div class="kpi gold"><div class="kpi-label">Net invoiced</div><div class="kpi-value">${money(summary.netInvoiced)}</div><div class="kpi-sub">after credit notes</div></div>
      <div class="kpi blue"><div class="kpi-label">GST liability</div><div class="kpi-value">${money(summary.taxCollected)}</div><div class="kpi-sub">CGST ${money(summary.cgst)} · SGST ${money(summary.sgst)} · IGST ${money(summary.igst)}</div></div>
      <div class="kpi"><div class="kpi-label">Pipeline value</div><div class="kpi-value">${money(summary.pipelineValue)}</div><div class="kpi-sub">${summary.pipelineCount} records in preparation</div></div>
      <div class="kpi ${summary.irnCompliance >= 100 ? "accent" : "red"}"><div class="kpi-label">IRN compliance</div><div class="kpi-value">${summary.irnCompliance}%</div><div class="kpi-sub">${summary.irnIssued}/${summary.irnRequired} documents issued</div></div>
    </div>

    <div class="grid-2">
      <div class="card card-pad">
        <div class="spread"><div><div class="card-title">Monthly posted sales</div><div class="card-sub">Posted taxable value · last six months</div></div><span class="pill muted">${series.reduce((a, s) => a + s.count, 0)} invoices</span></div>
        <div class="mt-2">${barChart(series.map(s => ({ label: s.label.split(" ")[0] + " " + s.label.split(" ")[1], value: s.total, short: money(s.total).replace("₹", "") })), { height: 210 })}</div>
        <div class="legend mt-2">${series.map(s => `<span><i style="background:var(--accent);opacity:.7"></i>${esc(s.label)} · ${money(s.total)}</span>`).join("")}</div>
      </div>

      <div class="stack">
        <div class="card card-pad">
          <div class="card-title">Top customers</div>
          <div class="card-sub mb-2">By posted invoice value</div>
          ${topCustomers.length ? `<div class="top-cust">${topCustomers.map((c, i) => `<div class="row"><span class="rank">${i + 1}</span><b>${esc(c.name)}</b><span class="num strong">${money(c.value)}</span></div>`).join("")}</div>` : `<p class="muted">No posted sales yet.</p>`}
        </div>
        <div class="card card-pad">
          <div class="card-title">GST liability summary</div>
          <div class="detail-line mt-1"><span>Taxable value</span><b>${money2(summary.taxable)}</b></div>
          <div class="detail-line"><span>CGST</span><b>${money2(summary.cgst)}</b></div>
          <div class="detail-line"><span>SGST</span><b>${money2(summary.sgst)}</b></div>
          <div class="detail-line"><span>IGST</span><b>${money2(summary.igst)}</b></div>
          <div class="detail-line"><span>Total tax collected</span><b>${money2(summary.taxCollected)}</b></div>
          <a class="btn btn-sm mt-2" href="#/reports?tab=gst">${icon("reports")} Detailed GST report</a>
        </div>
      </div>
    </div>

    <div class="grid-2e mt-3">
      <div class="card">
        <div class="card-head"><div class="card-title">Pending GST documents</div><a class="link" href="#/documents">Document register</a></div>
        ${pendingDocs.length ? `<div class="card-pad" style="padding-top:8px">${pendingDocs.map(d => `
          <div class="activity-row"><span class="activity-dot ${d.status === "posted" ? "ok" : "warn"}"></span>
            <div class="grow"><div><b class="mono">${esc(d.invoice_no || d.id)}</b> · ${esc(d.customer_name)}</div>
            <small>${money(d.total)} · IRN ${d.irn_status === "ACT" ? "issued" : "pending"} · e-way ${d.ewb_status === "ACT" ? "issued" : "pending"}</small></div>
            <a class="btn btn-sm" href="#/bills/${d.id}">Open</a></div>`).join("")}</div>` : `<div class="empty" style="padding:22px">${icon("check", 28)}<div><b>All documents issued</b><div class="tiny mt-1">Nothing pending for posted or approved sales.</div></div></div>`}
      </div>

      <div class="card">
        <div class="card-head"><div class="card-title">Recent activity</div><a class="link" href="#/audit">Audit trail</a></div>
        <div class="card-pad" style="padding-top:8px">
          ${activity.length ? activity.map(a => `
            <div class="activity-row"><span class="activity-dot"></span>
              <div class="grow"><div>${esc(a.action)}</div><small>${esc(a.bill_id)} · ${fmtDateTime(a.created_at)} · ${esc(a.actor)}</small></div></div>`).join("") : `<p class="muted">No activity yet.</p>`}
        </div>
      </div>
    </div>

    ${showRevisions ? '<p class="help-note mt-2">Reconciliation rule: the owner total equals posted invoice values plus Login 2 original bill values still in the pipeline. When a revised draft is posted, its official value replaces its pipeline entry — the original remains visible in the record history.</p>' : ""}`;

  root.querySelector("#export-btn").onclick = async () => {
    try {
      await downloadCsv("/api/reports/export", `sithee-owner-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported");
    } catch (e) { toast(e.message, "err"); }
  };
}
