/* Role-aware single-page billing desk. Existing authenticated billing APIs remain authoritative. */
import { get, post, put } from "../api.js";
import { calculateBill } from "../billing-calculations.js";
import { esc, icon, money, money2, todayISO, statusPill, fmtDateTime, stateOptions, toast, confirmDialog } from "../ui.js";
import * as invoice from "./invoice.js";
import { savesSaleOnPrint, missingInvoiceDocuments, postPendingSale } from "../invoice-completion.js";
import { printDocument } from "../print-document.js";
import { createBillHistory } from "./billing-history.js";
import { revisionPriceTable } from "../regeneration.js";
import { mountValueSplit } from "./value-split.js";

const printShortcut = '<kbd class="billing-print-shortcut" aria-hidden="true">Ctrl+P</kbd>';

export async function render(root, ctx) {
  const meta = await get("/api/meta");
  const isLogin1 = ctx.state.user.role === "l1";
  const isLogin2 = ctx.state.user.role === "l2";
  const allowedCustomers = rows => isLogin2 ? rows.filter(c => !c.gstin && !c.is_registered) : rows;
  let customers = allowedCustomers(meta.customers);
  const products = meta.products;
  const company = meta.company;
  let bill = null, history = [], items = [], dirty = false, busy = false, fileData = null, readingFile = false;
  let customerEditorId = null, proposal = null;
  let paymentDirty = false;
  let paymentPlan = null, paymentChoice = "", productMatches = [], productIndex = 0;
  let messageTimer;
  const $ = selector => root.querySelector(selector);
  const field = (label, id, type = "text", value = "", extra = "") => `<label class="field"><span>${label}</span><input class="input" id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`;

  const undoPaymentButton = '<button class="btn btn-outline-danger" type="button" data-undo-payment data-work hidden>Undo payment</button>';
  root.innerHTML = `<section class="billing-desk${isLogin1 ? " billing-desk-main" : ""}">
    <header class="billing-heading"><div class="billing-title"><h1>Billing</h1><div id="billing-identity" class="tiny muted"></div></div>
      <div class="billing-header-actions"><span class="billing-mode">${esc(meta.gstMode === "sandbox" ? "Sandbox" : "Live")}</span><span class="billing-header-date">${esc(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Calcutta", weekday: "short", day: "2-digit", month: "short", year: "numeric" }).format(new Date()))}</span><div class="btn-row"><button class="btn btn-sm" id="billing-recent">History</button><button class="btn btn-sm" id="billing-new">${icon("plus")} New bill</button><a class="btn btn-sm btn-outline-danger billing-action-icon" href="#/bills" aria-label="Exit billing" title="Exit billing">${icon("power")}</a></div></div></header>
    <dialog id="billing-list" class="billing-history-dialog" aria-label="Bill history"></dialog>
    <div id="billing-message" class="billing-message" role="status" aria-live="polite"></div>
    <div class="billing-layout"><div class="billing-main">
      <form id="billing-form">
        <section class="billing-customer-bar"><div class="billing-meta-grid"><label class="field billing-customer"><span>Customer</span><select class="select" id="billing-customer" required></select></label>
            <button type="button" class="btn" id="billing-add-customer" title="Add customer" aria-label="Add customer">${icon("plus")}</button><button type="button" class="btn" id="billing-view-customer" title="View customer details" aria-label="View customer details">${icon("eye")}</button>
            ${field("Date", "billing-date", "date", todayISO(), `max="${todayISO()}" required aria-describedby="billing-date-hint"`)}
          </div>
          <p id="billing-date-hint" class="sr-only"></p>
          <div class="billing-number-row">
            ${field("Bill number", "billing-invoice-number", "text", "", 'placeholder="Assign automatically" maxlength="16" autocomplete="off" spellcheck="false" aria-describedby="billing-invoice-number-hint"')}
            <p class="tiny muted" id="billing-invoice-number-hint"></p>
          </div>
        </section>
        <fieldset id="billing-fields" class="billing-fieldset">
        <section class="billing-items"><div class="billing-section-head"><h2>Bill items <span id="billing-line-count" class="tiny muted"></span></h2><button class="btn btn-sm" type="button" id="billing-clear-cart">Clear cart</button></div>
          <div class="billing-table-scroll"><table class="billing-item-table"><thead><tr><th>#</th><th>Product / description</th><th>Qty</th><th>Rate ₹</th><th>GST %</th><th class="num">Total ₹</th></tr></thead><tbody id="billing-lines"></tbody></table></div>
          <div class="billing-lines-footer"><div class="billing-product-search"><input class="input" id="billing-product-search" role="combobox" aria-label="Search products" aria-keyshortcuts="/" aria-autocomplete="list" aria-controls="billing-product-results" aria-expanded="false" autocomplete="off" placeholder="Search products"><kbd class="billing-search-key" aria-hidden="true">/</kbd><div id="billing-product-results" role="listbox" aria-label="Matching products" hidden></div></div><label class="billing-discount">Discount ₹ <input class="input num" id="billing-discount" type="number" min="0" step="0.01" value="0"></label></div>
        </section>
      </fieldset></form>
      <section id="billing-revision" hidden></section>
    </div>
    <aside class="billing-summary" aria-label="Bill summary"><div class="billing-section-head"><h2>Bill summary</h2><span id="billing-save-state" class="tiny muted"></span>${isLogin1 ? '<button class="btn btn-sm" id="billing-save" data-work>Save draft</button>' : ''}</div>
      <div class="billing-summary-content"><div id="billing-totals"></div><div id="billing-assessment" class="billing-assessment"></div>
      <section id="billing-payment-panel"><h3>Payment</h3><div id="billing-payment-status"></div></section>
      <section id="billing-documents"><h3>Documents</h3><div id="billing-document-status" class="tiny muted"></div></section>
      </div>
      <div class="billing-summary-footer"><button class="btn btn-primary" id="billing-payment-open" data-work>Payment</button>${undoPaymentButton}${isLogin2 ? '<button class="btn btn-primary" type="button" id="billing-post-sale" data-work hidden>Post sale</button>' : ""}</div>
    </aside>
    ${isLogin1 ? '' : `<footer class="billing-action-bar" aria-label="Billing actions"><div class="billing-tool-actions"><button class="btn" id="billing-print" type="button" aria-keyshortcuts="Control+P Meta+P" data-work>${icon("print")} ${isLogin2 ? "Print preview" : "Print"} ${printShortcut}</button>${isLogin2 ? `<button class="btn" id="billing-print-original" type="button" data-work hidden>${icon("print")} Print original</button>` : ""}${isLogin2 ? `<button class="btn billing-regenerate" id="billing-regenerate" data-work>AI regenerate</button><button class="btn btn-outline-danger" id="billing-discard" data-work hidden>Undo revision</button>` : ""}</div>
      <div class="billing-primary-actions"><button class="btn" id="billing-save" data-work>Save draft</button></div>
    </footer>`}</div>
    <section id="billing-extras" class="billing-overlay" aria-label="Notes and attachment" hidden><div class="billing-section-head"><b>Notes / file</b><button type="button" class="btn" data-close-extras>Close</button></div><label class="field"><span>Notes</span><textarea class="textarea" id="billing-notes" rows="2" maxlength="300"></textarea></label><label class="field"><span>Attachment</span><input class="input" id="billing-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp"><span class="tiny muted" id="billing-file-name">PDF / image · up to 4 MB</span></label></section>
    <section id="billing-customer-editor" class="billing-overlay" aria-label="Customer details" hidden></section>
    <dialog id="billing-print-area" class="billing-print-dialog" aria-labelledby="billing-preview-title"><div class="billing-preview-toolbar no-print"><div class="billing-section-head"><h2 id="billing-preview-title">Print preview</h2><button class="btn" id="billing-preview-close" type="button">Close preview</button></div><p id="billing-preview-status" class="tiny muted"></p><div class="billing-preview-actions">${!isLogin2 ? `<button class="btn" id="billing-irn" data-work>${icon("shield")} Generate e-invoice</button>` : ""}<button class="btn" id="billing-eway" data-work>${icon("truck")} Generate e-way</button>${undoPaymentButton}<button class="btn btn-primary" id="billing-preview-print" type="button" aria-keyshortcuts="Control+P Meta+P" data-work>${icon("print")} Print / Save PDF ${printShortcut}</button></div><p id="billing-preview-error" class="form-error" role="alert" hidden></p></div><div id="billing-print-content"></div></dialog>
    <dialog id="billing-payment-dialog" class="billing-payment-dialog" aria-labelledby="billing-payment-title"><div class="billing-section-head"><h2 id="billing-payment-title">Payment</h2><button class="btn" id="billing-payment-close" aria-label="Close payment">${icon("x")}</button></div><div class="billing-payment-total"><span>Bill total</span><b id="billing-payment-total"></b></div>
      <div class="billing-payment-choices">${["cash", "card", "upi", "split", "credit"].map(method => `<button class="btn" type="button" data-payment-choice="${method}" aria-pressed="false">${method === "upi" ? "UPI" : method[0].toUpperCase() + method.slice(1)}</button>`).join("")}</div><div id="billing-payment-entry" hidden></div><div id="billing-payment-error" role="alert"></div><div class="billing-payment-footer"><span class="tiny muted">Payment allocation</span><button class="btn btn-primary" id="billing-payment-confirm" disabled>Confirm payment</button></div>
    </dialog>
    ${!isLogin2 ? `<dialog id="billing-irn-dialog" class="billing-payment-dialog" aria-labelledby="billing-irn-title"><div class="billing-section-head"><h2 id="billing-irn-title">E-invoice</h2><button class="btn" type="button" id="billing-irn-close" aria-label="Close e-invoice">${icon("x")}</button></div><div id="billing-irn-details"></div><p id="billing-irn-progress" role="status" hidden>Generating e-invoice…</p><div id="billing-irn-result" hidden></div><p id="billing-irn-error" class="form-error" role="alert" hidden></p><div class="billing-payment-footer"><span class="tiny muted">${meta.gstMode === "sandbox" ? "Sandbox: simulated IRN" : "Uses the e-invoice API configured in Settings"}</span><button class="btn" type="button" id="billing-irn-retry" hidden>Retry generation</button></div></dialog>` : ""}
    <dialog id="billing-eway-dialog" class="billing-payment-dialog" aria-labelledby="billing-eway-title"><div class="billing-section-head"><h2 id="billing-eway-title">E-way bill</h2><button class="btn" type="button" id="billing-eway-close" aria-label="Close e-way bill">${icon("x")}</button></div><div id="billing-eway-details"></div><form id="billing-eway-form"><div class="billing-eway-grid">
      ${field("Transporter name *", "bew-name", "text", "", 'required minlength="3" maxlength="60"')}${field("Transporter GSTIN", "bew-gstin", "text", "", 'maxlength="15"')}
      ${field("Vehicle number *", "bew-vehicle", "text", "", 'required minlength="5" maxlength="15"')}${field("Distance km *", "bew-distance", "number", "", 'required min="1" max="5000" step="1"')}
      <label class="field"><span>Transport mode</span><select class="select" id="bew-mode"><option value="1">Road</option><option value="2">Rail</option><option value="3">Air</option><option value="4">Ship</option></select></label>
      ${field("Transport document no.", "bew-document", "text", "", 'maxlength="20"')}${field("Transport document date", "bew-date", "date")}
      </div><p class="tiny muted mt-2">${meta.gstMode === "sandbox" ? "Sandbox: generates a simulated e-way bill" : "Uses the e-way API configured in Settings"}</p><div id="billing-eway-error" class="form-error" role="alert" hidden></div><div class="billing-payment-footer"><span class="tiny muted">Payment must be confirmed before generation</span><button class="btn btn-primary" id="billing-eway-confirm" type="submit">Generate e-way bill</button></div></form><div id="billing-eway-result" hidden></div></dialog>
  </section>`;

  const ownBill = () => !bill || bill.createdRole === ctx.state.user.role && (!isLogin2 || !bill.customerGstin);
  const canAllocatePayment = () => ownBill() && !bill?.deletedAt && bill?.status !== "posted";
  const registeredBuyer = () => !!(readOnly() ? bill?.customerGstin : selectedCustomer()?.gstin);
  const irnRequired = () => readOnly() ? bill.assessment.einvRequired : registeredBuyer() && company.turnoverOver5Cr !== false;
  const readOnly = () => !!bill && (!ownBill() || bill.status !== "preparing" || !!bill.deletedAt || !!bill.editBlockedReason);
  const canEditBillNumber = () => (isLogin1 || isLogin2) && !readOnly() &&
    (!bill?.invoiceNo || (isLogin2 && bill.canRenumber));
  const selectedCustomer = () => customers.find(c => c.id === Number($("#billing-customer").value)) || (bill && Number($("#billing-customer").value) === bill.customerId ? { id: bill.customerId, name: bill.customerName, gstin: bill.customerGstin, state_code: bill.customerState, billing_address: bill.customerAddress } : null);
  const pos = () => readOnly() ? bill.placeOfSupply : selectedCustomer()?.gstin?.slice(0, 2) || selectedCustomer()?.state_code || company.stateCode;
  const totals = () => readOnly() ? {
    subtotal: bill.subtotal, discount: bill.discount, taxable: bill.taxable, cgst: bill.cgst, sgst: bill.sgst,
    igst: bill.igst, total: bill.total, roundOff: bill.roundOff, intra: String(company.stateCode) === String(bill.placeOfSupply),
    lines: bill.items.map(i => ({ amount: i.amount }))
  } : calculateBill(items, $("#billing-discount").value, company.stateCode, pos());
  function ewayAssessment() {
    const threshold = String(company.stateCode) === "33" && String(pos()) === "33" ? meta.thresholds.ewbTamilNadu || 100000 : meta.thresholds.ewb || 50000;
    const t = totals(), value = t.taxable + t.cgst + t.sgst + t.igst;
    return { threshold, value, required: readOnly() ? bill.assessment.ewbRequired : value > threshold };
  }
  function message(text, error = false) {
    clearTimeout(messageTimer);
    const display = $("#billing-message");
    display.textContent = text;
    display.classList.toggle("error", error);
    const previewError = $("#billing-preview-error");
    previewError.textContent = error ? text : "";
    previewError.hidden = !error;
    if (text && !error) messageTimer = setTimeout(() => { display.textContent = ""; }, 3000);
  }
  function refreshButtons() {
    $("#billing-fields").disabled = busy || readOnly();
    for (const id of ["billing-customer", "billing-date", "billing-add-customer"]) $("#" + id).disabled = busy || readOnly();
    $("#billing-date").readOnly = !!bill?.postedAt;
    $("#billing-invoice-number").readOnly = busy || !canEditBillNumber();
    $("#billing-view-customer").disabled = busy || !selectedCustomer();
    root.querySelectorAll("#billing-customer-editor input, #billing-customer-editor select, #billing-customer-editor button").forEach(control => { control.disabled = busy; });
    root.querySelectorAll("[data-work]").forEach(button => { button.disabled = busy; });
    $("#billing-save").disabled = busy || readOnly();
    $("#billing-clear-cart").disabled = busy || readOnly() || !items.length;
    const autoSale = bill && savesSaleOnPrint(bill, ctx.state.user.role), missing = bill ? missingInvoiceDocuments(bill) : [];
    $("#billing-preview-print").disabled = busy || autoSale && missing.length > 0;
    $("#billing-preview-print").title = autoSale ? missing.length ? `Generate ${missing.join(" and ")} first` : "Saves the sale before opening the browser print dialog" : "Print or save this document";
    $("#billing-eway").hidden = !bill?.ewbNo && !ewayAssessment().required;
    $("#billing-eway").innerHTML = `${icon("truck")} ${bill?.ewbActive || bill?.status === "posted" && bill?.ewbNo ? "View e-way" : "Generate e-way"}`;
    $("#billing-eway").disabled = busy || (!bill?.ewbNo && (!ownBill() || !items.length || !selectedCustomer() || !ewayAssessment().required || bill?.status === "posted"));
    if (isLogin2) {
      const registered = registeredBuyer();
      $("#billing-regenerate").disabled = busy || readOnly() || registered || totals().total < 100000 || (bill && bill.createdRole !== "l2");
      $("#billing-regenerate").title = registered ? "Unavailable for GST-registered customers" : "Unregistered customer bills of ₹1,00,000 or more, including GST";
      $("#billing-discard").hidden = !bill?.activeRegenerationId || bill.status !== "preparing";
      const original = $("#billing-print-original");
      original.hidden = !(bill?.aiRevised && bill?.dual && bill.status === "preparing");
      original.disabled = busy;
      original.title = "Full-value draft copy — prints without posting or an e-way bill";
      $("#billing-print").innerHTML = `${icon("print")} ${bill?.aiRevised ? "Print regenerated" : "Print preview"} ${printShortcut}`;
    } else {
      $("#billing-irn").hidden = !bill?.irn && !irnRequired();
      $("#billing-irn").innerHTML = `${icon("shield")} ${bill?.irn ? "View e-invoice" : "Generate e-invoice"}`;
      $("#billing-irn").disabled = busy || (!bill?.irn && (!ownBill() || !registeredBuyer() || !irnRequired() || !items.length || bill?.status === "posted"));
      $("#billing-irn").title = !registeredBuyer() ? "Select a GST-registered customer for e-invoice generation" : !irnRequired() ? "E-invoice is not required under the configured supplier settings" : "Generate the IRN for this registered customer";
      root.querySelectorAll("#billing-irn-dialog button").forEach(control => { control.disabled = busy; });
    }
    $("#billing-new").disabled = busy;
    $("#billing-recent").disabled = busy;
    $("#billing-notes").disabled = busy || readOnly();
    $("#billing-file").disabled = busy || readOnly();
    const canAllocate = canAllocatePayment();
    const paymentButton = $("#billing-payment-open");
    const confirmed = Boolean(paymentInput(totals().total));
    if (isLogin2) {
      const action = $("#billing-post-sale");
      const needsEway = ewayAssessment().required && !bill?.ewbActive;
      action.hidden = !canAllocate || !confirmed;
      action.disabled = busy || !items.length || !selectedCustomer();
      action.textContent = needsEway ? "Generate e-way bill" : "Post sale";
    }
    paymentButton.textContent = paymentPlan && !confirmed ? "Review payment" : "Payment";
    paymentButton.hidden = !canAllocate || confirmed;
    root.querySelectorAll("[data-undo-payment]").forEach(button => { button.hidden = !canAllocate || !confirmed; });
    root.querySelectorAll("#billing-payment-dialog input, #billing-payment-dialog button").forEach(input => { input.disabled = busy; });
    $("#billing-payment-confirm").disabled = busy || !paymentChoice;
    root.querySelectorAll("#billing-eway-dialog input, #billing-eway-dialog select, #billing-eway-dialog button").forEach(control => { control.disabled = busy; });
    const creditChoice = $("[data-payment-choice=credit]");
    creditChoice.disabled = busy || !selectedCustomer();
    $("#billing-save-state").textContent = dirty || paymentDirty ? "Unsaved" : bill ? "Saved" : "";
  }
  async function work(fn) {
    if (busy) return;
    busy = true; refreshButtons();
    try { await fn(); } catch (error) { message(error.message, true); toast(error.message, "err"); }
    finally { busy = false; refreshButtons(); }
  }
  function changed() {
    message("");
    dirty = true; proposal = null;
    $("#billing-revision").hidden = true;
    $("#billing-print-area").close();
    paintTotals();
  }
  function customerOptions(value = "") {
    $("#billing-customer").innerHTML = `<option value="">Select customer…</option>${customers.map(c => `<option value="${c.id}">${esc(c.name)}${c.gstin ? " · GST" : " · unregistered"}</option>`).join("")}`;
    if (bill && !customers.some(c => c.id === bill.customerId)) $("#billing-customer").insertAdjacentHTML("beforeend", `<option value="${bill.customerId}" disabled>${esc(bill.customerName)} · historical record</option>`);
    $("#billing-customer").value = value;
  }
  function paymentInput(total, required = false) {
    if (!paymentPlan) return null;
    if (paymentPlan.needsReview) {
      if (required) throw new Error("Review and confirm the payment for the current bill");
      return null;
    }
    if (Math.round(paymentPlan.total * 100) !== Math.round(total * 100)) {
      if (required) throw new Error("The total changed. Review Payment first");
      return null;
    }
    return paymentPlan;
  }
  function paintPaymentBalance() {
    const status = $("#billing-payment-status");
    if (!paymentPlan) { status.textContent = "Not selected"; return; }
    const review = !paymentInput(totals().total);
    status.innerHTML = (!review ? '<span class="pill ok">Payment confirmed</span>' : '') +
      paymentPlan.parts.map(p => `<div class="line-total"><span>${esc(p.method.toUpperCase())}</span><b>${money2(p.amount)}</b></div>`).join("") +
      (paymentPlan.cashReceived !== undefined ? `<p class="tiny">Received ${money2(paymentPlan.cashReceived)} · Change ${money2(paymentPlan.cashChange)}</p>` : "") + (review ? '<p class="billing-payment-review">Review payment</p>' : "");
  }
  async function savePayment(plan = paymentInput(totals().total, true)) {
    if (!plan) throw new Error("Choose a payment option first");
    if (!bill || (dirty && !readOnly())) return save(plan);
    await updatePayment(plan);
  }
  async function updatePayment(change) {
    const { bill: updated } = await put(`/api/bills/${bill.id}/payment`, { ...change, expectedUpdatedAt: bill.updatedAt });
    bill = updated;
    paymentPlan = updated.paymentPlan;
    paymentDirty = false;
    proposal = null;
    $("#billing-revision").hidden = true;
    paintPaymentBalance();
  }
  function cashPart() {
    if (paymentChoice === "credit") {
      if (Number($("#credit-paid-now")?.value || 0) <= 0) return 0;
      const method = $("#credit-pay-method")?.value;
      return method === "cash" ? Number($("#credit-paid-now")?.value || 0) : method === "split" ? Number($("#credit-cash")?.value || 0) : 0;
    }
    return paymentChoice === "cash" ? totals().total : paymentChoice === "split" ? Number($("#bp-cash")?.value || 0) : 0;
  }
  function paintCreditSplit(plan = null) {
    const split = $("#credit-pay-method").value === "split", panel = $("#credit-split");
    root.querySelectorAll("[data-credit-method]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.creditMethod === $("#credit-pay-method").value));
    });
    panel.hidden = !split; $("#credit-reference-field").hidden = split;
    if (split && (!panel.childElementCount || plan)) {
      panel.innerHTML = ["cash", "card", "upi"].map(method => {
        const part = plan?.parts?.find(p => p.method === method);
        return `<div>${field(`${method.toUpperCase()} ₹`, "credit-" + method, "number", part?.amount || 0, 'min="0" step="0.01"')}<input class="input" id="credit-ref-${method}" aria-label="${method} payment reference" maxlength="100" placeholder="Reference (optional)" value="${esc(part?.reference)}"></div>`;
      }).join("");
      panel.querySelectorAll("input[type=number]").forEach(input => { input.oninput = updateCreditEntry; });
    }
    updateCreditEntry();
  }
  function updateCreditEntry() {
    const paid = Number($("#credit-paid-now").value || 0), balance = Math.round((totals().total - paid) * 100) / 100;
    $("#credit-pay-fields").hidden = paid <= 0;
    $("#credit-balance").textContent = balance < 0 ? `Paid amount exceeds the bill by ${money2(-balance)}` : `Credit balance ${money2(balance)}`;
    if ($("#credit-pay-method").value === "split") {
      const allocated = ["cash", "card", "upi"].reduce((sum, method) => sum + Number($("#credit-" + method)?.value || 0), 0);
      $("#credit-split-balance").textContent = Math.round((paid - allocated) * 100) ? `Payment remaining ${money2(paid - allocated)}` : "";
    } else $("#credit-split-balance").textContent = "";
    updateCashEntry();
  }
  function updateCashEntry() {
    const cash = cashPart(), cashField = $("#payment-cash-field");
    if (!cashField) return;
    cashField.hidden = cash <= 0;
    const received = $("#payment-cash-received");
    if (received.dataset.edited !== "true") received.value = cash || "";
    const difference = Math.round((Number(received.value) - cash) * 100) / 100;
    $("#payment-change").textContent = difference < 0 ? `Short by ${money2(-difference)}` : `Change ${money2(difference)}`;
    if (paymentChoice === "split") {
      const allocated = ["cash", "card", "upi", "credit"].reduce((sum, method) => sum + (Number($("#bp-" + method).value) || 0), 0);
      $("#payment-split-balance").textContent = `Remaining ${money2(totals().total - allocated)}`;
    }
  }
  function paintPaymentEntry(plan = null) {
    const entry = $("#billing-payment-entry"), total = totals().total;
    entry.oninput = () => { $("#billing-payment-error").textContent = ""; };
    entry.hidden = !paymentChoice;
    $("#billing-payment-error").textContent = "";
    root.querySelectorAll("[data-payment-choice]").forEach(button => { button.setAttribute("aria-pressed", String(button.dataset.paymentChoice === paymentChoice)); });
    if (!paymentChoice) { entry.innerHTML = ""; refreshButtons(); return; }
    const reference = plan?.parts?.[0]?.reference || "";
    entry.innerHTML = paymentChoice === "split" ? `<div class="payment-split-rows">${["cash", "card", "upi", "credit"].map(method => {
      const part = plan?.parts?.find(p => p.method === method);
      return `<div><label class="field"><span>${method.toUpperCase()} ₹</span><input class="input" id="bp-${method}" type="number" min="0" step="0.01" value="${esc(part?.amount || 0)}" ${method === "credit" && !selectedCustomer() ? "disabled" : ""}></label><input class="input" id="bp-ref-${method}" aria-label="${method} reference" maxlength="100" placeholder="Reference (optional)" value="${esc(part?.reference)}"></div>`;
    }).join("")}</div><p id="payment-split-balance"></p>` : paymentChoice === "credit" ? `<p class="payment-credit">${esc(selectedCustomer()?.name || "Select a saved customer")}</p><div class="credit-start">${field("Pay now ₹", "credit-paid-now", "number", plan?.parts?.filter(p => p.method !== "credit").reduce((sum, p) => sum + p.amount, 0) || 0, `min="0" max="${total}" step="0.01"`)}</div><div class="field" id="credit-method-field"><span>Pay now method</span><div class="credit-payment-methods" role="group" aria-label="Pay now payment method">${["cash", "card", "upi", "split"].map(method => `<button class="btn" type="button" data-credit-method="${method}" aria-pressed="false">${method === "upi" ? "UPI" : method[0].toUpperCase() + method.slice(1)}</button>`).join("")}</div><input type="hidden" id="credit-pay-method" value="cash"></div><div id="credit-pay-fields"><div id="credit-split" class="payment-split-rows" hidden></div><label class="field" id="credit-reference-field"><span>Reference (optional)</span><input class="input" id="credit-reference" maxlength="100"></label><p id="credit-split-balance"></p></div><b id="credit-balance" aria-live="polite"></b>` : `<p class="payment-amount">${paymentChoice === "cash" ? "Cash amount" : paymentChoice.toUpperCase() + " amount"} <b>${money2(total)}</b></p>${paymentChoice === "cash" ? "" : field("Reference (optional)", "billing-payment-reference", "text", reference, 'maxlength="100"')}`;
    if (["cash", "split", "credit"].includes(paymentChoice)) {
      entry.insertAdjacentHTML("beforeend", `<div id="payment-cash-field" class="payment-cash-row">${field("Cash received ₹", "payment-cash-received", "number", "", 'min="0" step="0.01"')}<b id="payment-change" aria-live="polite"></b></div>`);
      const received = $("#payment-cash-received");
      if (plan?.cashReceived !== undefined && plan.total === total) { received.value = plan.cashReceived; received.dataset.edited = "true"; }
      received.oninput = () => { received.dataset.edited = "true"; updateCashEntry(); };
      root.querySelectorAll(".payment-split-rows input[type=number]").forEach(input => { input.oninput = updateCashEntry; });
      updateCashEntry();
    }
    if (paymentChoice === "credit") {
      const paidParts = plan?.parts?.filter(p => p.method !== "credit") || [];
      $("#credit-pay-method").value = paidParts.length > 1 ? "split" : paidParts[0]?.method || "cash";
      $("#credit-reference").value = paidParts[0]?.reference || "";
      $("#credit-paid-now").oninput = updateCreditEntry;
      root.querySelectorAll("[data-credit-method]").forEach(button => { button.onclick = () => {
        $("#credit-pay-method").value = button.dataset.creditMethod;
        $("#billing-payment-error").textContent = "";
        paintCreditSplit();
      }; });
      paintCreditSplit(plan);
    }
    refreshButtons();
    const first = entry.querySelector("input:not([disabled])");
    if (first) { first.focus({ preventScroll: true }); first.select(); }
  }
  function openPayment() {
    if (!items.length || totals().total <= 0) return message("Add products first", true);
    if (!selectedCustomer()) return message("Select a customer first", true);
    closeProductSearch();
    paymentChoice = paymentPlan?.method || "";
    $("#billing-payment-total").textContent = money2(totals().total);
    $("#billing-payment-dialog").showModal();
    paintPaymentEntry(paymentPlan);
  }
  function popupPaymentInput() {
    const total = totals().total, method = paymentChoice;
    if (!method) throw new Error("Choose a payment method");
    if (method === "credit" && !selectedCustomer()) throw new Error("Credit requires a saved customer");
    let parts;
    if (method === "credit") {
      const paid = Number($("#credit-paid-now").value), paidBy = $("#credit-pay-method").value;
      if (!Number.isFinite(paid) || paid < 0 || paid > total || Math.abs(paid * 100 - Math.round(paid * 100)) > .00001) throw new Error("Pay now must be between zero and the bill total, with at most two decimals");
      parts = !paid ? [] : paidBy === "split" ? ["cash", "card", "upi"].map(method => ({ method, amount: Number($("#credit-" + method).value), reference: $("#credit-ref-" + method).value.trim() })).filter(p => p.amount !== 0) : [{ method: paidBy, amount: paid, reference: $("#credit-reference").value.trim() }];
      if (Math.round(parts.reduce((sum, p) => sum + p.amount, 0) * 100) !== Math.round(paid * 100)) throw new Error("Payment amounts must equal Pay now");
      if (paid < total) parts.push({ method: "credit", amount: (Math.round(total * 100) - Math.round(paid * 100)) / 100, reference: "" });
    } else parts = method === "split" ? ["cash", "card", "upi", "credit"].map(method => ({ method, amount: Number($("#bp-" + method).value), reference: $("#bp-ref-" + method).value.trim() })).filter(part => part.amount !== 0) : [{ method, amount: total, reference: $("#billing-payment-reference")?.value.trim() || (method === "cash" ? paymentPlan?.parts?.find(p => p.method === "cash")?.reference || "" : "") }];
    if (!parts.length || parts.some(p => !Number.isFinite(p.amount) || p.amount <= 0 || Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > .00001)) throw new Error("Enter positive amounts with at most two decimals");
    if (Math.round(parts.reduce((sum, p) => sum + p.amount, 0) * 100) !== Math.round(total * 100)) throw new Error("Split amounts must equal the bill total");
    if (parts.some(p => p.method === "credit") && !selectedCustomer()) throw new Error("Credit requires a saved customer");
    const plan = { method, parts, total, creditAmount: parts.find(p => p.method === "credit")?.amount || 0, needsReview: false };
    const cash = parts.find(p => p.method === "cash")?.amount;
    if (cash) {
      const value = $("#payment-cash-received").value, received = Number(value);
      if (!value || !Number.isFinite(received) || Math.abs(received * 100 - Math.round(received * 100)) > .00001 || Math.round(received * 100) < Math.round(cash * 100)) throw new Error("Cash received must cover the cash amount");
      plan.cashReceived = received; plan.cashChange = (Math.round(received * 100) - Math.round(cash * 100)) / 100;
    }
    return plan;
  }
  function paintTotals() {
    const t = totals();
    const entries = [["Subtotal", t.subtotal], ["Discount", -t.discount], ["Taxable value", t.taxable], ["GST total", t.cgst + t.sgst + t.igst], ["CGST", t.cgst], ["SGST", t.sgst], ["IGST", t.igst], ["Round-off", t.roundOff]];
    $("#billing-totals").innerHTML = `<div class="billing-grand"><span>Invoice total</span><b>${money2(t.total)}</b></div>` + entries.filter(([name, value]) => value || ["Subtotal", "Taxable value", "GST total"].includes(name)).map(([name, value]) => `<div class="line-total${["CGST", "SGST", "IGST"].includes(name) ? " billing-tax-component" : ""}"><span>${name}</span><b>${money2(value)}</b></div>`).join("");
    const eway = ewayAssessment();
    $("#billing-assessment").innerHTML = `<div title="${esc(meta.states[pos()] || pos())}"><span>Tax mode</span><b>${t.intra ? "CGST + SGST" : "IGST"}</b></div>${!isLogin2 ? `<div><span>E-invoice</span><b>${irnRequired() ? "Required" : "Not required"}</b></div>` : ""}<div title="Threshold ${money(eway.threshold)} including GST"><span>E-way bill</span><b>${eway.required ? "Required" : "Not required"}</b></div>`;
    const totalCells = [...root.querySelectorAll("[data-line-total]")];
    totalCells.forEach((el, index) => { el.textContent = money2(t.lines[index]?.amount || 0); });
    // Fit the total and its remove button; the product field absorbs the freed width.
    const totalHeader = $(".billing-item-table th:last-child");
    const contentWidth = Math.max(...[totalHeader, ...totalCells].map(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    }));
    $(".billing-item-table").style.setProperty("--billing-total-width", `${Math.ceil(contentWidth) + 40}px`);
    $("#billing-line-count").textContent = `(${items.length})`;
    paintPaymentBalance();
    refreshButtons();
  }
  function paintItems() {
    $("#billing-lines").innerHTML = items.map((item, index) => `<tr data-line="${index}"><td>${index + 1}</td><td class="billing-product-cell"><input class="input" data-item="description" aria-label="Description line ${index + 1}" value="${esc(item.description)}" maxlength="100"></td>
      <td><input class="input num" data-item="qty" aria-label="Quantity line ${index + 1}" type="number" min="0.01" step="0.01" value="${esc(item.qty)}"></td>
      <td><input class="input num" data-item="rate" aria-label="Rate line ${index + 1}" ${item.inclusiveRate != null ? `aria-describedby="billing-rate-basis-${index}"` : ""} type="number" min="0" step="0.01" value="${esc(item.inclusiveRate ?? item.rate)}">
        ${item.inclusiveRate != null ? `<small class="billing-rate-basis" id="billing-rate-basis-${index}">Incl. GST</small>` : ""}</td>
      <td><span class="billing-fixed-gst" aria-label="GST line ${index + 1}: ${esc(item.gstRate)} percent" title="Set in the product record">${esc(item.gstRate)}%</span></td><td class="num"><div class="billing-line-amount"><span data-line-total></span><button class="btn btn-ghost icon-btn" type="button" data-remove aria-label="Remove line ${index + 1}">${icon("x")}</button></div></td></tr>`).join("");
    root.querySelectorAll("[data-line]").forEach(row => {
      const index = Number(row.dataset.line);
      row.querySelectorAll("[data-item]").forEach(input => {
        input.oninput = () => {
          const item = items[index];
          const key = input.dataset.item === "rate" && item.inclusiveRate != null ? "inclusiveRate" : input.dataset.item;
          item[key] = key === "description" ? input.value : Number(input.value);
          changed();
        };
      });
      row.querySelector("[data-remove]").onclick = () => {
        items.splice(index, 1); paintItems(); changed();
      };
    });
    paintTotals();
  }
  function closeProductSearch() {
    $("#billing-product-results").hidden = true;
    $("#billing-product-search").setAttribute("aria-expanded", "false");
    $("#billing-product-search").removeAttribute("aria-activedescendant");
  }
  function searchProducts(reset = true) {
    if (readOnly() || busy) return;
    const query = $("#billing-product-search").value.trim().toLowerCase();
    productMatches = products.filter(p => query.split(/\s+/).every(word => `${p.name} ${p.hsn}`.toLowerCase().includes(word)));
    if (reset) productIndex = 0;
    productIndex = Math.max(0, Math.min(productIndex, productMatches.length - 1));
    const list = $("#billing-product-results");
    list.innerHTML = productMatches.length ? productMatches.map((p, index) => `<button type="button" role="option" id="product-result-${index}" data-product-id="${p.id}" aria-selected="${index === productIndex}"><span><b>${esc(p.name)}</b></span><b>${money2(p.inclusive_rate ?? p.rate)}${p.inclusive_rate != null ? ' <small class="billing-rate-basis">incl. GST</small>' : ''}</b></button>`).join("") : '<p>No matching products</p>';
    list.hidden = false;
    $("#billing-product-search").setAttribute("aria-expanded", "true");
    if (productMatches.length) $("#billing-product-search").setAttribute("aria-activedescendant", `product-result-${productIndex}`);
    else $("#billing-product-search").removeAttribute("aria-activedescendant");
    list.querySelectorAll("[data-product-id]").forEach(button => { button.onclick = () => addProduct(Number(button.dataset.productId)); });
  }
  function addProduct(id) {
    if (readOnly() || busy) return;
    const p = products.find(p => p.id === id);
    if (!p) return;
    let index = items.findIndex(i => i.productId === p.id || (!i.productId && i.description === p.name && i.hsn === p.hsn && i.unit === p.unit && i.rate === p.rate && i.gstRate === p.gst_rate));
    if (index >= 0) items[index].qty = Math.round((items[index].qty + 1) * 100) / 100;
    else {
      if (items.length >= 50) return toast("A bill can contain at most 50 lines", "warn");
      items.push({ productId: p.id, description: p.name, hsn: p.hsn, unit: p.unit, qty: 1, rate: p.rate, gstRate: p.gst_rate, inclusiveRate: p.inclusive_rate });
      index = items.length - 1;
    }
    $("#billing-product-search").value = ""; closeProductSearch();
    paintItems(); changed();
    const qty = $(`[data-line="${index}"] [data-item=qty]`);
    qty.focus({ preventScroll: true }); qty.select();
    $(".billing-table-scroll").scrollTop = qty.closest("tr").offsetTop;
  }
  function paintRecord() {
    $("#billing-identity").innerHTML = bill ? `<span>${bill.invoiceNo ? "Bill number" : "Draft reference"} <b class="mono">${esc(bill.invoiceNo || bill.id)}</b></span> ${bill.deletedAt ? '<span>Deleted</span>' : statusPill(bill.status)}` : "";
    $("#billing-invoice-number-hint").textContent = bill?.invoiceNo
      ? canEditBillNumber() ? `Current number: ${bill.invoiceNo}. Leave blank to keep it.` : "Assigned bill number" :
      canEditBillNumber() ? "Leave blank to assign the next number automatically." : "";
    $("#billing-document-status").innerHTML = bill?.ewbNo ? `<span>E-way: ${esc(bill.ewbNo)}</span><span>Valid till ${fmtDateTime(bill.ewbValidTill)}</span>` : ewayAssessment().required ? "E-way bill needed before completing sale" : "E-way bill not required";
    if (!isLogin2 && bill?.irn) $("#billing-document-status").insertAdjacentHTML("afterbegin", `<span>IRN: ${esc(bill.irn.slice(0, 16))}…</span>`);
    $("#billing-documents").hidden = !bill?.ewbNo && !(!isLogin2 && bill?.irn);
  }
  function hydrate(next, nextHistory = []) {
    if (!next || next.id !== bill?.id) $("#billing-print-area").close();
    bill = next; history = nextHistory; dirty = false; paymentDirty = false; fileData = null; proposal = null;
    items = (next?.items || []).map(i => ({ ...(i.productId ? { productId: i.productId } : {}), description: i.description, hsn: i.hsn, unit: i.unit, qty: i.qty, rate: i.rate, gstRate: i.gstRate, inclusiveRate: i.inclusiveRate }));
    customerOptions(next?.customerId || "");
    $("#billing-discount").value = next?.discount || 0;
    $("#billing-date").value = next?.invoiceDate || todayISO();
    $("#billing-date-hint").textContent = next?.postedAt ? "The original invoice date stays on this bill." : "";
    $("#billing-invoice-number").value = next?.draftInvoiceNo || next?.invoiceNo || "";
    $("#billing-notes").value = next?.notes || "";
    $("#billing-file").value = "";
    $("#billing-file-name").textContent = next?.originalFile || "PDF / image · up to 4 MB";
    $("#billing-revision").hidden = true;
    $("#billing-customer-editor").hidden = true;
    $("#billing-extras").hidden = true;
    paymentPlan = next?.paymentPlan || null;
    $("#billing-product-search").value = ""; closeProductSearch();
    paintItems(); paintRecord();
    mountValueSplit(root, next, ctx).catch(() => {});
    window.history.replaceState(null, "", next ? `#/new-bill?id=${encodeURIComponent(next.id)}` : "#/new-bill");
  }
  async function reloadRecord(next) {
    const data = await get(`/api/bills/${next.id}`);
    hydrate(data.bill, data.history);
    await ctx.refreshMeta();
    if ($("#billing-print-area").open) await renderPrintPreview();
  }
  function payload(plan) {
    if (!selectedCustomer()) throw new Error("Select a customer first");
    if (!items.length) throw new Error("Search and add a product first");
    if (readingFile) throw new Error("Wait for the attachment to finish loading");
    if (!$("#billing-date").value || $("#billing-date").value > todayISO()) throw new Error("Choose an invoice date that is not in the future");
    const discount = Number($("#billing-discount").value);
    if (!Number.isFinite(discount) || discount < 0 || discount >= totals().subtotal) throw new Error("Discount must be less than the subtotal");
    const enteredNumber = $("#billing-invoice-number").value.trim();
    const draftInvoiceNo = enteredNumber.toLowerCase() === bill?.invoiceNo?.toLowerCase() ? "" : enteredNumber;
    if (canEditBillNumber() && draftInvoiceNo && !/^[A-Za-z0-9/-]{1,16}$/.test(draftInvoiceNo)) {
      throw new Error("Bill number must be up to 16 characters using letters, numbers, hyphens or slashes.");
    }
    return { expectedUpdatedAt: bill?.updatedAt, customerId: selectedCustomer().id, invoiceDate: $("#billing-date").value, paymentTerms: bill?.paymentTerms || "", notes: $("#billing-notes").value.trim(), discount, originalFile: fileData, items, paymentPlan: plan,
      ...(canEditBillNumber() ? { draftInvoiceNo } : {}) };
  }
  async function save(plan = paymentInput(totals().total)) {
    if (bill && (!dirty || readOnly())) return bill;
    const body = payload(plan);
    const result = bill ? await put(`/api/bills/${bill.id}`, body) : await post("/api/bills", body);
    hydrate(result.bill);
    await ctx.refreshMeta();
    return bill;
  }
  async function mayReplace() {
    return (!dirty && !paymentDirty) || await confirmDialog({ title: "Leave unsaved bill changes?", message: "Save the current bill first to keep your changes, or discard the unsaved changes to continue.", confirmLabel: "Discard unsaved changes" });
  }
  const billHistory = createBillHistory($("#billing-list"), {
    states: meta.states, supplierState: company.stateCode, mode: meta.gstMode, role: ctx.state.user.role, mayReplace,
    onOpen: async next => { await reloadRecord(next); message(""); },
    onChange: async next => { if (bill?.id === next.id) { if (next.deletedAt) hydrate(null); else await reloadRecord(next); } await ctx.refreshMeta(); }
  });
  function customerDetails() {
    const master = selectedCustomer();
    if (!master) return;
    const c = readOnly() ? { ...master, name: bill.customerName, gstin: bill.customerGstin, billing_address: bill.customerAddress, pan: bill.customerPan, city: bill.customerCity, pin: bill.customerPin, phone: bill.customerPhone, email: bill.customerEmail, state_code: bill.customerState } : master;
    const details = [["Legal name", c.legal_name || c.name], ["GSTIN", c.gstin || "Unregistered"], ["PAN", c.pan], ["Phone", c.phone], ["Email", c.email], ["State", meta.states[c.state_code] || c.state_code], ["City / locality", c.city], ["PIN", c.pin], ["Billing address", c.billing_address], ["Shipping address", c.shipping_address]];
    const panel = $("#billing-customer-editor");
    panel.innerHTML = `<div class="billing-section-head"><b>${esc(c.name)}</b><div class="btn-row">${!readOnly() ? `<button type="button" class="btn" data-edit-customer>${icon("edit")} Edit</button>` : ""}<button type="button" class="btn" data-close-customer>Close</button></div></div><dl class="billing-customer-details">${details.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value || "—")}</dd></div>`).join("")}</dl>`;
    panel.hidden = false;
    panel.querySelector("[data-close-customer]").onclick = () => { panel.hidden = true; $("#billing-view-customer").focus({ preventScroll: true }); };
    panel.querySelector("[data-edit-customer]")?.addEventListener("click", () => customerEditor(true));
    panel.querySelector("[data-close-customer]").focus({ preventScroll: true });
  }
  function customerEditor(edit) {
    if (readOnly()) return customerDetails();
    const c = edit ? selectedCustomer() : null;
    if (edit && !c) return toast("Select a customer to edit", "warn");
    customerEditorId = c?.id || null;
    const panel = $("#billing-customer-editor");
    panel.innerHTML = `<div class="billing-section-head"><b>${c ? "Edit customer" : "New customer"}</b><button type="button" class="btn btn-sm" data-close-customer>Close</button></div><div class="billing-customer-grid">
      ${field("Customer name *", "bc-name", "text", c?.name)}${field("Legal name", "bc-legal", "text", c?.legal_name)}${!isLogin2 ? field("GSTIN", "bc-gstin", "text", c?.gstin, 'maxlength="15"') : ""}${field("PAN", "bc-pan", "text", c?.pan, 'maxlength="10"')}
      ${field("Billing address", "bc-address", "text", c?.billing_address)}${field("Shipping address", "bc-shipping", "text", c?.shipping_address)}${field("City / locality", "bc-city", "text", c?.city)}
      <label class="field"><span>State *</span><select class="select" id="bc-state">${stateOptions(meta.states).map(([code, name]) => `<option value="${code}" ${code === (c?.state_code || "33") ? "selected" : ""}>${esc(name)} (${code})</option>`).join("")}</select></label>
      ${field("PIN", "bc-pin", "text", c?.pin, 'maxlength="6"')}${field("Phone", "bc-phone", "text", c?.phone)}${field("Email", "bc-email", "email", c?.email)}
      <button type="button" class="btn btn-primary" data-save-customer>Save customer</button></div>`;
    panel.hidden = false;
    panel.querySelector("[data-close-customer]").onclick = () => { panel.hidden = true; };
    panel.querySelector("[data-save-customer]").onclick = () => work(async () => {
      const value = id => $(id).value.trim();
      const body = { name: value("#bc-name"), legal_name: value("#bc-legal"), gstin: $("#bc-gstin")?.value.trim().toUpperCase() || "", pan: value("#bc-pan").toUpperCase(), billing_address: value("#bc-address"), shipping_address: value("#bc-shipping"), city: value("#bc-city"), state_code: value("#bc-state"), pin: value("#bc-pin"), phone: value("#bc-phone"), email: value("#bc-email") };
      const res = customerEditorId ? await put(`/api/customers/${customerEditorId}`, body) : await post("/api/customers", body);
      customers = allowedCustomers((await get("/api/customers")).customers);
      customerOptions(res.customer.id); panel.hidden = true; changed();
      await ctx.refreshMeta(); message("Customer saved");
    });
    if (!isLogin2) $("#bc-gstin").oninput = () => {
      const gstin = $("#bc-gstin").value.trim().toUpperCase();
      if (meta.states[gstin.slice(0, 2)]) $("#bc-state").value = gstin.slice(0, 2);
      if (gstin.length === 15) $("#bc-pan").value = gstin.slice(2, 12);
    };
    $("#bc-name").focus();
  }
  async function regenerationPanel() {
    if (!isLogin2) throw new Error("Bill regeneration is available only in Bill preparation");
    if (selectedCustomer()?.gstin || bill?.customerGstin) throw new Error("AI regeneration is not available for GST-registered customers");
    await save();
    if (!bill.canRegenerate) throw new Error("Regeneration requires an unregistered customer and a Bill preparation draft of ₹1,00,000 or more including GST, without existing invoice documents");
    const panel = $("#billing-revision"); proposal = null;
    panel.innerHTML = `<div class="billing-section-head"><b>AI regeneration <span class="tiny muted">· Original ${money(bill.total)}</span></b><button class="btn btn-sm" data-close-revision>Close</button></div><div class="billing-revision-grid"><label class="field"><span>Amount type</span><select class="select" id="br-mode"><option value="target">Final total</option><option value="reduction">Reduce by</option></select></label>
      ${field("Amount ₹ (incl. GST)", "br-target", "number", "", `min="1" max="${bill.total - 1}" step="1"`)}
      ${field("Reason *", "br-reason", "text", "", 'maxlength="300"')}
      ${field("Reviewer *", "br-reviewer", "text", ctx.state.user.name, 'maxlength="80"')}
    </div><div class="billing-revision-footer"><div id="billing-proposal" class="tiny muted" aria-live="polite"></div><div class="btn-row"><button class="btn" data-preview-revision>Preview</button><button class="btn btn-primary" data-apply-revision disabled>Apply regenerated bill</button></div></div><div id="billing-revised-prices"></div>`;
    panel.hidden = false;
    panel.querySelector("[data-close-revision]").onclick = () => { panel.hidden = true; };
    const acceptButtons = [panel.querySelector("[data-apply-revision]")];
    $("#br-target").oninput = () => {
      proposal = null;
      acceptButtons.forEach(b => { b.disabled = true; });
      $("#billing-proposal").textContent = "";
      $("#billing-revised-prices").replaceChildren();
    };
    $("#br-mode").onchange = $("#br-target").oninput;
    panel.querySelector("[data-preview-revision]").onclick = () => work(async () => {
      const target = $("#br-mode").value === "reduction" ? bill.total - Number($("#br-target").value) : Number($("#br-target").value);
      const result = await post(`/api/bills/${bill.id}/regeneration/preview`, { targetTotal: target });
      if (target !== ($("#br-mode").value === "reduction" ? bill.total - Number($("#br-target").value) : Number($("#br-target").value))) return;
      proposal = result.preview;
      $("#billing-proposal").innerHTML = `<div class="billing-proposal-values"><span>New total <b>${money(proposal.targetTotal)}</b></span><span>Reduction <b>${money(proposal.reduction)}</b></span><span>GST <b>${money2(proposal.proposed.taxTotal)}</b></span>${proposal.currentDiscount ? `<span>Existing discount <b>${money2(proposal.currentDiscount)}</b></span>` : ""}${proposal.additionalDiscount ? `<span>Rounding discount <b>${money2(proposal.additionalDiscount)}</b></span>` : ""}</div>`;
      $("#billing-revised-prices").innerHTML = revisionPriceTable(proposal);
      acceptButtons.forEach(b => { b.disabled = false; });
    });
    acceptButtons.forEach(button => { button.onclick = () => work(async () => {
      if (!proposal) throw new Error("Preview the reduced amount first");
      if (paymentDirty) throw new Error("Save the payment option, then preview regeneration again");
      const result = await post(`/api/bills/${bill.id}/regeneration/accept`, { targetTotal: proposal.targetTotal, expectedUpdatedAt: proposal.expectedUpdatedAt, reason: $("#br-reason").value.trim(), reviewer: $("#br-reviewer").value.trim() });
      await reloadRecord(result.bill);
      message("Regenerated bill saved. Post the sale when ready.");
    }); });
    $("#br-target").focus({ preventScroll: true });
  }
  async function saveReviewedBill() {
    const plan = paymentInput(totals().total, true);
    if (!plan) throw new Error("Confirm payment before continuing");
    await save();
    if (paymentDirty || !bill.paymentPlan || bill.paymentPlan.needsReview) await savePayment(plan);
  }
  async function approveCurrentBill() {
    await saveReviewedBill();
    if (["preparing", "awaiting"].includes(bill.status)) {
      const result = await post(`/api/bills/${bill.id}/approve`, { note: "Approved for sale" });
      await reloadRecord(result.bill);
    }
  }
  function showEwayResult() {
    $("#billing-eway-form").hidden = true;
    const result = $("#billing-eway-result"); result.hidden = false;
    result.innerHTML = `<div class="billing-irn-result-layout"><dl class="billing-customer-details"><div><dt>E-way bill number</dt><dd>${esc(bill.ewbNo)}</dd></div><div><dt>Status</dt><dd>${bill.ewbStatus === "CNL" ? "Cancelled" : bill.ewbExpired ? "Expired" : esc(bill.ewbStatus)}</dd></div><div><dt>Generated (IST)</dt><dd>${fmtDateTime(bill.ewbDt, true)}</dd></div><div><dt>Valid until (IST)</dt><dd>${fmtDateTime(bill.ewbValidTill, true)}</dd></div><div><dt>Vehicle</dt><dd>${esc(bill.transporter?.vehicle || "—")}</dd></div></dl><figure class="billing-irn-qr"><img src="/api/bills/${encodeURIComponent(bill.id)}/eway-qr.svg" alt="ERP e-way bill details QR" width="224" height="224"><figcaption class="tiny muted">ERP QR · saved e-way details</figcaption></figure></div><p class="tiny muted mt-2">${bill.ewbSimulated ? "Simulated sandbox document" : "Saved e-way bill record"}${bill.status !== "posted" ? isLogin2 ? " · Close this window to post the sale" : " · Print the invoice to save the sale" : ""}</p>`;
  }
  function showIrnResult() {
    const result = $("#billing-irn-result"); result.hidden = false;
    result.innerHTML = `<div class="billing-irn-result-layout"><dl class="billing-customer-details"><div><dt>IRN</dt><dd class="mono">${esc(bill.irn)}</dd></div><div><dt>Acknowledgement number</dt><dd>${esc(bill.ackNo)}</dd></div><div><dt>Generated</dt><dd>${fmtDateTime(bill.ackDt)}</dd></div><div><dt>Status</dt><dd>${esc(bill.irnStatus)}</dd></div></dl>${bill.irnStatus === "ACT" && bill.signedQr ? `<figure class="billing-irn-qr"><img src="/api/bills/${encodeURIComponent(bill.id)}/qr.svg" alt="Generated e-invoice QR code" width="224" height="224"><figcaption class="tiny muted">E-invoice QR</figcaption></figure>` : ""}</div>`;
  }
  if (!isLogin2) {
    const generateOrViewIrn = () => work(async () => {
      $("#billing-irn-details").innerHTML = `<p>${esc(selectedCustomer()?.name || bill?.customerName || "")} · ${esc(selectedCustomer()?.gstin || bill?.customerGstin || "")}</p><p class="tiny muted mt-1">Invoice total ${money2(totals().total)}</p>`;
      $("#billing-irn-error").hidden = true;
      $("#billing-irn-result").hidden = true;
      $("#billing-irn-retry").hidden = true;
      $("#billing-irn-progress").hidden = !!bill?.irn;
      closeProductSearch(); if (!$("#billing-irn-dialog").open) $("#billing-irn-dialog").showModal();
      try {
        if (bill?.irn) { showIrnResult(); return; }
        if (!registeredBuyer()) throw new Error("E-invoice generation requires a GST-registered customer");
        await approveCurrentBill();
        const result = await post(`/api/bills/${bill.id}/irn`);
        bill = result.bill;
        await reloadRecord(result.bill); showIrnResult(); message("E-invoice generated");
      } catch (error) { $("#billing-irn-error").textContent = error.message; $("#billing-irn-error").hidden = false; $("#billing-irn-retry").hidden = false; throw error; }
      finally { $("#billing-irn-progress").hidden = true; }
    });
    $("#billing-irn").onclick = generateOrViewIrn;
    $("#billing-irn-retry").onclick = generateOrViewIrn;
    $("#billing-irn-close").onclick = () => $("#billing-irn-dialog").close();
    $("#billing-irn-dialog").oncancel = event => { if (busy) event.preventDefault(); };
  }
  function openEway() {
    const assessment = ewayAssessment(), dialog = $("#billing-eway-dialog");
    $("#billing-eway-details").innerHTML = `<p class="tiny muted mb-2">${esc(meta.states[company.stateCode] || company.stateCode)} → ${esc(meta.states[pos()] || pos())} · Consignment ${money2(assessment.value)} · Threshold ${money(assessment.threshold)}</p>`;
    $("#billing-eway-error").hidden = true;
    $("#billing-eway-result").hidden = true;
    $("#billing-eway-form").hidden = false;
    if (bill?.ewbActive || (bill?.ewbNo && bill.status === "posted")) showEwayResult();
    else {
      const t = bill?.transporter || meta.transporter || {};
      for (const [id, value] of Object.entries({ "bew-name": t.name || "", "bew-gstin": t.gstin || "", "bew-vehicle": t.vehicle || "", "bew-distance": t.distance || "", "bew-mode": t.mode || "1", "bew-document": t.docNo || "", "bew-date": t.docDate || todayISO() })) $("#" + id).value = value;
    }
    closeProductSearch(); dialog.showModal();
  }
  $("#billing-form").onsubmit = event => { event.preventDefault(); };
  $("#billing-save").onclick = () => work(async () => {
    const saved = await save();
    if (isLogin1 || isLogin2) freshBill();
    message(`Draft saved · ${saved.invoiceNo || saved.draftInvoiceNo || saved.id} · View in History → Drafts`);
  });
  $("#billing-eway").onclick = openEway;
  $("#billing-eway-close").onclick = () => $("#billing-eway-dialog").close();
  $("#billing-eway-form").onsubmit = event => {
    event.preventDefault();
    work(async () => {
      try {
        await approveCurrentBill();
        const result = await post(`/api/bills/${bill.id}/ewb`, { transporter: { name: $("#bew-name").value.trim(), gstin: $("#bew-gstin").value.trim(), vehicle: $("#bew-vehicle").value.trim(), distance: Number($("#bew-distance").value), mode: $("#bew-mode").value, docNo: $("#bew-document").value.trim(), docDate: $("#bew-date").value } });
        await reloadRecord(result.bill); showEwayResult(); message("E-way bill generated");
      } catch (error) { $("#billing-eway-error").textContent = error.message; $("#billing-eway-error").hidden = false; throw error; }
    });
  };
  $("#billing-payment-open").onclick = openPayment;
  root.querySelectorAll("[data-undo-payment]").forEach(button => {
    button.onclick = async () => {
      if (busy || !canAllocatePayment() || !paymentInput(totals().total)) return;
      await work(async () => {
        await updatePayment({ clear: true });
        $("#billing-print-area").close();
        message("Payment cleared from this draft");
      });
      if (!paymentPlan) $("#billing-payment-open").focus({ preventScroll: true });
    };
  });
  $("#billing-payment-close").onclick = () => $("#billing-payment-dialog").close();
  root.querySelectorAll("[data-payment-choice]").forEach(button => { button.onclick = () => {
    paymentChoice = button.dataset.paymentChoice;
    paintPaymentEntry(paymentPlan?.method === paymentChoice ? paymentPlan : null);
  }; });
  $("#billing-payment-confirm").onclick = () => work(async () => {
    try {
      await savePayment(popupPaymentInput());
      $("#billing-payment-dialog").close();
      message("Payment saved");
    } catch (error) {
      $("#billing-payment-error").textContent = error.message;
      return;
    }
    if (!isLogin2) await openPrintPreview();
  });
  $("#billing-payment-dialog").onkeydown = event => {
    if (event.key === "Enter" && event.target.matches("input")) { event.preventDefault(); $("#billing-payment-confirm").click(); }
  };
  if (isLogin2) $("#billing-regenerate").onclick = () => work(regenerationPanel);
  if (isLogin2) $("#billing-discard").onclick = () => work(async () => {
    if (!await confirmDialog({ title: "Discard regenerated draft?", message: "Restore the values before regeneration and retain the complete history.", confirmLabel: "Discard draft" })) return;
    const result = await post(`/api/bills/${bill.id}/regeneration/discard`); await reloadRecord(result.bill); message("Original working values restored.");
  });
  async function renderPrintPreview() {
    const content = $("#billing-print-content");
    await invoice.render(content, { ...ctx, params: { id: bill.id }, query: {} });
    if (!content.querySelector(".invoice-print-bundle")) throw new Error("The document preview could not load. Reload it before printing");
    content.querySelector(".print-toolbar")?.remove();
    content.querySelectorAll(".no-print").forEach(element => element.remove());
    $("#billing-preview-title").textContent = "Print preview";
    const autoSale = savesSaleOnPrint(bill, ctx.state.user.role), missing = missingInvoiceDocuments(bill);
    $("#billing-preview-status").textContent = bill.status === "posted" ? `Bill number ${bill.invoiceNo || bill.id} · Sale saved` : autoSale ? missing.length ? `Generate ${missing.join(" and ")}, then print to save the sale` : "Printing saves the sale before opening the browser dialog" : "Draft — confirm payment to enable automatic sales recording";
    $("#billing-preview-print").innerHTML = `${icon("print")} ${isLogin2 && autoSale ? bill.ewbNo ? "Post &amp; print invoice and e-way bill" : "Post &amp; print invoice" : bill.ewbNo ? "Print invoice &amp; e-way bill" : autoSale || bill.status === "posted" ? "Print invoice" : "Print draft"} ${printShortcut}`;
  }
  async function openPrintPreview() {
    await save(); if (paymentDirty) await savePayment();
    await renderPrintPreview();
    message(""); closeProductSearch();
    if (!$("#billing-print-area").open) $("#billing-print-area").showModal();
    $("#billing-preview-print").focus({ preventScroll: true });
  }
  if (isLogin2) $("#billing-post-sale").onclick = () => work(async () => {
    if (ewayAssessment().required && !bill?.ewbActive) { openEway(); return; }
    const desk = $(".billing-desk");
    const confirmed = await confirmDialog({
      title: "Post sale?",
      message: `Record ${money2(totals().total)} in the shared Sales Register.`,
      confirmLabel: "Post sale"
    });
    if (!confirmed || !desk.isConnected) return;
    await saveReviewedBill();
    const next = await postPendingSale(bill, ctx.state.user.role);
    await reloadRecord(next);
    message(`Sale posted · ${next.invoiceNo}`);
    $("#billing-print").focus({ preventScroll: true });
  });
  if (!isLogin1) $("#billing-print").onclick = () => work(openPrintPreview);
  if (isLogin2) $("#billing-print-original").onclick = () => work(async () => {
    if (!bill?.dual) throw new Error("Preview the regenerated bill first");
    await save();
    window.open(`#/invoice/${encodeURIComponent(bill.id)}?variant=actual`, "_blank", "noopener");
  });
  $("#billing-preview-print").onclick = () => work(async () => {
    const desk = $(".billing-desk");
    try {
      const next = await postPendingSale(bill, ctx.state.user.role);
      if (next !== bill) { bill = next; await reloadRecord(next); message("Sale saved automatically"); }
    } catch (error) {
      await reloadRecord(bill).catch(() => {});
      throw error;
    }
    const documents = $("#billing-print-content .invoice-print-bundle");
    if (!documents) throw new Error("Reload the document preview before printing");
    await printDocument(documents);
    if (desk.isConnected && bill?.status === "posted") freshBill();
  });
  function freshBill() {
    root.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
    hydrate(null); message("");
  }
  $("#billing-preview-close").onclick = () => {
    if (busy) return;
    if (bill?.status === "posted") freshBill();
    else { $("#billing-print-area").close(); ($("#billing-print") || $("#billing-save")).focus({ preventScroll: true }); }
  };
  $("#billing-print-area").oncancel = event => {
    if (busy) event.preventDefault();
    else if (bill?.status === "posted") { event.preventDefault(); freshBill(); }
  };
  $("#billing-recent").textContent = "History / drafts";
  $("#billing-recent").onclick = () => work(() => billHistory.open());
  $("#billing-clear-cart").onclick = () => {
    if (busy || readOnly() || !items.length) return;
    items = [];
    $("#billing-discount").value = "0";
    $("#billing-product-search").value = "";
    if (paymentPlan) { paymentPlan = { ...paymentPlan, needsReview: true }; paymentDirty = true; }
    closeProductSearch(); paintItems(); changed();
    $("#billing-product-search").focus({ preventScroll: true });
  };
  $("#billing-new").onclick = () => work(async () => { if (await mayReplace()) { hydrate(null); message(""); } });
  $("[data-close-extras]").onclick = () => { $("#billing-extras").hidden = true; };
  $(".billing-desk").onkeydown = event => {
    if (event.key === "Escape" && !event.target.closest("dialog")) { closeProductSearch(); root.querySelectorAll(".billing-overlay").forEach(panel => { panel.hidden = true; }); }
    if (event.key === "Enter" && !event.isComposing && !readOnly() && !busy && !$("#billing-payment-dialog").open && event.target.closest("#billing-lines") && !event.target.closest("button")) {
      event.preventDefault(); $("#billing-product-search").focus({ preventScroll: true });
    }
  };
  $("#billing-add-customer").onclick = () => customerEditor(false);
  $("#billing-view-customer").onclick = customerDetails;
  $("#billing-product-search").oninput = () => searchProducts();
  $("#billing-product-search").onfocus = () => searchProducts();
  $("#billing-product-search").onkeydown = event => {
    if (event.isComposing) return;
    if (["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) { event.preventDefault(); event.stopPropagation(); }
    if (event.key === "Escape") return closeProductSearch();
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      if ($("#billing-product-results").hidden) searchProducts();
      else { productIndex += event.key === "ArrowDown" ? 1 : -1; searchProducts(false); }
      $("#product-result-" + productIndex)?.scrollIntoView({ block: "nearest" });
    }
    if (event.key === "Enter") {
      if ($("#billing-product-results").hidden) searchProducts();
      else if (productMatches[productIndex]) addProduct(productMatches[productIndex].id);
    }
  };
  $(".billing-desk").addEventListener("click", event => { if (!event.target.closest(".billing-product-search")) closeProductSearch(); });
  $("#billing-customer").onchange = () => {
    if (paymentPlan) paymentPlan = { ...paymentPlan, needsReview: true };
    changed();
  };
  for (const id of ["billing-discount", "billing-date", "billing-notes", "billing-invoice-number"]) $("#" + id).oninput = changed;
  $("#billing-file").onchange = async event => {
    const file = event.target.files[0]; if (!file) return;
    if (file.size > 4 * 1024 * 1024) { event.target.value = ""; return toast("Attachment must be under 4 MB", "err"); }
    readingFile = true;
    try {
      fileData = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Could not read the attachment")); reader.readAsDataURL(file); });
      $("#billing-file-name").textContent = file.name; changed();
    } catch (error) { message(error.message, true); } finally { readingFile = false; }
  };
  if (ctx.query.id) {
    const data = await get(`/api/bills/${encodeURIComponent(ctx.query.id)}`); hydrate(data.bill, data.history);
  } else hydrate(null);
  if (isLogin2 && ctx.query.regenerate === "1" && !readOnly()) await work(regenerationPanel);
  if (ctx.query.history) await work(() => billHistory.open(ctx.query.history === "deleted" ? "deleted" : "drafts"));
  if (ctx.query.preview === "1" && bill) await work(openPrintPreview);
}

