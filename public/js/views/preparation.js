/* Bill preparation — bill preparation workspace. */

import { get } from "../api.js";
import { showRevisionDetails } from "../presentation.js";
import {
  esc, money, fmtDate, statusPill, icon, emptyState
} from "../ui.js";

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const data = await get("/api/bills");
  if (location.hash !== requestedHash) return;
  const role = ctx.state.user.role;
  const all = role === "l2" ? data.bills.filter(b => b.createdRole === "l2" && !b.registered) : data.bills;
  const preparing = all.filter(b => b.status === "preparing");
  const paymentConfirmed = all.filter(b => b.status !== "posted" && b.paymentPlan && !b.paymentPlan.needsReview);
  const posted = all.filter(b => b.status === "posted");
  const aiCount = all.filter(b => b.aiRevised).length;
  const showRevisions = showRevisionDetails(role);
  const billHref = b => {
    const id = encodeURIComponent(b.id);
    if (role === "l2") return b.status === "posted" ? "#/invoice/" + id : "#/new-bill?id=" + id;
    return role === "l1" && b.createdRole === role && b.status === "preparing"
      ? "#/new-bill?id=" + id : "#/bills/" + id;
  };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Bill preparation</div>
        <div class="page-sub">Open a draft, confirm payment and post it to the shared Sales Register.</div>
      </div>
      <div class="btn-row">
        <a class="btn" href="#/contacts">${icon("customers")} Contacts</a>
        <a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>
      </div>
    </div>

    <div class="kpi-grid ops-metrics">
      <div class="kpi"><div class="kpi-label">In preparation</div><div class="kpi-value">${preparing.length}</div><div class="kpi-sub">editable drafts</div></div>
      <div class="kpi"><div class="kpi-label">Payment confirmed</div><div class="kpi-value">${paymentConfirmed.length}</div><div class="kpi-sub">unposted bills</div></div>
      <div class="kpi"><div class="kpi-label">Posted</div><div class="kpi-value">${posted.length}</div><div class="kpi-sub">completed sales</div></div>
      ${showRevisions ? `<div class="kpi"><div class="kpi-label">AI-assisted</div><div class="kpi-value">${aiCount}</div><div class="kpi-sub">revised drafts</div></div>` : `<div class="kpi"><div class="kpi-label">Approved</div><div class="kpi-value">${all.filter(b => b.status === "approved").length}</div><div class="kpi-sub">ready for documents</div></div>`}
    </div>

    <div class="card">
      <div class="card-head">
        <div><div class="card-title">All bills from this workspace</div><div class="card-sub">Drafts and posted sales</div></div>
        <span class="pill muted" id="prep-count" role="status">${all.length} records</span>
      </div>
      <div class="card-pad ops-record-filters">
        <label class="field"><span>Search bills</span><input class="input" type="search" id="prep-search" placeholder="Bill number or customer"></label>
        <label class="field"><span>Status</span><select class="select" id="prep-status">
          <option value="">All statuses</option><option value="preparing">In preparation</option><option value="awaiting">Awaiting review</option><option value="approved">Approved</option><option value="posted">Posted</option>
        </select></label>
      </div>
      <p class="card-pad muted" id="prep-no-matches" hidden>No bills match your search and status.</p>
      ${all.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Bill</th><th>Customer</th><th>Date</th>${showRevisions ? '<th class="num">Original invoice</th>' : ""}<th class="num">Invoice total</th>${showRevisions ? "<th>AI</th>" : ""}<th>Status</th><th class="actions">Actions</th></tr></thead>
        <tbody>${all.map(b => `
          <tr class="table-click" data-id="${esc(b.id)}" data-status="${esc(b.status)}" data-search="${esc([b.id, b.invoiceNo, b.customerName].filter(Boolean).join(" ").toLowerCase())}">
            <td><span class="mono">${b.id}</span>${b.invoiceNo ? `<div class="tiny muted">${esc(b.invoiceNo)}</div>` : ""}</td>
            <td class="customer"><b>${esc(b.customerName)}</b><small>${b.registered ? esc(b.customerGstin) : "Unregistered"}</small></td>
            <td>${fmtDate(b.invoiceDate)}</td>
            ${showRevisions ? `<td class="num">${money(b.sourceTotal)}</td>` : ""}
            <td class="num strong">${money(b.total)}</td>
            ${showRevisions ? `<td>${b.aiRevised ? '<span class="pill gold">Revised</span>' : '<span class="muted">—</span>'}</td>` : ""}
            <td>${statusPill(b.status)}</td>
            <td class="actions">
              ${role === "l2" && b.status === "preparing" && b.canRegenerate ? `<a class="btn btn-sm" href="${billHref(b)}&regenerate=1">AI regenerate</a>` : ""}
              <a class="btn btn-sm ${b.status === "posted" ? "" : "btn-primary"}" data-bill-action href="${billHref(b)}">${role === "l2" ? b.status === "posted" ? "View invoice" : "Continue billing" : "Open bill"}</a>
            </td>
          </tr>`).join("")}</tbody>
      </table></div>` : emptyState("No bills yet", "Create the first original bill to start the workflow.", "preparation")}
    </div>`;

  const search = root.querySelector("#prep-search"), status = root.querySelector("#prep-status");
  const rows = [...root.querySelectorAll("tr[data-id]")];
  function filterBills() {
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    for (const row of rows) {
      row.hidden = (status.value && row.dataset.status !== status.value) || !row.dataset.search.includes(term);
      if (!row.hidden) visible++;
    }
    root.querySelector("#prep-count").textContent = `${visible} ${visible === 1 ? "record" : "records"}`;
    root.querySelector("#prep-no-matches").hidden = !rows.length || visible > 0;
  }
  search.oninput = status.onchange = filterBills;
  rows.forEach(row => {
    row.onclick = event => {
      if (!event.target.closest("button, a")) location.hash = row.querySelector("[data-bill-action]").hash;
    };
  });
}
