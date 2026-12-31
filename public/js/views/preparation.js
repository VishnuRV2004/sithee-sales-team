/* Bill preparation — bill preparation workspace. */

import { get, post } from "../api.js";
import { showRevisionDetails } from "../presentation.js";
import {
  esc, money, fmtDate, statusPill, icon, emptyState, toast, confirmDialog, setBusy
} from "../ui.js";

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const data = await get("/api/bills");
  if (location.hash !== requestedHash) return;
  const all = ctx.state.user.role === "l2" ? data.bills.filter(b => b.createdRole === "l2" && !b.registered) : data.bills;
  const preparing = all.filter(b => b.status === "preparing");
  const awaiting = all.filter(b => b.status === "awaiting");
  const posted = all.filter(b => b.status === "posted");
  const aiCount = all.filter(b => b.aiRevised).length;
  const showRevisions = showRevisionDetails(ctx.state.user.role);
  const billHref = id => ctx.state.user.role === "l2" ? `#/new-bill?id=${encodeURIComponent(id)}` : `#/bills/${encodeURIComponent(id)}`;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Bill preparation</div>
        <div class="page-sub">${showRevisions ? "Unregistered customer bills of ₹1,00,000 or more including GST can be regenerated, with a reason and reviewer." : "Prepare bills and submit them for review."}</div>
      </div>
      <div class="btn-row">
        <a class="btn" href="#/contacts">${icon("customers")} Contacts</a>
        <a class="btn btn-primary" href="#/new-bill">${icon("plus")} New bill</a>
      </div>
    </div>

    <div class="kpi-grid ops-metrics">
      <div class="kpi"><div class="kpi-label">In preparation</div><div class="kpi-value">${preparing.length}</div><div class="kpi-sub">editable drafts</div></div>
      <div class="kpi"><div class="kpi-label">Needs approval</div><div class="kpi-value">${awaiting.length}</div><div class="kpi-sub">${ctx.state.user.role === "l2" ? "approve in this workspace" : "with Main records"}</div></div>
      <div class="kpi"><div class="kpi-label">Posted</div><div class="kpi-value">${posted.length}</div><div class="kpi-sub">completed sales</div></div>
      ${showRevisions ? `<div class="kpi"><div class="kpi-label">AI-assisted</div><div class="kpi-value">${aiCount}</div><div class="kpi-sub">revised drafts</div></div>` : `<div class="kpi"><div class="kpi-label">Approved</div><div class="kpi-value">${all.filter(b => b.status === "approved").length}</div><div class="kpi-sub">ready for documents</div></div>`}
    </div>

    <div class="alert-strip" style="margin-bottom:14px">${icon("info")}<div><b>How the review marker works.</b> An unregistered bill above ₹${(ctx.state.meta?.thresholds?.review || 100000).toLocaleString("en-IN")} is flagged for review. The flag never changes which documents apply — IRN and e-way bill are assessed independently.</div></div>

    <div class="card">
      <div class="card-head">
        <div><div class="card-title">All bills from this workspace</div><div class="card-sub">Drafts, submissions and posted records</div></div>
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
        <thead><tr><th>Bill</th><th>Customer</th><th>Date</th>${showRevisions ? '<th class="num">Original invoice</th>' : ""}<th class="num">Invoice total</th>${showRevisions ? "<th>AI</th>" : ""}<th>Status</th><th></th></tr></thead>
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
              ${b.status === "preparing" ? `
                ${!b.activeRegenerationId ? `<a class="btn btn-sm" href="#/new-bill?id=${b.id}">Edit</a>` : ""}
                ${ctx.state.user.role === "l2" && b.canRegenerate ? `<button class="btn btn-sm btn-primary" data-regenerate="${b.id}">AI regenerate</button>` : ""}
                <button class="btn btn-sm" data-open="${b.id}">Open</button>
                <button class="btn btn-sm btn-primary" data-submit="${b.id}">${ctx.state.user.role === "l2" ? "Approve" : "Submit"}</button>` :
                `<button class="btn btn-sm" data-open="${b.id}">Open</button>`}
            </td>
          </tr>`).join("")}</tbody>
      </table></div>` : emptyState("No bills yet", "Create the first original bill to start the workflow.", "preparation")}
    </div>

    <p class="help-note mt-2">${showRevisions ? "Preview and apply regeneration here, review payment, approve the bill, generate any required e-way bill, then complete the sale. Original snapshots and revision history are retained." : "Submitted bills appear in the review queue for approval, documents and posting."}</p>`;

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
  root.querySelectorAll("tr[data-id]").forEach(tr => {
    tr.onclick = e => { if (!e.target.closest("button, a")) location.hash = billHref(tr.dataset.id); };
  });
  root.querySelectorAll("[data-open]").forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); location.hash = billHref(btn.dataset.open); };
  });
  root.querySelectorAll("[data-regenerate]").forEach(btn => {
    btn.onclick = event => { event.stopPropagation(); location.hash = `${billHref(btn.dataset.regenerate)}${ctx.state.user.role === "l2" ? "&" : "?"}regenerate=1`; };
  });
  root.querySelectorAll("[data-submit]").forEach(btn => {
    btn.onclick = async e => {
      e.stopPropagation();
      if (ctx.state.user.role === "l2") { location.hash = billHref(btn.dataset.submit); return; }
      const ok = await confirmDialog({
        title: "Submit for review?",
        message: "The bill will be locked for editing and sent to Main records.",
        confirmLabel: "Submit",
        detail: "You can still view it, but changes require Main records to return it."
      });
      if (!ok) return;
      setBusy(btn, true, "Submitting…");
      try {
        const res = await post(`/api/bills/${btn.dataset.submit}/submit`);
        toast("Submitted to Main records", "ok", res.bill.id);
        location.hash = "#/bills/" + res.bill.id;
      } catch (err) { toast(err.message, "err"); setBusy(btn, false); }
    };
  });
}
