import { post } from "./api.js";
import { esc, icon, money, money2, toast, setBusy } from "./ui.js";

export async function setPreparationDestination(bill, destination) {
  const result = await post(`/api/bills/${encodeURIComponent(bill.id)}/preparation-destination`, {
    destination, expectedUpdatedAt: bill.updatedAt
  });
  return result.bill;
}

function revisionPriceTable(preview) {
  return `<div class="table-wrap revision-prices"><table class="table" aria-label="Revised unit prices">
    <thead><tr><th scope="col">Product</th><th scope="col" class="num">Current unit price</th><th scope="col" class="num">Revised unit price</th></tr></thead>
    <tbody>${preview.unitPrices.map(item => `<tr><td>${esc(item.description)}<small> ${item.inclusive ? "Incl. GST" : "Before GST"}</small></td>
      <td class="num">${money2(item.original)}</td><td class="num"><b>${money2(item.revised)}</b></td></tr>`).join("")}</tbody>
    </table></div>`;
}

export function openRegeneration(bill, ctx, onChanged, container = document.getElementById("view")) {
  if (container.querySelector(".revision-dialog")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "billing-payment-dialog revision-dialog";
  dialog.setAttribute("aria-labelledby", "bill-revision-title");
  dialog.innerHTML = `
    <header class="revision-header">
      <div><h2 id="bill-revision-title" tabindex="-1">Revise bill</h2><p class="muted" data-current-total>Current total <b>${money(bill.total)}</b></p></div>
      <button class="btn btn-ghost icon-btn" type="button" data-close aria-label="Close revision">${icon("x")}</button>
    </header>
    <div class="revision-body">
      <form id="bill-revision-form">
        <fieldset class="revision-fields">
          <label class="field"><span>Amount type</span><select class="select" name="mode"><option value="target">Final total</option><option value="reduction">Reduce by</option></select></label>
          <label class="field"><span data-amount-label>Final total including GST (₹)</span><input class="input num" name="amount" type="number" min="1" max="${bill.total - 1}" step="1" required autofocus></label>
          <label class="field revision-reason"><span>Reason</span><textarea class="textarea" name="reason" rows="2" minlength="5" maxlength="300" placeholder="E.g. Bulk pricing agreed with customer" required></textarea></label>
          <label class="field"><span>Reviewed by</span><input class="input" name="reviewer" value="${esc(ctx.state.user.name)}" minlength="3" maxlength="80" required></label>
        </fieldset>
      </form>
      <div data-review hidden></div>
      <p class="form-error" role="alert" data-error hidden></p>
    </div>
    <footer class="revision-footer">
      <div class="revision-actions" data-edit-actions><button class="btn btn-primary" type="submit" form="bill-revision-form">Preview changes</button></div>
      <div data-review-actions hidden>
        <p class="tiny muted">Sharing makes the draft visible in Main records for posting.</p>
        <div class="revision-actions">
          <button class="btn btn-ghost" type="button" data-back>Edit revision</button>
          <button class="btn" type="button" data-destination="prep">Keep in Bill Preparation</button>
          <button class="btn btn-primary" type="button" data-destination="main">Share with Main records</button>
        </div>
      </div>
    </footer>`;
  container.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const form = $("form");
  const { mode, amount, reason, reviewer } = form.elements;
  const review = $("[data-review]");
  const error = $("[data-error]");
  const path = `/api/bills/${encodeURIComponent(bill.id)}/regeneration`;
  let preview, busy = false;

  function showReview(show) {
    form.hidden = $("[data-edit-actions]").hidden = $("[data-current-total]").hidden = show;
    review.hidden = $("[data-review-actions]").hidden = !show;
    error.hidden = true;
    const heading = $("#bill-revision-title");
    heading.textContent = show ? "Review revised bill" : "Revise bill";
    $(".revision-body").scrollTop = 0;
    (show ? heading : amount).focus();
  }

  async function run(button, label, action) {
    if (busy) return;
    busy = true;
    error.hidden = true;
    $("fieldset").disabled = true;
    dialog.querySelectorAll("button").forEach(control => { control.disabled = true; });
    setBusy(button, true, label);
    try { await action(); }
    catch (err) {
      if (dialog.open) {
        error.textContent = err.message;
        error.hidden = false;
        error.scrollIntoView({ block: "nearest" });
      } else if (container.isConnected) toast(err.message, "err");
    } finally {
      busy = false;
      $("fieldset").disabled = false;
      dialog.querySelectorAll("button").forEach(control => { control.disabled = false; });
      setBusy(button, false);
    }
  }

  dialog.onclose = () => dialog.remove();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  $("[data-close]").onclick = () => dialog.close();
  $("[data-back]").onclick = () => showReview(false);
  mode.onchange = () => { $("[data-amount-label]").textContent = mode.value === "reduction" ? "Reduction including GST (₹)" : "Final total including GST (₹)"; };
  form.onsubmit = event => {
    event.preventDefault();
    if (reason.value.trim().length < 5 || reviewer.value.trim().length < 3) {
      error.textContent = "Enter a reason and reviewer name before previewing.";
      error.hidden = false;
      return;
    }
    const targetTotal = mode.value === "reduction" ? bill.total - amount.valueAsNumber : amount.valueAsNumber;
    run($("[type=submit]"), "Calculating…", async () => {
      ({ preview } = await post(`${path}/preview`, { targetTotal }));
      if (!dialog.isConnected) return;
      const p = preview.proposed;
      review.innerHTML = `
        <dl class="revision-totals">
          <div><dt>Current total</dt><dd>${money(preview.currentTotal)}</dd></div>
          <div><dt>Revised total</dt><dd>${money(p.total)}</dd></div>
          <div><dt>Reduction</dt><dd>${money(preview.reduction)}</dd></div>
        </dl>
        ${revisionPriceTable(preview)}
        <details class="revision-tax">
          <summary>Tax and discounts</summary>
          <dl>
            <div class="detail-line"><dt>Taxable value</dt><dd>${money2(p.taxable)}</dd></div>
            <div class="detail-line"><dt>GST</dt><dd>${money2(p.taxTotal)}</dd></div>
            <div class="detail-line"><dt>Discount before GST</dt><dd>${money2(p.discount)}</dd></div>
            ${preview.additionalDiscount ? `<div class="detail-line"><dt>Rounding discount</dt><dd>${money2(preview.additionalDiscount)}</dd></div>` : ""}
            <div class="detail-line"><dt>Round-off</dt><dd>${money2(p.roundOff)}</dd></div>
          </dl>
        </details>`;
      showReview(true);
    });
  };
  dialog.querySelectorAll("[data-destination]").forEach(button => {
    button.onclick = () => run(button, "Saving…", async () => {
      const destination = button.dataset.destination;
      const result = await post(`${path}/accept`, {
        targetTotal: preview.targetTotal, expectedUpdatedAt: preview.expectedUpdatedAt,
        reason: reason.value.trim(), reviewer: reviewer.value.trim(), destination
      });
      if (!dialog.isConnected) return;
      dialog.close();
      toast(destination === "main" ? "Revised draft shared with Main records" : "Revised draft kept in Bill Preparation");
      await onChanged(result.bill);
    });
  });
  dialog.showModal();
}
