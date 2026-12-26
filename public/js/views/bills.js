/* Sales register with status filters, search and CSV export. */

import { get, downloadCsv } from "../api.js";
import {
  esc, money, fmtDate, statusPill, docChip, icon, emptyState, toast
} from "../ui.js";

const FILTERS = [
  { key: "", label: "All records" },
  { key: "awaiting", label: "Awaiting review" },
  { key: "approved", label: "Approved" },
  { key: "preparing", label: "In preparation" },
  { key: "posted", label: "Posted" }
];

export async function render(root, ctx) {
  const status = ctx.query.status || "";
  const data = await get("/api/bills" + (status ? "?status=" + status : ""));
  let bills = data.bills;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Sales register</div>
        <div class="page-sub">Every bill, its GST assessment and issued documents</div>
      </div>
      <div class="btn-row">
        <button class="btn" id="export-btn">${icon("download")} Export CSV</button>
        ${["l1", "l2", "admin"].includes(ctx.state.user.role) ? `<a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>` : ""}
      </div>
    </div>

    <div class="filters">
      <div class="seg" id="status-filter">
        ${FILTERS.map(f => `<button data-status="${f.key}" class="${status === f.key ? "on" : ""}">${f.label}</button>`).join("")}
      </div>
      <div class="search">
        ${icon("search")}
        <input class="input" id="bill-search" placeholder="Search bill, invoice, customer…" value="">
      </div>
      <span class="muted" id="result-count">${bills.length} record${bills.length === 1 ? "" : "s"}</span>
    </div>

    <div class="card">
      ${bills.length ? `<div class="table-wrap"><table class="table" id="bill-table">
        <thead><tr>
          <th>Bill / invoice</th><th>Customer</th><th>Date</th>
          <th class="num">Taxable</th><th class="num">GST</th><th class="num">Total</th>
          <th>IRN</th><th>E-way bill</th><th>Status</th><th></th>
        </tr></thead>
        <tbody>${bills.map(b => row(b)).join("")}</tbody>
      </table></div>` : emptyState("No bills in this view", "Change the filter or create a new bill.", "register")}
    </div>

    <p class="help-note mt-2">The ₹${(ctx.state.meta?.thresholds?.review || 100000).toLocaleString("en-IN")} mark is a review flag for unregistered buyers — it does not decide which GST documents apply. IRN and e-way bill eligibility are assessed independently for every bill.</p>`;

  root.querySelectorAll("#status-filter button").forEach(btn => {
    btn.onclick = () => {
      const s = btn.dataset.status;
      location.hash = "#/bills" + (s ? "?status=" + s : "");
    };
  });
  const search = root.querySelector("#bill-search");
  search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    root.querySelectorAll("#bill-table tbody tr").forEach(tr => {
      const text = tr.textContent.toLowerCase();
      const show = !term || text.includes(term);
      tr.style.display = show ? "" : "none";
      if (show) visible++;
    });
    root.querySelector("#result-count").textContent = `${visible} record${visible === 1 ? "" : "s"}`;
  };
  root.querySelectorAll("tr[data-id]").forEach(tr => {
    tr.onclick = e => { if (!e.target.closest("a")) location.hash = "#/bills/" + tr.dataset.id; };
  });
  root.querySelector("#export-btn").onclick = async () => {
    try {
      await downloadCsv("/api/reports/export" + (status ? "?status=" + status : ""), `sithee-register-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported as CSV");
    } catch (e) { toast(e.message, "err"); }
  };
}

function row(b) {
  return `<tr class="table-click" data-id="${b.id}">
    <td><b class="mono">${esc(b.invoiceNo || b.id)}</b>${!b.invoiceNo ? '<div class="tiny muted">draft</div>' : ""}</td>
    <td class="customer"><b>${esc(b.customerName)}</b><small>${b.registered ? esc(b.customerGstin) : "Unregistered"} · ${esc(b.customerState || "")}</small></td>
    <td>${fmtDate(b.invoiceDate)}</td>
    <td class="num">${money(b.taxable)}</td>
    <td class="num">${money(b.taxTotal)}</td>
    <td class="num strong">${money(b.total)}</td>
    <td>${docChip("irn", b)}</td>
    <td>${docChip("ewb", b)}</td>
    <td>${statusPill(b.status)}</td>
    <td class="actions"><div class="btn-row"><button class="btn btn-sm" data-open="${b.id}">Open</button><a class="btn btn-sm" href="#/invoice/${b.id}" target="_blank" rel="noopener">${icon('print')} ${b.status === 'posted' ? 'Print invoice' : 'Print draft'}</a></div></td>
  </tr>`;
}
