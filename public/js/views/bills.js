/* Sales register with status filters, search and CSV export. */

import { get, downloadCsv } from "../api.js";
import { renderWorkspace } from "../operations-ui.js";
import {
  esc, money, fmtDate, statusPill, icon, emptyState, toast
} from "../ui.js";

const FILTERS = [
  { key: "", label: "All records" },
  { key: "awaiting", label: "Awaiting review" },
  { key: "approved", label: "Approved" },
  { key: "preparing", label: "In preparation" },
  { key: "posted", label: "Posted" }
];

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const status = ctx.query.status || "";
  const query = status ? "?" + new URLSearchParams({ status }) : "";
  const { bills } = await get("/api/bills" + query);
  if (location.hash !== requestedHash) return;

  renderWorkspace(root, `<div class="sales-register" data-workspace="bills">
      <div class="page-head">
        <div>
          <h1 class="page-title">${status === "awaiting" ? "Review queue" : "Sales register"}</h1>
          <div class="page-sub">Find a bill, view its details or print it.</div>
        </div>
        <div class="btn-row">
          ${ctx.state.user.role !== "l2" ? `<button class="btn" id="export-btn">${icon("download")} Export CSV</button>` : ""}
          ${["l1", "l2", "admin"].includes(ctx.state.user.role) ? `<a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>` : ""}
        </div>
      </div>

      <div class="sales-register-toolbar">
        <div class="search">
          ${icon("search")}
          <input class="input" type="search" id="bill-search" aria-label="Search sales register" placeholder="Search invoice or customer">
        </div>
        <label class="sales-register-filter">Status
          <select class="select" id="bill-status">${FILTERS.map(filter => `<option value="${filter.key}"${filter.key === status ? " selected" : ""}>${filter.label}</option>`).join("")}</select>
        </label>
        <span class="muted" id="result-count" role="status">${bills.length} bill${bills.length === 1 ? "" : "s"}</span>
      </div>

      <div class="card">
        ${bills.length ? `<div class="table-wrap"><table class="table" id="bill-table">
          <thead><tr>
            <th>Bill / invoice</th><th>Customer</th><th>Date</th>
            <th class="num">Total</th><th>Status</th><th class="actions">Actions</th>
          </tr></thead>
          <tbody>${bills.map(b => row(b)).join("")}</tbody>
        </table></div>` : emptyState("No bills in this view", "Change the filter or create a new bill.", "register")}
      </div>
      <div class="sales-register-empty" id="bill-no-matches" hidden>No bills match your search. Try another invoice or customer.</div>
    </div>`);

  root.querySelector("#bill-status").onchange = event => {
    location.hash = "#/bills" + (event.target.value ? "?status=" + encodeURIComponent(event.target.value) : "");
  };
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
    root.querySelector("#result-count").textContent = `${visible} bill${visible === 1 ? "" : "s"}`;
    root.querySelector("#bill-no-matches").hidden = !bills.length || visible > 0;
  };
  root.querySelector("#export-btn")?.addEventListener("click", async () => {
    try {
      await downloadCsv("/api/reports/export" + query, `sithee-register-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported as CSV");
    } catch (e) { toast(e.message, "err"); }
  });
}

function row(b) {
  const billUrl = "#/bills/" + encodeURIComponent(b.id);
  return `<tr data-id="${esc(b.id)}">
    <td><a class="sales-register-invoice" href="${billUrl}">${esc(b.invoiceNo || b.id)}</a>${!b.invoiceNo ? '<div class="tiny muted">Draft invoice</div>' : ""}</td>
    <td class="customer"><b>${esc(b.customerName)}</b></td>
    <td>${fmtDate(b.invoiceDate)}</td>
    <td class="num strong">${money(b.total)}</td>
    <td>${statusPill(b.status)}</td>
    <td class="actions"><div class="btn-row"><a class="btn btn-sm" href="${billUrl}">${b.status === "awaiting" ? "Review bill" : "View bill"}</a><a class="btn btn-sm" href="#/invoice/${encodeURIComponent(b.id)}" target="_blank" rel="noopener">${icon('print')} ${b.status === 'posted' ? 'Print invoice' : 'Print draft'}</a></div></td>
  </tr>`;
}
