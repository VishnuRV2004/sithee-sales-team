/* Value split panel: full value on the customer account, lower value on the invoice. */
import { get, post } from "../api.js";
import { esc, money, toast } from "../ui.js";

export async function mountValueSplit(root, bill, ctx) {
  const desk = root.querySelector(".billing-desk") || root;
  desk.querySelector("[data-value-split]")?.remove();
  if (ctx.state.user.role === "l2" || !bill || !(bill.canSplitValue || bill.dual)) return;
  const host = document.createElement("details");
  host.className = "card card-pad value-split";
  host.dataset.valueSplit = "";
  desk.append(host);

  const paint = async () => {
    const { dual } = await get(`/api/bills/${encodeURIComponent(bill.id)}/dual`);
    host.open = Boolean(dual) || host.open;
    host.innerHTML = '<summary class="card-title">Value split (optional)</summary>' + (dual ? applied(dual) : unsplit(bill));
    bind(dual);
  };
  const unsplit = b => `
    <div class="split-head mt-1"><span class="tiny muted">Full value ${money(b.total)} · the invoice stays below the e-way threshold</span></div>
    <label class="field"><span>Value to show on the invoice</span>
      <input class="input" id="split-target" inputmode="numeric" value="${b.total}"></label>
    <button class="btn" id="split-analyze">Analyse</button>
    <div id="split-analysis"></div>`;
  const applied = d => `
    <div class="split-head mt-1">${d.state === "pushed"
      ? `<span class="pill ok">Sales added to main · ${esc(d.mainInvoiceNo || "")}</span>`
      : `<span class="pill warn">Not yet in the sales register</span>`}</div>
    <div class="split-values">
      <div><span class="tiny muted">Full value — customer account</span><b>${money(d.actualTotal)}</b></div>
      <div><span class="tiny muted">Invoice value — books and GST</span><b>${money(d.officialTotal)}</b></div>
    </div>
    <p class="tiny muted">${esc(d.reason)} · reviewed by ${esc(d.reviewer)}</p>
    <div class="btn-row">
      <a class="btn" href="#/invoice/${bill.id}?variant=actual">Print full-value copy</a>
      <a class="btn" href="#/invoice/${bill.id}">Print tax invoice</a>
      ${d.state === "pushed" ? "" : `<button class="btn btn-primary" id="split-push">Add sale to main</button>`}
    </div>`;

  const bind = dual => {
    host.querySelector("#split-analyze")?.addEventListener("click", async () => {
      const targetTotal = Number(host.querySelector("#split-target").value);
      const box = host.querySelector("#split-analysis");
      box.innerHTML = `<p class="tiny muted">Checking stock cost and threshold…</p>`;
      try {
        const { analysis: a } = await post(`/api/bills/${bill.id}/dual/analyze`, {});
        const { preview: p } = await post(`/api/bills/${bill.id}/dual/preview`, { targetTotal });
        box.innerHTML = `
          <p class="tiny">Threshold ${money(a.threshold.limit)} · headroom ${money(p.thresholdHeadroom)} ·
            margin ${p.marginPct ?? "—"}% · reduction ${money(p.reduction)} (${p.reductionPct}%)</p>
          ${[...a.warnings, ...p.warnings].map(w => `<p class="tiny warn">${esc(w)}</p>`).join("")}
          <label class="field"><span>Reason</span><input class="input" id="split-reason" value="${esc(a.reasonDraft)}"></label>
          <label class="field"><span>Reviewer</span><input class="input" id="split-reviewer"></label>
          <button class="btn btn-primary" id="split-apply">Apply value split</button>`;
        box.querySelector("#split-apply").onclick = async () => {
          try {
            await post(`/api/bills/${bill.id}/dual/apply`, {
              targetTotal, expectedUpdatedAt: p.expectedUpdatedAt,
              reason: box.querySelector("#split-reason").value, reviewer: box.querySelector("#split-reviewer").value
            });
            toast("Value split applied");
            await ctx.refreshMeta?.();
            await paint();
          } catch (e) { toast(e.message, "err"); }
        };
      } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
    });
    host.querySelector("#split-push")?.addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await post(`/api/bills/${bill.id}/dual/push`, {});
        toast(result.message);
        await ctx.refreshMeta?.();
        await paint();
      } catch (e) { toast(e.message, "err"); button.disabled = false; }
    });
    if (dual && dual.state !== "pushed") {
      host.insertAdjacentHTML("beforeend", `<p class="tiny muted"><button class="link" id="split-undo">Undo split</button></p>`);
      host.querySelector("#split-undo").onclick = async () => {
        try { await post(`/api/bills/${bill.id}/dual/revert`, {}); toast("Value split undone"); await paint(); }
        catch (e) { toast(e.message, "err"); }
      };
    }
  };
  await paint();
}
