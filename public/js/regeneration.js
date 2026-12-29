import { post } from "./api.js";
import { esc, money, money2, openModal, toast, setBusy } from "./ui.js";

export function openRegeneration(bill, ctx, onChanged) {
  let preview = null;
  const { root, close } = openModal({
    title: "AI bill regeneration",
    subtitle: "Choose the reduced final invoice amount, including GST. Review the calculated discount before accepting.",
    size: "modal-lg",
    body: `<div class="diff-grid">
      <div class="diff-cell"><small>Original saved invoice</small><b>${money(bill.originalBill?.total ?? bill.total)}</b></div>
      <div class="diff-cell"><small>Current invoice total</small><b>${money(bill.total)}</b></div>
      <div class="diff-cell"><small>Eligibility</small><b>₹1,00,000 or more including GST</b></div>
    </div>
    <label class="field mt-2"><span>Desired final invoice total (₹, including GST) *</span><input class="input" type="number" name="targetTotal" min="1" max="${bill.total - 1}" step="1" placeholder="Enter the amount agreed with the buyer"><div class="hint">Use whole rupees, below ${money(bill.total)}. No target is chosen automatically.</div></label>
    <label class="field mt-2"><span>Reason / supporting reference *</span><textarea class="textarea" name="reason" minlength="5" maxlength="300" placeholder="Explain the agreed discount or supported correction and reference the evidence"></textarea></label>
    <label class="field mt-2"><span>Reviewed by *</span><input class="input" name="reviewer" minlength="3" maxlength="80" value="${esc(ctx.state.user.name)}"></label>
    <div class="btn-row mt-2"><button class="btn" data-preview>Preview regenerated bill</button></div>
    <div data-result class="mt-2" aria-live="polite"></div>
    <div class="alert-strip mt-2"><div>The original snapshot and every revision remain in the record. This applies a recorded invoice discount; quantities, selling rates and GST rates stay as entered. Main records must approve the revised bill before documents and posting.</div></div>`,
    footer: `<button class="btn" data-cancel>Cancel</button><button class="btn" data-accept disabled>Accept &amp; keep draft</button><button class="btn btn-primary" data-submit disabled>Accept &amp; submit for review</button>`
  });
  const target = root.querySelector("[name=targetTotal]");
  const accepts = [root.querySelector("[data-accept]"), root.querySelector("[data-submit]")];
  root.querySelector("[data-cancel]").onclick = close;
  target.oninput = () => {
    preview = null;
    accepts.forEach(button => { button.disabled = true; });
    root.querySelector("[data-result]").textContent = "Preview this amount before accepting.";
  };
  root.querySelector("[data-preview]").onclick = async event => {
    const button = event.currentTarget;
    const targetTotal = Number(target.value);
    if (!Number.isInteger(targetTotal) || targetTotal <= 0 || targetTotal >= bill.total) return toast("Enter a whole-rupee amount below the current invoice total", "err");
    preview = null;
    accepts.forEach(b => { b.disabled = true; });
    setBusy(button, true, "Calculating…");
    try {
      const res = await post(`/api/bills/${bill.id}/regeneration/preview`, { targetTotal });
      if (Number(target.value) !== targetTotal) return;
      preview = res.preview;
      const p = preview.proposed;
      root.querySelector("[data-result]").innerHTML = `<div class="card card-pad">
        <div class="detail-line"><span>Original working total</span><b>${money(preview.currentTotal)}</b></div>
        <div class="detail-line"><span>Requested / regenerated total</span><b>${money(p.total)}</b></div>
        <div class="detail-line"><span>Total reduction including GST</span><b>${money(preview.reduction)}</b></div>
        <div class="detail-line"><span>Total invoice discount before GST</span><b>${money2(p.discount)}</b></div>
        <div class="detail-line"><span>Additional discount before GST</span><b>${money2(preview.additionalDiscount)}</b></div>
        <div class="detail-line"><span>Revised taxable value</span><b>${money2(p.taxable)}</b></div>
        <div class="detail-line"><span>Revised GST</span><b>${money2(p.taxTotal)}</b></div>
        <div class="detail-line"><span>Round-off</span><b>${money2(p.roundOff)}</b></div>
        <div class="tiny muted mt-1">IRN and e-way bill requirements are assessed independently from this regeneration threshold.</div>
      </div>`;
      accepts.forEach(b => { b.disabled = false; });
    } catch (error) { root.querySelector("[data-result]").textContent = error.message; toast(error.message, "err"); }
    finally { setBusy(button, false); }
  };
  const accept = async (button, submit) => {
    if (!preview || Number(target.value) !== preview.targetTotal) return;
    const reason = root.querySelector("[name=reason]").value.trim();
    const reviewer = root.querySelector("[name=reviewer]").value.trim();
    if (reason.length < 5 || reviewer.length < 3) return toast("Enter the reduction reason and reviewer name", "err");
    accepts.forEach(b => { b.disabled = true; });
    setBusy(button, true, "Saving…");
    try {
      const res = await post(`/api/bills/${bill.id}/regeneration/accept`, {
        targetTotal: preview.targetTotal, expectedUpdatedAt: preview.expectedUpdatedAt, reason, reviewer, submit
      });
      close();
      toast(submit ? "Regenerated bill submitted to Main records" : "Regenerated draft accepted");
      await ctx.refreshMeta();
      await onChanged(res.bill);
    } catch (error) {
      toast(error.message, "err");
      setBusy(button, false);
      accepts.forEach(b => { b.disabled = false; });
    }
  };
  accepts[0].onclick = event => accept(event.currentTarget, false);
  accepts[1].onclick = event => accept(event.currentTarget, true);
}
