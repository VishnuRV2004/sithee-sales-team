import { get, post } from "../api.js";
import { esc, money2, fmtDateTime, confirmDialog, toast } from "../ui.js";
import { historyForRole } from "../presentation.js";

const statusName = status => ({ preparing: "Draft", awaiting: "Needs approval", approved: "Approved", posted: "Completed" }[status] || status);
const select = (label, name, options) => `<label class="field"><span>${label}</span><select class="select" name="${name}"><option value="">All</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select></label>`;
const input = (label, name, type = "text") => `<label class="field"><span>${label}</span><input class="input" name="${name}" type="${type}" ${type === "number" ? 'min="0" step="0.01"' : ""}></label>`;
const snapshotView = snapshot => `<p>${esc(snapshot.customer_name)} · ${esc(snapshot.invoice_date)}</p><table class="billing-history-table"><thead><tr><th>Product / HSN</th><th>Qty</th><th>Rate</th><th>GST</th></tr></thead><tbody>${JSON.parse(snapshot.items).map(i => `<tr><td>${esc(i.description)}<small>${esc(i.hsn)} · ${esc(i.unit)}</small></td><td>${esc(i.qty)}</td><td>${money2(i.rate)}</td><td>${esc(i.gstRate)}%</td></tr>`).join("")}</tbody></table><p>Discount ${money2(snapshot.discount)} · Total ${money2(snapshot.total)}</p><p>${snapshot.payment_plan ? JSON.parse(snapshot.payment_plan).parts.map(p => `${esc(p.method.toUpperCase())} ${money2(p.amount)}`).join(" · ") : "Payment not selected"}</p>`;

