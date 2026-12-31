/* Sales register with status filters, search and CSV export. */

import { get, downloadCsv } from "../api.js";
import { renderWorkspace, tabs, workspaceToolbar } from "../operations-ui.js";
import {
  esc, money, fmtDate, statusPill, icon, emptyState, toast, docChip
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
  const endpoint = "/api/bills" + query;
  const { bills } = await get(endpoint);
  if (location.hash !== requestedHash) return;

  renderWorkspace(root, `<div class="sales-register ops-workspace" data-workspace="bills">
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

      ${workspaceToolbar(tabs(FILTERS.map(filter => ({
        ...filter, href: "#/bills" + (filter.key ? "?status=" + filter.key : "")
      })), status), `<div class="search">
        ${icon("search")}
        <input class="input" type="search" id="bill-search" aria-label="Search sales register" placeholder="Search invoice or customer">
      </div><span class="muted" id="result-count" role="status"></span>`)}
      <div class="card" id="bill-results">
        <div class="table-wrap" ${bills.length ? "" : "hidden"}><table class="table" id="bill-table">
          <thead><tr>
            <th>Bill / invoice</th><th>Customer</th><th>Date</th>
            <th class="num">Total</th><th>Status</th><th class="actions">Actions</th>
          </tr></thead>
          <tbody>${bills.map(row).join("")}</tbody>
        </table></div>
        <div id="bill-empty" ${bills.length ? "hidden" : ""}>${emptyState("No bills in this view", "Change the filter or create a new bill.", "register")}</div>
      </div>
      <div class="sales-register-empty" id="bill-no-matches" hidden>No bills match your search. Try another invoice or customer.</div>
    </div>`);

  const search = root.querySelector("#bill-search");
  const results = root.querySelector("#bill-results");
  const tbody = results.querySelector("tbody");
  const count = root.querySelector("#result-count");
  const noMatches = root.querySelector("#bill-no-matches");
  function filterRows() {
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    for (const tr of tbody.rows) {
      tr.hidden = !`${tr.dataset.search} ${tr.textContent}`.toLowerCase().includes(term);
      if (!tr.hidden) visible++;
    }
    count.textContent = `${visible} bill${visible === 1 ? "" : "s"}`;
    noMatches.hidden = !tbody.rows.length || visible > 0;
  }
  search.oninput = filterRows;
  filterRows();

  const controller = new AbortController();
  const { signal } = controller;
  let refreshing = false;
  let rendered = bills.map(row).join("");
  const timer = setInterval(refreshRows, 15000);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  window.addEventListener("hashchange", () => controller.abort(), { signal });
  window.addEventListener("auth:expired", () => controller.abort(), { signal });
  window.addEventListener("focus", refreshRows, { signal });
  document.addEventListener("visibilitychange", refreshRows, { signal });

  async function refreshRows() {
    if (!results.isConnected || location.hash !== requestedHash) return controller.abort();
    if (document.hidden || refreshing || tbody.contains(document.activeElement)) return;
    refreshing = true;
    try {
      const { bills: next } = await get(endpoint, { signal });
      if (!results.isConnected || signal.aborted || tbody.contains(document.activeElement)) return;
      const markup = next.map(row).join("");
      if (markup === rendered) return;
      rendered = markup;
      tbody.innerHTML = markup;
      results.querySelector(".table-wrap").hidden = !next.length;
      results.querySelector("#bill-empty").hidden = Boolean(next.length);
      filterRows();
    } catch { /* Retain the current records during a connection interruption. */ }
    finally { refreshing = false; }
  }

  root.querySelector("#export-btn")?.addEventListener("click", async () => {
    try {
      await downloadCsv("/api/reports/export" + query, `sithee-register-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported as CSV");
    } catch (e) { toast(e.message, "err"); }
  });
}

function row(b) {
  const billUrl = "#/bills/" + encodeURIComponent(b.id);
  return `<tr data-id="${esc(b.id)}" data-search="${esc(b.id)}">
    <td><a class="sales-register-invoice" href="${billUrl}">${esc(b.invoiceNo || b.id)}</a>${!b.invoiceNo ? '<div class="tiny muted">Draft invoice</div>' : ""}</td>
    <td class="customer"><b>${esc(b.customerName)}</b></td>
    <td>${fmtDate(b.invoiceDate)}${b.postedAt && b.postedAt.slice(0, 10) !== b.invoiceDate ? `<div class="tiny muted">Posted ${fmtDate(b.postedAt)}</div>` : ''}</td>
    <td class="num strong">${money(b.total)}</td>
    <td>${statusPill(b.status)}${b.status !== 'preparing' && (b.irn || b.ewbNo || b.assessment?.einvRequired || b.assessment?.ewbRequired)
      ? `<div class="sales-register-documents">${b.irn || b.assessment?.einvRequired ? docChip('irn', b) : ''}${b.ewbNo || b.assessment?.ewbRequired ? docChip('ewb', b) : ''}</div>` : ''}</td>
    <td class="actions"><div class="btn-row"><a class="btn btn-sm" href="${billUrl}">${b.status === "awaiting" ? "Review bill" : "View bill"}</a><a class="btn btn-sm" href="#/invoice/${encodeURIComponent(b.id)}" target="_blank" rel="noopener">${icon('print')} ${b.status === 'posted' ? 'Print invoice' : 'Print draft'}</a></div></td>
  </tr>`;
}
