/* Sales register with status filters, search and CSV export. */

import { get, downloadCsv, salesChangeKey } from "../api.js";
import { canContinueIssuing, continuesToDocuments, continueIssuing } from "../billing-next-step.js";
import { renderWorkspace, tabs } from "../operations-ui.js";
import { canEditFinishedBill, editFinishedBill } from "../reopen-bill.js";
import { prefixSearch } from "../list-search.js";
import {
  esc, money, fmtDate, statusPill, icon, emptyState, filterDisclosure, toast, docChip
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

  const role = ctx.state.user.role;
  const activeFilter = status && FILTERS.find(filter => filter.key === status);
  const renderRow = bill => row(bill, role);
  const registerBills = bills => bills.filter(bill => !bill.preparationOnly);
  const listedBills = registerBills(bills);
  let rendered = listedBills.map(renderRow).join("");
  let currentBills = new Map(listedBills.map(bill => [bill.id, bill]));

  renderWorkspace(root, `<div class="sales-register ops-workspace" data-workspace="bills">
      <header class="page-head">
        <h1 class="page-title">${status === "awaiting" ? "Review queue" : "Sales register"}</h1>
        <div class="btn-row">
          ${role !== "l2" ? `<button class="btn" id="export-btn">${icon("download")} Export CSV</button>` : ""}
          ${["l1", "l2", "admin"].includes(role) ? `<a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>` : ""}
        </div>
      </header>

      <div class="card" id="bill-results">
        <div class="sales-register-toolbar">
          <div class="search">
            ${icon("search")}
            <input class="input" type="search" id="bill-search" aria-label="Search sales register" placeholder="Search invoice or customer">
          </div>
          ${filterDisclosure(tabs(FILTERS.map(filter => ({
            ...filter, href: "#/bills" + (filter.key ? "?status=" + filter.key : "")
          })), status))}
          <div class="sales-register-results">
            ${activeFilter ? `<span class="sales-register-filter-value">${esc(activeFilter.label)}</span>` : ""}
            <span id="result-count" role="status"></span>
          </div>
        </div>
        <div class="table-wrap" ${listedBills.length ? "" : "hidden"}><table class="table" id="bill-table" role="table" aria-label="Sales register bills">
          <colgroup><col class="register-col-invoice"><col class="register-col-customer"><col class="register-col-date">
            <col class="register-col-total"><col class="register-col-status"><col class="register-col-actions"></colgroup>
          <thead role="rowgroup"><tr role="row">
            <th scope="col">Bill number</th><th scope="col">Customer</th><th scope="col">Invoice date</th>
            <th scope="col" class="num">Total</th><th scope="col">Status</th><th scope="col" class="actions">Actions</th>
          </tr></thead>
          <tbody role="rowgroup">${rendered}</tbody>
        </table></div>
        <div id="bill-empty" ${listedBills.length ? "hidden" : ""}>${emptyState("No bills in this view", "Change the filter or create a new bill.", "register")}</div>
        <p class="sales-register-empty" id="bill-no-matches" hidden>No bills match your search. Try another invoice or customer.</p>
      </div>
    </div>`);

  const search = root.querySelector("#bill-search");
  const results = root.querySelector("#bill-results");
  const tbody = results.querySelector("tbody");
  const count = root.querySelector("#result-count");
  const noMatches = root.querySelector("#bill-no-matches");
  function filterRows() {
    const matches = prefixSearch(search.value);
    let visible = 0;
    for (const tr of tbody.rows) {
      tr.hidden = !matches(tr.dataset.search, tr.textContent);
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
  let liveRefreshPending = false;
  const timer = setInterval(refreshRows, 15000);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  window.addEventListener("hashchange", () => controller.abort(), { signal });
  window.addEventListener("auth:expired", () => controller.abort(), { signal });
  window.addEventListener("focus", refreshRows, { signal });
  document.addEventListener("visibilitychange", refreshRows, { signal });
  window.addEventListener("storage", event => {
    if (event.key !== salesChangeKey) return;
    liveRefreshPending = true;
    refreshRows();
  }, { signal });
  tbody.addEventListener?.("focusout", () => {
    if (liveRefreshPending) queueMicrotask(refreshRows);
  }, { signal });

  async function refreshRows() {
    if (!results.isConnected || location.hash !== requestedHash) return controller.abort();
    if ((document.hidden && !liveRefreshPending) || refreshing || tbody.contains(document.activeElement)) return;
    refreshing = true;
    liveRefreshPending = false;
    try {
      const { bills: refreshed } = await get(endpoint, { signal });
      const next = registerBills(refreshed);
      if (!results.isConnected || signal.aborted || tbody.contains(document.activeElement)) return;
      const markup = next.map(renderRow).join("");
      currentBills = new Map(next.map(bill => [bill.id, bill]));
      if (markup === rendered) return;
      rendered = markup;
      tbody.innerHTML = markup;
      results.querySelector(".table-wrap").hidden = !next.length;
      results.querySelector("#bill-empty").hidden = Boolean(next.length);
      filterRows();
    } catch { /* Retain the current records during a connection interruption. */ }
    finally {
      refreshing = false;
      if (liveRefreshPending) refreshRows();
    }
  }

  root.querySelector("#bill-table")?.addEventListener("click", async event => {
    const button = event.target.closest("button[data-bill-actions], button[data-download-document], button[data-continue-issuing], button[data-edit-finished]");
    if (!button || button.disabled) return;
    const row = button.closest("tr");
    const bill = currentBills.get(row.dataset.id);
    if (!bill) return;
    if (button.hasAttribute("data-bill-actions")) {
      row.querySelector("dialog").showModal();
      return;
    }
    button.disabled = true;
    try {
      if (button.dataset.downloadDocument) {
        const { downloadBillDocument } = await import("../bill-document-download.js");
        await downloadBillDocument(bill.id, button.dataset.downloadDocument, ctx.state);
      } else if (button.hasAttribute("data-edit-finished")) {
        if (canEditFinishedBill(bill, role) && await editFinishedBill(bill)) ctx.refreshMeta?.();
      } else {
        const next = await continueIssuing(bill);
        if (location.hash === requestedHash) {
          location.hash = "#/bills/" + encodeURIComponent(next.id) + (continuesToDocuments(next) ? "?tab=documents" : "");
        }
        ctx.refreshMeta?.();
      }
    } catch (error) {
      toast(error.message, "err");
    } finally {
      button.disabled = false;
    }
  });

  root.querySelector("#export-btn")?.addEventListener("click", async () => {
    try {
      await downloadCsv("/api/reports/export" + query, `sithee-register-${new Date().toISOString().slice(0, 10)}.csv`);
      toast("Register exported as CSV");
    } catch (e) { toast(e.message, "err"); }
  });
}

function row(b, role) {
  const billId = encodeURIComponent(b.id);
  const billUrl = "#/bills/" + billId;
  const invoiceNumber = esc(b.draftInvoiceNo || b.invoiceNo || b.id);
  const ownDraft = ["l1", "l2"].includes(role) && b.createdRole === role &&
    ["preparing", "awaiting"].includes(b.status);
  const documentsNext = continuesToDocuments(b);
  const nextStep = canContinueIssuing(b, role)
    ? `<button type="button" class="btn btn-primary" data-continue-issuing>Continue to ${documentsNext ? "documents" : "posting"}</button>`
    : role === "l1" && b.status === "approved" && !b.canPost && documentsNext
      ? `<a class="btn btn-primary" href="${billUrl}?tab=documents">${b.canGenerateIrn ? "Generate e-invoice" : "Continue to documents"}</a>`
      : ownDraft ? `<a class="btn" href="#/new-bill?id=${billId}">Resume</a>` : "";
  const viewBill = `<a class="btn" href="${billUrl}">View bill</a>`;
  const documents = b.status === "preparing" ? "" :
    (b.irn || b.assessment?.einvRequired ? docChip("irn", b) : "") +
    (b.ewbNo || b.assessment?.ewbRequired ? docChip("ewb", b) : "");
    // Bill preparation keeps the original total; Main records the reduced one.
  const shownTotal = role === "l2" && b.sourceTotal && b.sourceTotal !== b.total ? b.sourceTotal : b.total;
  const paidSale = role === "l2" && shownTotal !== b.total;
  const postedDate = b.postedAt?.slice(0, 10);
  return `<tr data-id="${esc(b.id)}" data-search="${esc(b.id)}" role="row">
    <td role="cell" class="register-invoice-cell">
      <a class="sales-register-invoice" href="${billUrl}">${invoiceNumber}</a>
      ${!b.invoiceNo ? `<small class="record-detail">${paidSale ? "Paid · awaiting post" : "Draft invoice"}</small>` : ""}
    </td>
    <td role="cell" class="customer register-customer-cell"><b class="record-name">${esc(b.customerName)}</b></td>
    <td role="cell" class="register-date-cell">
      <time datetime="${esc(b.invoiceDate)}">${fmtDate(b.invoiceDate)}</time>
      ${postedDate && postedDate !== b.invoiceDate ? `<small class="record-detail">Posted ${fmtDate(postedDate)}</small>` : ""}
    </td>
    <td role="cell" class="num record-value register-total-cell">${money(shownTotal)}</td>
    <td role="cell" class="register-status-cell">
      ${statusPill(b.status)}
      ${documents ? `<div class="sales-register-documents">${documents}</div>` : ""}
    </td>
    <td role="cell" class="actions register-action-cell">
      <div class="sales-register-row-actions">
        ${nextStep || viewBill}
        ${canEditFinishedBill(b, role) ? `<button type="button" class="btn" data-edit-finished>Edit finished bill</button>` : ""}
        <button type="button" class="btn" data-bill-actions aria-haspopup="dialog" aria-label="More actions for ${invoiceNumber}">More</button>
      </div>
      ${invoiceActions(b, billId, invoiceNumber, nextStep ? viewBill : "")}
    </td>
  </tr>`;
}

function invoiceActions(b, billId, invoiceNumber, viewBill) {
  return `<dialog class="sales-register-actions-dialog" aria-label="Invoice actions for ${invoiceNumber}">
    <div class="sales-register-dialog-heading">
      <div><h2>Invoice actions</h2><p class="record-detail">${invoiceNumber} · ${esc(b.customerName)}</p></div>
      <form method="dialog"><button class="btn" type="submit" aria-label="Close invoice actions">${icon("x")}</button></form>
    </div>
    <div class="sales-register-dialog-actions">
      ${viewBill}
      ${b.irn && b.irnStatus === "ACT" && b.hasSignedQr
        ? `<button type="button" class="btn" data-download-document="irn">${icon("download")} Download e-invoice</button>`
        : b.status === "posted" ? `<button type="button" class="btn" data-download-document="invoice">${icon("download")} Download invoice PDF</button>` : ""}
      ${b.ewbNo ? `<button type="button" class="btn" data-download-document="ewb">${icon("download")} Download e-way bill</button>` : ""}
      <a class="btn" href="#/invoice/${billId}" target="_blank" rel="noopener">${icon("print")} ${b.status === "posted" ? "Print invoice" : "Print draft"}</a>
    </div>
  </dialog>`;
}