export function createBillHistory(dialog, { states, supplierState, mode, role = "l2", mayReplace, onOpen, onChange }) {
  let bills = [], tab = "drafts", selected = null;
  const showRevisions = role === "l2";
  const canManage = b => b.createdRole === role && (role === "l1" || !b.registered);
  const $ = s => dialog.querySelector(s);
  dialog.innerHTML = `<div class="billing-history-header"><div><h2>Bill history</h2><p class="tiny muted">Saved drafts, completed sales and deleted records</p></div><button class="btn" data-close>Close</button></div>
    <div class="billing-history-tabs" role="tablist" aria-label="Bill records">${[["drafts", "Drafts"], ["all", "All bills"], ["deleted", "Deleted"]].map(([id, name]) => `<button class="btn" role="tab" data-tab="${id}" aria-selected="false">${name} <span data-count="${id}"></span></button>`).join("")}</div>
    <form class="billing-history-search" role="search"><label class="field"><span>Search bills</span><input class="input" name="q" type="search" placeholder="Bill number, customer, phone, product, HSN or e-way number"></label><button class="btn" type="button" data-reset>Reset filters</button></form>
    <details class="billing-history-filters"><summary>Filters</summary><div class="billing-history-filter-grid">
    ${select("Customer", "customer", [])}${select("Status", "status", ["preparing", "awaiting", "approved", "posted"].map(s => [s, statusName(s)]))}
    ${select("Payment method", "payment", [["none", "Not selected"], ...["cash", "card", "upi", "split", "credit"].map(s => [s, s.toUpperCase()])])}
    ${select("Date to search", "dateType", [["invoiceDate", "Invoice date"], ["createdAt", "Created date"], ["updatedAt", "Last updated"], ["deletedAt", "Deleted date"]])}
    ${input("From date", "from", "date")}${input("To date", "to", "date")}${input("Minimum total ₹", "min", "number")}${input("Maximum total ₹", "max", "number")}
    ${select("Place of supply", "state", Object.entries(states).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => [code, `${name} (${code})`]))}${select("Tax mode", "tax", [["intra", "CGST + SGST"], ["inter", "IGST"]])}
    ${select("E-way bill", "eway", [["required", "Required"], ["missing", "Required, not generated"], ["ACT", "Generated"], ["CNL", "Cancelled"], ["no", "Not required"]])}
    ${select("Discount", "discount", [["yes", "With discount"], ["no", "Without discount"]])}${showRevisions ? select("Bill version", "version", [["regenerated", "Regenerated"], ["original", "Original / manually edited"]]) : ""}
    ${select("Prepared by", "actor", [])}${select("GST rate", "gstRate", [0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28].map(n => [n, `${n}%`]))}${select("Payment state", "paymentState", [["review", "Needs review"], ["confirmed", "Confirmed allocation"], ["credit", "Credit balance remaining"]])}${select("Sort", "sort", [["newest", "Recently updated"], ["oldest", "Oldest updated"], ["date", "Invoice date"], ["high", "Highest total"], ["low", "Lowest total"]])}
    </div></details><div class="billing-history-result-head"><span data-results role="status"></span><span class="tiny muted">Select Edit to resume a saved draft</span></div>
    <div class="billing-history-table-wrap"><table class="billing-history-table"><thead><tr><th>Bill number / date</th><th>Customer</th><th>Status / payment</th><th class="num">Total</th><th>Actions</th></tr></thead><tbody data-rows></tbody></table></div>
    <section class="billing-history-detail" data-detail hidden></section>
    <dialog class="billing-payment-dialog" data-action-dialog aria-labelledby="history-action-title"><form data-action-form><div class="billing-section-head"><h2 id="history-action-title"></h2><button class="btn" type="button" data-action-close>Close</button></div><p data-action-message></p><label class="field mt-2" data-reason-field><span>Reason *</span><textarea class="textarea" name="reason" required minlength="5" maxlength="300" rows="2"></textarea></label><p class="form-error" data-action-error role="alert"></p><div class="billing-payment-footer"><span></span><button class="btn btn-primary" type="submit" data-confirm-action>Confirm</button></div></form></dialog>`;
  const value = name => dialog.querySelector(`[name="${name}"]`)?.value.trim() || "";
  $("[name=dateType]").value = "invoiceDate"; $("[name=sort]").value = "newest";
  let action = "";
  function paint() {
    const filterCount = [...dialog.querySelectorAll(".billing-history-filters input, .billing-history-filters select")].filter(el => el.value && !["dateType", "sort"].includes(el.name)).length;
    $(".billing-history-filters > summary").textContent = `Filters${filterCount ? ` (${filterCount})` : ""}`;
    dialog.querySelectorAll("[data-tab]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    for (const [name, count] of [["drafts", bills.filter(b => canManage(b) && !b.deletedAt && b.status === "preparing").length], ["all", bills.filter(b => !b.deletedAt).length], ["deleted", bills.filter(b => b.deletedAt).length]]) $(`[data-count="${name}"]`).textContent = count;
    const q = value("q").toLocaleLowerCase(), payment = value("payment"), eway = value("eway");
    const dateType = value("dateType") || "invoiceDate";
    let rows = bills.filter(b => {
      if (tab === "deleted" ? !b.deletedAt : b.deletedAt || (tab === "drafts" && (b.status !== "preparing" || !canManage(b)))) return false;
      const search = [b.id, b.invoiceNo, b.customerName, b.customerPhone, b.customerCity, b.ewbNo, b.deletedBy, b.deletionReason, ...b.items.flatMap(i => [i.description, i.hsn])].join(" ").toLocaleLowerCase();
      if (q && !q.split(/\s+/).every(word => search.includes(word))) return false;
      if (value("customer") && String(b.customerId) !== value("customer")) return false;
      if (value("status") && b.status !== value("status")) return false;
      if (value("actor") && b.createdBy !== value("actor")) return false;
      if (payment && (payment === "none" ? !!b.paymentPlan : b.paymentPlan?.method !== payment && !b.paymentPlan?.parts?.some(p => p.method === payment))) return false;
      if (value("gstRate") && !b.items.some(i => Number(i.gstRate) === Number(value("gstRate")))) return false;
      if (value("paymentState") === "review" && !b.paymentPlan?.needsReview || value("paymentState") === "confirmed" && (!b.paymentPlan || b.paymentPlan.needsReview) || value("paymentState") === "credit" && !(b.paymentPlan?.creditAmount > 0)) return false;
      const date = (b[dateType] || "").slice(0, 10);
      if (value("from") && date < value("from") || value("to") && date > value("to")) return false;
      if (value("min") && b.total < Number(value("min")) || value("max") && b.total > Number(value("max"))) return false;
      if (value("state") && b.placeOfSupply !== value("state")) return false;
      if (value("tax") && (String(b.placeOfSupply) === String(supplierState) ? "intra" : "inter") !== value("tax")) return false;
      if (eway === "required" && !b.assessment.ewbRequired || eway === "missing" && (!b.assessment.ewbRequired || b.ewbNo && b.ewbStatus === "ACT") || eway === "no" && b.assessment.ewbRequired || ["ACT", "CNL"].includes(eway) && b.ewbStatus !== eway) return false;
      if (value("discount") && (b.discount > 0 ? "yes" : "no") !== value("discount")) return false;
      if (value("version") && (b.aiRevised || b.activeRegenerationId ? "regenerated" : "original") !== value("version")) return false;
      return true;
    });
    const sort = value("sort");
    rows.sort((a, b) => sort === "high" ? b.total - a.total : sort === "low" ? a.total - b.total : sort === "oldest" ? a.updatedAt.localeCompare(b.updatedAt) : sort === "date" ? b.invoiceDate.localeCompare(a.invoiceDate) : b.updatedAt.localeCompare(a.updatedAt));
    $("[data-results]").textContent = `${rows.length} ${tab === "drafts" ? "saved draft" : "bill"}${rows.length === 1 ? "" : "s"} · ${money2(rows.reduce((sum, b) => sum + b.total, 0))}`;
    $("[data-rows]").innerHTML = rows.length ? rows.map(b => `<tr><td><b>${esc(b.invoiceNo || b.id)}</b>${b.invoiceNo ? `<small>${esc(b.id)}</small>` : ""}<small>${esc(b.invoiceDate)}</small></td><td>${esc(b.customerName)}<small>${esc(states[b.placeOfSupply] || b.placeOfSupply)}</small>${b.deletedAt ? `<small>Deleted ${fmtDateTime(b.deletedAt)} · ${esc(b.deletedBy)}</small>` : ""}</td><td><span class="billing-history-status">${b.deletedAt ? "Deleted" : statusName(b.status)}</span><small>${esc(b.paymentPlan?.method?.toUpperCase() || "Payment not selected")}${b.paymentPlan?.needsReview ? " · Review" : ""}</small></td><td class="num"><b>${money2(b.total)}</b>${b.discount ? `<small>Discount ${money2(b.discount)}</small>` : ""}</td><td><div class="btn-row">${b.deletedAt ? canManage(b) ? `<button class="btn btn-sm" data-action="restore" data-id="${esc(b.id)}">Restore</button>` : "" : `<button class="btn btn-sm" data-action="edit" data-id="${esc(b.id)}">${!canManage(b) || b.editBlockedReason ? "View" : "Edit"}</button>${canManage(b) && b.status === "approved" && b.canPost ? `<button class="btn btn-sm btn-primary" data-action="add-to-sales" data-id="${esc(b.id)}">Add to sales</button>` : ""}${canManage(b) && b.canDelete ? `<button class="btn btn-sm" data-action="delete" data-id="${esc(b.id)}">Delete</button>` : ""}${canManage(b) && b.ewbNo && b.ewbStatus === "ACT" ? `<button class="btn btn-sm" data-action="cancel" data-id="${esc(b.id)}">Cancel e-way</button>` : ""}`}<button class="btn btn-sm" data-action="record" data-id="${esc(b.id)}">Record</button></div></td></tr>`).join("") : `<tr><td colspan="5" class="billing-history-empty">${tab === "drafts" ? "No saved drafts match these filters. Use Save draft on the billing page to keep a bill here." : "No bills match these filters."}</td></tr>`;
  }
  async function refresh() {
    bills = (await get("/api/bills?deleted=all")).bills;
    const customerFilter = $("[name=customer]"), actorFilter = $("[name=actor]");
    const customerValue = customerFilter.value, actorValue = actorFilter.value;
    customerFilter.innerHTML = '<option value="">All</option>' + [...new Map(bills.map(b => [b.customerId, b.customerName]))].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join("");
    actorFilter.innerHTML = '<option value="">All</option>' + [...new Set(bills.map(b => b.createdBy))].sort().map(name => `<option>${esc(name)}</option>`).join("");
    customerFilter.value = customerValue; actorFilter.value = actorValue;
    paint();
  }
  async function mayLeave() {
    const child = $("[data-action-dialog]"), childOpen = child.open;
    if (childOpen) child.close();
    dialog.close();
    const allowed = await mayReplace();
    dialog.showModal(); if (childOpen) child.showModal();
    return allowed;
  }
  $("[data-close]").onclick = () => dialog.close();
  dialog.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { tab = b.dataset.tab; $("[data-detail]").hidden = true; paint(); });
  $("[data-reset]").onclick = () => { dialog.querySelectorAll(".billing-history-search input, .billing-history-filters input, .billing-history-filters select").forEach(el => el.value = ""); $("[name=dateType]").value = "invoiceDate"; $("[name=sort]").value = "newest"; paint(); };
  $(".billing-history-search").onsubmit = e => e.preventDefault();
  dialog.addEventListener("input", e => { if (e.target.closest(".billing-history-search, .billing-history-filters")) paint(); });
  dialog.addEventListener("change", e => { if (e.target.closest(".billing-history-filters")) paint(); });
  $("[data-rows]").onclick = async event => {
    const button = event.target.closest("[data-action]"); if (!button) return;
    const row = bills.find(b => b.id === button.dataset.id); if (!row) return;
    button.disabled = true;
    try {
      if (button.dataset.action === "record") {
        const [record, edits] = await Promise.all([get(`/api/bills/${row.id}`), (canManage(row) ? get(`/api/bills/${row.id}/versions`) : Promise.resolve({ versions: [] }))]);
        const box = $("[data-detail]"); box.hidden = false;
        box.innerHTML = `<h3>Bill number ${esc(row.invoiceNo || row.id)} · Record</h3>${row.deletedAt ? `<p>Deleted ${fmtDateTime(row.deletedAt)} by ${esc(row.deletedBy)} · ${esc(row.deletionReason)}</p>` : ""}${row.editBlockedReason ? `<p>${esc(row.editBlockedReason)}</p>` : ""}${record.bill.originalFile ? `<p><a class="btn" href="/api/bills/${encodeURIComponent(row.id)}/file" target="_blank" rel="noopener">View attachment</a></p>` : ""}${showRevisions && record.bill.originalBill ? `<details><summary>Original saved bill · ${money2(record.bill.originalBill.total)}</summary>${snapshotView(record.bill.originalBill)}</details>` : ""}${(showRevisions ? record.bill.regenerations : []).map(r => `<p>${r.discarded_at ? "Discarded" : "Accepted"} regeneration: ${money2(r.before.total)} → ${money2(r.target_total)} · ${esc(r.reason)} · ${esc(r.reviewer)}</p>`).join("")}<details><summary>Saved versions · ${edits.versions.length}</summary>${edits.versions.map(v => `<details><summary>${esc(v.action)} · ${fmtDateTime(v.createdAt)} · ${esc(v.actor)}${v.supersededAt ? " · Retained branch" : v.undoneAt ? " · Undone" : ""}</summary><div class="billing-history-snapshots">${[["Before", v.before], ["After", v.after]].map(([label, snapshot]) => `<div><b>${label}</b>${snapshotView(snapshot)}</div>`).join("")}</div></details>`).join("")}</details><details open><summary>Activity · ${historyForRole(record.history, role).length}</summary>${historyForRole(record.history, role).slice().reverse().map(h => `<p class="tiny">${fmtDateTime(h.created_at)} · ${esc(h.actor)} · ${esc(h.action)}${h.detail?.reason ? ` · Reason: ${esc(h.detail.reason)}` : ""}</p>`).join("")}</details>`;
        box.scrollIntoView({ block: "nearest" });
      } else if (button.dataset.action === "add-to-sales") {
        if (!await mayLeave()) return;
        const result = await post(`/api/bills/${row.id}/add-to-sales`, { expectedUpdatedAt: row.updatedAt });
        await onChange(result.bill); await refresh(); toast(result.message);
      } else if (button.dataset.action === "edit") {
        if (!await mayLeave()) return;
        let data = await get(`/api/bills/${row.id}`);
        if (canManage(row) && row.status !== "preparing" && !row.editBlockedReason) {
          dialog.close();
          const confirmed = await confirmDialog({ title: "Reopen this bill?", message: "The previous record will be retained. Review payment and approve the edited bill again before completing the sale.", confirmLabel: "Reopen for editing" });
          dialog.showModal();
          if (!confirmed) return;
          data = await post(`/api/bills/${row.id}/reopen`, { expectedUpdatedAt: data.bill.updatedAt });
        }
        dialog.close(); await onOpen(data.bill);
      } else {
        selected = row; action = button.dataset.action;
        const restore = action === "restore", cancel = action === "cancel";
        $("#history-action-title").textContent = restore ? "Restore bill" : cancel ? "Cancel e-way bill" : "Delete bill";
        $("[data-action-message]").textContent = `Bill number ${row.invoiceNo || row.id} · ${row.customerName}. ` + (restore ? "This bill will return to its previous status." : cancel ? `${mode === "sandbox" ? "Cancels the simulated document." : "Sends a cancellation request to the configured e-way API."} The document response will remain in the bill record.` : "This removes the bill from active lists and totals. Its contents, edits and deletion reason stay in Deleted, where it can be restored.");
        $("[data-reason-field]").hidden = restore;
        $("[name=reason]").required = !restore; $("[name=reason]").value = "";
        $("[data-action-error]").textContent = "";
        $("[data-confirm-action]").textContent = restore ? "Restore bill" : cancel ? "Cancel e-way bill" : "Delete bill";
        $("[data-action-dialog]").showModal();
      }
    } catch (error) { toast(error.message, "err"); } finally { button.disabled = false; }
  };
  $("[data-action-close]").onclick = () => $("[data-action-dialog]").close();
  $("[data-action-form]").onsubmit = async event => {
    event.preventDefault(); const button = $("[data-confirm-action]"); button.disabled = true;
    try {
      if (!await mayLeave()) return;
      const result = await post(`/api/bills/${selected.id}/${action === "cancel" ? "ewb/cancel" : action}`, { expectedUpdatedAt: selected.updatedAt, reason: value("reason") });
      await onChange(result.bill);
      $("[data-action-dialog]").close(); await refresh();
      toast(action === "delete" ? "Bill moved to Deleted" : action === "restore" ? "Bill restored" : "E-way bill cancelled");
    } catch (error) { $("[data-action-error]").textContent = error.message; } finally { button.disabled = false; }
  };
  return { async open(initialTab = "drafts") { tab = initialTab; await refresh(); if (!dialog.open) dialog.showModal(); $("[name=q]").focus(); } };
}
