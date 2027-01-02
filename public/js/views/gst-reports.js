/* GST reports — month-wise liability and export. */

import { get, downloadCsv } from "../api.js";
import { esc, money, money2, icon, toast } from "../ui.js";

export async function render(root, ctx) {
  const data = await get("/api/reports/gst");
  const { months, totals } = data;
  const sandbox = data.gstSandbox ?? data.gstMode === "sandbox";

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">GST report</div>
        <div class="page-sub">Posted invoices and credit notes by month · ${sandbox ? "Sandbox" : "Live"} integration</div>
      </div>
      <div class="btn-row">
        <button class="btn" id="export-btn">${icon("download")} Export register CSV</button>
        <button class="btn" data-refresh>${icon("refresh")} Refresh</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi accent"><div class="kpi-label">Invoiced</div><div class="kpi-value">${money(totals.total)}</div><div class="kpi-sub">${totals.invoices || 0} invoices</div></div>
      <div class="kpi"><div class="kpi-label">Taxable value</div><div class="kpi-value">${money(totals.taxable)}</div><div class="kpi-sub">B2B ${totals.b2b || 0} · B2C ${totals.b2c || 0}</div></div>
      <div class="kpi blue"><div class="kpi-label">GST collected</div><div class="kpi-value">${money(totals.cgst + totals.sgst + totals.igst)}</div><div class="kpi-sub">CGST ${money(totals.cgst)} · SGST ${money(totals.sgst)} · IGST ${money(totals.igst)}</div></div>
      <div class="kpi gold"><div class="kpi-label">Credit notes</div><div class="kpi-value">−${money(totals.creditNotes)}</div><div class="kpi-sub">separate adjustments</div></div>
      <div class="kpi"><div class="kpi-label">Net invoiced</div><div class="kpi-value">${money(totals.net)}</div><div class="kpi-sub">after credit notes</div></div>
    </div>

    <div class="card">
      <div class="card-head"><div><div class="card-title">Month-wise GST summary</div><div class="card-sub">Basis: invoice date. Credit notes are shown against the original invoice month.</div></div><span class="pill ${sandbox ? "info" : "ok"}">${sandbox ? "Sandbox" : "Live"}</span></div>
      ${months.length ? `<div class="table-wrap"><table class="table report-table">
        <thead><tr>
          <th>Month</th><th class="num">Invoices</th><th class="num">B2B / B2C</th>
          <th class="num">Taxable</th><th class="num">CGST</th><th class="num">SGST</th><th class="num">IGST</th>
          <th class="num">Invoice total</th><th class="num">Credit notes</th><th class="num">Net</th>
        </tr></thead>
        <tbody>
          ${months.map(m => `<tr>
            <td><b>${esc(m.label)}</b></td><td class="num">${m.invoices}</td><td class="num">${m.b2b} / ${m.b2c}</td>
            <td class="num">${money2(m.taxable)}</td><td class="num">${money2(m.cgst)}</td><td class="num">${money2(m.sgst)}</td><td class="num">${money2(m.igst)}</td>
            <td class="num strong">${money2(m.total)}</td>
            <td class="num" style="color:var(--danger)">${m.creditNotes ? "−" + money2(m.creditNotes) : "—"}</td>
            <td class="num strong">${money2(m.net)}</td>
          </tr>`).join("")}
        </tbody>
        <tfoot><tr>
          <td>Total</td><td class="num">${totals.invoices || 0}</td><td class="num">${totals.b2b || 0} / ${totals.b2c || 0}</td>
          <td class="num">${money2(totals.taxable)}</td><td class="num">${money2(totals.cgst)}</td><td class="num">${money2(totals.sgst)}</td><td class="num">${money2(totals.igst)}</td>
          <td class="num strong">${money2(totals.total)}</td>
          <td class="num" style="color:var(--danger)">${totals.creditNotes ? "−" + money2(totals.creditNotes) : "—"}</td>
          <td class="num strong">${money2(totals.net)}</td>
        </tr></tfoot>
      </table></div>` : `<div class="empty">No posted invoices yet.</div>`}
    </div>

    <div class="grid-2e mt-3">
      <div class="card card-pad">
        <div class="card-title">How to read this report</div>
        <div class="detail-line mt-1"><span>CGST + SGST</span><b>Intra-state supplies (same state)</b></div>
        <div class="detail-line"><span>IGST</span><b>Inter-state supplies</b></div>
        <div class="detail-line"><span>Credit notes</span><b>Shown separately, never netted silently</b></div>
        <div class="detail-line"><span>Net</span><b>Invoice total less credit notes</b></div>
        <p class="help-note mt-2">This report follows the posted register and is suitable for cross-checking GSTR-1 before filing. Confirm with your accountant before filing — state-specific rules and exemptions apply.</p>
      </div>
      <div class="card card-pad">
        <div class="card-title">Reconciliation</div>
        <div class="detail-line mt-1"><span>Posted invoice value</span><b>${money2(totals.total)}</b></div>
        <div class="detail-line"><span>Less credit notes</span><b>${money2(totals.creditNotes)}</b></div>
        <div class="detail-line"><span>Net invoiced</span><b>${money2(totals.net)}</b></div>
        <a class="btn btn-sm mt-2" href="#/owner">${icon("owner")} Owner reconciliation</a>
        <p class="help-note mt-2">The owner total adds the pipeline separately so that original bill values in preparation are not lost and posted invoices are not double-counted.</p>
      </div>
    </div>`;

  root.querySelector("#export-btn").onclick = async () => {
    try {
      await downloadCsv("/api/reports/export", `sithee-register-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported");
    } catch (e) { toast(e.message, "err"); }
  };
  root.querySelector('[data-refresh]').onclick = () => render(root, ctx).catch(e => toast(e.message, 'err'));
}
