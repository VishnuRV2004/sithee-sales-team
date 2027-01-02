/* Bill preparation — bill preparation workspace. */

import { get } from "../api.js";
import { continueIssuing } from "../billing-next-step.js";
import { openEwayGeneration } from "../eway-generation.js";
import { postPendingSale, savesSaleOnPrint } from "../invoice-completion.js";
import { showRevisionDetails } from "../presentation.js";
import { canEditFinishedBill, editFinishedBill } from "../reopen-bill.js";
import { setPreparationDestination } from "../regeneration.js";
import { prefixSearch } from "../list-search.js";
import {
  esc, money, money2, fmtDate, statusPill, icon, emptyState, confirmDialog, filterDisclosure, setBusy, toast
} from "../ui.js";

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const data = await get("/api/bills");
  if (location.hash !== requestedHash) return;
  const role = ctx.state.user.role;
  const all = role === "l2" ? data.bills.filter(b => b.createdRole === "l2") : data.bills;
  const bills = new Map(all.map(b => [b.id, b]));
  const pendingActions = new Set();
  const paymentSaved = bill => Boolean(bill.paymentPlan && !bill.paymentPlan.needsReview);
  const stats = () => {
    const listed = [...bills.values()];
    return {
      preparing: listed.filter(b => b.status === "preparing").length,
      confirmed: listed.filter(b => b.status !== "posted" && paymentSaved(b)).length,
      posted: listed.filter(b => b.status === "posted").length,
      revised: listed.filter(b => b.aiRevised).length,
      approved: listed.filter(b => b.status === "approved").length,
    };
  };
  const showRevisions = showRevisionDetails(role);
  const billHref = b => {
    const id = encodeURIComponent(b.id);
    if (role === "l2") return b.status === "posted" ? "#/invoice/" + id : "#/new-bill?id=" + id;
    return role === "l1" && b.createdRole === role && b.status === "preparing"
      ? "#/new-bill?id=" + id : "#/bills/" + id;
  };

  const actionMarkup = b => {
    const href = billHref(b);
    if (role !== "l2") return `<a class="btn btn-sm" data-bill-action href="${href}">Open bill</a>`;
    if (b.preparationOnly) return `<a class="btn btn-sm" data-bill-action href="${href}">Resume</a>
      <button type="button" class="btn btn-sm" data-prep-action="share">Share with Main records</button>`;
    if (b.status === "posted") return `<a class="btn btn-sm" data-bill-action href="${href}">View invoice</a>` +
      (canEditFinishedBill(b, role) ? `<button type="button" class="btn btn-sm" data-prep-action="reopen">Edit finished bill</button>` : "");
    if (!paymentSaved(b)) return `<a class="btn btn-sm btn-primary" data-bill-action href="${href}">Resume</a>`;
    const secondary = `<a class="btn btn-sm" data-bill-action href="${href}">${b.status === "preparing" ? "Resume" : "Open bill"}</a>`;
    if (["preparing", "awaiting"].includes(b.status)) {
      return secondary + `<button type="button" class="btn btn-sm btn-primary" data-prep-action="approve">Approve</button>`;
    }
    if (b.status !== "approved") return secondary;
    if (b.canGenerateIrn) return secondary + `<a class="btn btn-sm btn-primary" href="${href}&amp;preview=1">Continue to e-invoice</a>`;
    const needsEway = b.assessment.ewbRequired && b.canGenerateEwb;
    return secondary + (needsEway ? `<button type="button" class="btn btn-sm btn-primary" data-prep-action="eway">Generate e-way bill</button>` : "") +
      `<button type="button" class="btn btn-sm ${needsEway ? "" : "btn-primary"}" data-prep-action="post" ${b.canPost ? "" : 'disabled title="Complete the required GST documents before posting"'}>Post sale</button>`;
  };

  function rowMarkup(b) {
    return `
      <tr class="table-click" data-id="${esc(b.id)}" data-status="${esc(b.status)}" data-search="${esc([b.id, b.invoiceNo, b.draftInvoiceNo, b.customerName].filter(Boolean).join(" ").toLowerCase())}">
        <td><span class="record-name">${esc(b.draftInvoiceNo || b.invoiceNo || b.id)}</span>${b.invoiceNo || b.draftInvoiceNo ? `<small class="record-detail">${esc(b.id)}</small>` : ""}</td>
        <td class="customer"><b>${esc(b.customerName)}</b><small>${b.registered ? esc(b.customerGstin) : "Unregistered"}</small></td>
        <td>${fmtDate(b.invoiceDate)}</td>
        ${showRevisions ? `<td class="num">${money(b.sourceTotal)}</td>` : ""}
        <td class="num strong">${money(b.total)}</td>
        ${showRevisions ? `<td>${b.aiRevised ? '<span class="pill gold">Revised</span>' : '<span class="muted">—</span>'}</td>` : ""}
        <td>${b.preparationOnly ? '<span class="pill muted">Bill Preparation only</span>' : statusPill(b.status)}</td>
        <td class="actions"><div class="btn-row prep-row-actions">
          ${role === "l2" && b.status === "preparing" && b.canRegenerate ? `<a class="btn btn-sm" href="${billHref(b)}&amp;regenerate=1">AI regenerate</a>` : ""}
          ${actionMarkup(b)}
        </div></td>
      </tr>`;
  }

  const counts = stats();
  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Bill preparation</div>
        <div class="page-sub">${role === "l2" ? "Confirm payment in Billing, then approve and post the sale from this list." : "Open a bill to review its status and documents."}</div>
      </div>
      <div class="btn-row">
        <a class="btn" href="#/contacts">${icon("customers")} Contacts</a>
        <a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>
      </div>
    </div>

    <div class="kpi-grid ops-metrics">
      <div class="kpi"><div class="kpi-label">In preparation</div><div class="kpi-value" data-prep-count="preparing">${counts.preparing}</div><div class="kpi-sub">editable drafts</div></div>
      <div class="kpi"><div class="kpi-label">Payment confirmed</div><div class="kpi-value" data-prep-count="confirmed">${counts.confirmed}</div><div class="kpi-sub">unposted bills</div></div>
      <div class="kpi"><div class="kpi-label">Posted</div><div class="kpi-value" data-prep-count="posted">${counts.posted}</div><div class="kpi-sub">completed sales</div></div>
      ${showRevisions ? `<div class="kpi"><div class="kpi-label">AI-assisted</div><div class="kpi-value" data-prep-count="revised">${counts.revised}</div><div class="kpi-sub">revised drafts</div></div>` : `<div class="kpi"><div class="kpi-label">Approved</div><div class="kpi-value" data-prep-count="approved">${counts.approved}</div><div class="kpi-sub">ready for documents</div></div>`}
    </div>

    <div class="card">
      <div class="card-head">
        <div><div class="card-title">All bills from this workspace</div><div class="card-sub">Drafts and posted sales</div></div>
        <span class="pill muted" id="prep-count" role="status">${all.length} records</span>
      </div>
      <div class="card-pad ops-record-filters">
        <label class="field"><span>Search bills</span><input class="input" type="search" id="prep-search" placeholder="Bill number or customer"></label>
        ${filterDisclosure(`<label class="field"><span>Status</span><select class="select" id="prep-status">
          <option value="">All statuses</option><option value="preparing">In preparation</option><option value="awaiting">Awaiting review</option><option value="approved">Approved</option><option value="posted">Posted</option>
        </select></label>`)}
      </div>
      <p class="card-pad muted" id="prep-no-matches" hidden>No bills match your search and status.</p>
      ${all.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th scope="col">Bill number</th><th>Customer</th><th>Date</th>${showRevisions ? '<th class="num">Original invoice</th>' : ""}<th class="num">Invoice total</th>${showRevisions ? "<th>AI</th>" : ""}<th>Status</th><th class="actions">Actions</th></tr></thead>
        <tbody>${all.map(rowMarkup).join("")}</tbody>
      </table></div>` : emptyState("No bills yet", "Create the first original bill to start the workflow.", "preparation")}
    </div>`;

  const search = root.querySelector("#prep-search"), status = root.querySelector("#prep-status");
  const tbody = root.querySelector("tbody");
  function filterBills() {
    const matches = prefixSearch(search.value);
    let visible = 0;
    const rows = tbody?.rows || [];
    for (const row of rows) {
      row.hidden = (status.value && row.dataset.status !== status.value) || !matches(row.dataset.search);
      if (!row.hidden) visible++;
    }
    root.querySelector("#prep-count").textContent = `${visible} ${visible === 1 ? "record" : "records"}`;
    root.querySelector("#prep-no-matches").hidden = !rows.length || visible > 0;
  }
  search.oninput = status.onchange = filterBills;
  function updateBill(row, next) {
    if (!row.isConnected || location.hash !== requestedHash) return;
    const previous = bills.get(next.id);
    const updated = { ...previous, ...next };
    bills.set(next.id, updated);
    const template = document.createElement("template");
    template.innerHTML = `<table><tbody>${rowMarkup(updated)}</tbody></table>`;
    const replacement = template.content.querySelector("tr");
    row.replaceWith(replacement);
    if (status.value === previous.status && previous.status !== updated.status) status.value = updated.status;
    const nextCounts = stats();
    root.querySelectorAll("[data-prep-count]").forEach(el => { el.textContent = nextCounts[el.dataset.prepCount]; });
    filterBills();
    (replacement.querySelector("[data-prep-action]:enabled") || replacement.querySelector("[data-bill-action]")).focus({ preventScroll: true });
    ctx.refreshMeta?.();
  }

  tbody?.addEventListener("click", async event => {
    const row = event.target.closest("tr[data-id]");
    if (!row || !tbody.contains(row)) return;
    const button = event.target.closest("button[data-prep-action]");
    if (!button) {
      if (!event.target.closest("button, a")) location.hash = row.querySelector("[data-bill-action]").hash;
      return;
    }
    const bill = bills.get(row.dataset.id);
    const action = button.dataset.prepAction;
    const allowed = action === "share" ? bill.preparationOnly
      : action === "reopen" ? canEditFinishedBill(bill, role) : savesSaleOnPrint(bill, role);
    if (role !== "l2" || button.disabled || pendingActions.has(bill.id) || !allowed) return;
    pendingActions.add(bill.id);
    const busyLabel = { approve: "Approving…", eway: "Loading…", post: "Posting…", reopen: "Opening…", share: "Sharing…" };
    setBusy(button, true, busyLabel[action]);
    try {
      if (action === "share") {
        updateBill(row, await setPreparationDestination(bill, "main"));
        toast("Draft shared with Main records");
      } else if (action === "reopen") {
        if (await editFinishedBill(bill)) ctx.refreshMeta?.();
      } else if (action === "approve") {
        const next = await continueIssuing(bill, "Approved in Bill preparation");
        updateBill(row, next);
        toast("Bill approved", "ok", next.invoiceNo);
      } else if (action === "post") {
        const confirmed = await confirmDialog({
          title: "Post sale?",
          message: `Record ${money2(bill.total)} in the shared Sales Register.`,
          confirmLabel: "Post sale",
        });
        if (!confirmed || !row.isConnected) return;
        const next = await postPendingSale(bill, role);
        updateBill(row, next);
        toast("Sale posted", "ok", next.invoiceNo);
      } else {
        const { bill: fresh } = await get(`/api/bills/${encodeURIComponent(bill.id)}`);
        if (!row.isConnected) return;
        if (!fresh.canGenerateEwb || fresh.status !== "approved" || !paymentSaved(fresh)) {
          updateBill(row, fresh);
          return;
        }
        openEwayGeneration(fresh, ctx.state.meta?.transporter, next => updateBill(row, next));
      }
    } catch (error) {
      toast(error.message, "err");
      if (error.status === 409 && row.isConnected) {
        const { bill: fresh } = await get(`/api/bills/${encodeURIComponent(bill.id)}`).catch(() => ({}));
        if (fresh) updateBill(row, fresh);
      }
    } finally {
      pendingActions.delete(bill.id);
      if (button.isConnected) setBusy(button, false);
    }
  });
}
