/* Bill record — review, documents, tax detail and audit trail. */

import { get, post } from "../api.js";
import { openRegeneration } from "../regeneration.js";
import { mountValueSplit } from "./value-split.js";
import { showRevisionDetails, historyForRole, workspaceText } from "../presentation.js";
import { activityTimeline } from "../activity-timeline.js";
import {
  esc, money, money2, num, fmtDate, fmtDateTime, statusPill, docChip, icon, paymentTypeLabel,
  openModal, confirmDialog, toast, emptyState, setBusy, fieldErr, todayISO
} from "../ui.js";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "items", label: "Items & tax" },
  { id: "documents", label: "Documents" },
  { id: "history", label: "History" }
];

export async function render(root, ctx) {
  const id = ctx.params.id;
  let data;
  try {
    data = await get(`/api/bills/${id}`);
  } catch (e) {
    root.innerHTML = `<div class="card card-pad"><h2>Bill not found</h2><p class="muted mt-1">${esc(e.message)}</p><p class="mt-2"><a class="btn" href="#/bills">Back to register</a></p></div>`;
    return;
  }
  let activeTab = ctx.query.tab || "overview";
  const role = ctx.state.user.role;
  const showRevisions = showRevisionDetails(role);
  const company = ctx.state.company;

  const paint = (tab = activeTab) => {
    activeTab = tab;
    const b = data.bill;
    const h = historyForRole(data.history, role).slice().reverse();
    const a = b.assessment;
    const canReview = role === "l1" && b.status === "awaiting";
    const canSubmit = ["l1", "l2"].includes(role) && b.status === "preparing";
    const canEdit = canSubmit && !b.activeRegenerationId;
    const posted = b.status === "posted";
    const irnCancellable = role === "l1" && b.irn && b.irnStatus === "ACT" && withinHours(b.ackDt, ctx.state.meta?.thresholds?.irnCancelHours || 24);
    const ewbCancellable = role === "l1" && b.ewbActive && b.ewbStatus === "ACT";
    const ewbValidMs = b.ewbValidTill ? new Date(b.ewbValidTill).getTime() : 0;
    const canExtend = ewbCancellable && Date.now() >= ewbValidMs - 8 * 3600 * 1000 && Date.now() <= ewbValidMs + 8 * 3600 * 1000;

    root.innerHTML = `
      <div class="bill-head">
        <div>
          <div class="flex wrap" style="gap:10px">
            <div class="bill-id">${esc(b.invoiceNo || b.id)}</div>
            ${statusPill(b.status)}
            ${showRevisions && b.aiRevised ? '<span class="pill gold">AI-assisted draft</span>' : ""}
            ${b.ewbExpired ? '<span class="pill danger">e-Way expired</span>' : ""}
          </div>
          <div class="bill-meta">
            <span class="mono">${esc(b.id)}</span>
            <span>${esc(b.customerName)}</span>
            <span>${b.registered ? `<span class="mono">${esc(b.customerGstin)}</span>` : "Unregistered buyer"}</span>
            <span>${fmtDate(b.invoiceDate)}</span>
            <span>Place of supply ${esc(stateName(b.placeOfSupply))} (${esc(b.placeOfSupply)})</span>
          </div>
        </div>
        <div class="bill-actions">
          ${canEdit ? `<a class="btn" href="#/new-bill?id=${b.id}">${icon("edit")} Edit draft</a>` : ""}
          ${canEdit && role === "l2" ? `<button class="btn" id="ai-btn">${icon("sparkles")} AI assist</button>` : ""}
          ${role === "l2" && b.canRegenerate ? `<button class="btn btn-primary" id="regenerate-btn">${icon("sparkles")} AI regenerate bill</button>` : ""}
          ${role === "l2" && b.status === "preparing" && b.activeRegenerationId ? `<button class="btn" id="discard-regeneration">Discard regenerated draft</button>` : ""}
          ${b.ewbNo ? `<a class="btn" href="#/eway-bill/${encodeURIComponent(b.id)}?print=1">${icon("print")} Print E-way Bill</a>` : ""}
          ${canSubmit ? `<button class="btn btn-primary" id="submit-btn">${icon("arrowRight")} Submit for review</button>` : ""}
          ${canReview ? `<button class="btn" id="return-btn">Return</button><button class="btn btn-primary" id="approve-btn">${icon("check")} Approve</button>` : ""}
          ${b.canGenerateIrn ? `<button class="btn btn-primary" id="irn-btn">${icon("shield")} Generate e-invoice</button>` : ""}
          ${b.canGenerateEwb ? `<button class="btn ${b.canGenerateIrn ? "" : "btn-primary"}" id="ewb-btn">${icon("truck")} Generate e-way bill</button>` : ""}
          ${role === "l1" && b.status === "approved" ? `<button class="btn btn-primary" id="post-btn" ${b.canPost ? "" : "disabled"} title="${b.canPost ? "" : esc(postBlockReason(b))}">Post sale</button>` : ""}
          <a class="btn" href="#/invoice/${b.id}" target="_blank" rel="noopener">${icon("print")} ${posted ? 'Print invoice' : 'Print draft'}</a>
          ${posted && ['l1','l3','admin'].includes(role) ? `<a class="btn" href="#/accounts?type=customer&id=${encodeURIComponent(b.customerId || 'name:' + b.customerName)}">${icon('bank')} Customer account</a>` : ''}
          ${role === "l1" && posted ? `<button class="btn" id="cn-btn">${icon("invoice")} Credit note</button>` : ""}
          ${irnCancellable ? `<button class="btn btn-outline-danger" id="cancel-irn">Cancel IRN</button>` : ""}
          ${ewbCancellable ? `<button class="btn" id="extend-btn" ${canExtend ? "" : "disabled"} title="${canExtend ? "" : "Extension opens 8 hours before expiry"}">${icon("calendar")} Extend e-way</button><button class="btn btn-outline-danger" id="cancel-ewb">Cancel e-way</button>` : ""}
          ${ewbCancellable ? `<button class="btn" id="transporter-btn">${icon("truck")} Update transporter</button>` : ""}
        </div>
      </div>

      <div class="summary-strip">
        <div class="summary-cell accent"><small>Working value</small><b>${money(b.taxable)}</b><div class="tiny muted">taxable</div></div>
        <div class="summary-cell"><small>GST</small><b>${money(b.taxTotal)}</b><div class="tiny muted">CGST ${money2(b.cgst)} · SGST ${money2(b.sgst)} · IGST ${money2(b.igst)}</div></div>
        <div class="summary-cell"><small>Invoice total</small><b>${money(b.total)}</b><div class="tiny muted">round-off ${money2(b.roundOff)}</div></div>
        ${showRevisions ? `<div class="summary-cell"><small>Source bill</small><b>${money(b.sourceValue)}</b><div class="tiny muted">${b.aiRevised ? "original preserved" : "unchanged"}</div></div>` : `<div class="summary-cell"><small>Discount</small><b>${money2(b.discount)}</b><div class="tiny muted">included in taxable value</div></div>`}
      </div>

      <div class="tabs" id="tabs">
        ${TABS.map(t => {
          const docCount = (b.irn ? 1 : 0) + (b.ewbNo ? 1 : 0);
          const badge = t.id === "documents" && docCount ? ` <span class="pill info" style="padding:0 6px">${docCount}</span>` : "";
          return `<button class="tab ${t.id === activeTab ? "on" : ""}" data-tab="${t.id}">${t.label}${badge}</button>`;
        }).join("")}
      </div>

      <div id="tab-body">${tabHtml(tab, b, h, a, role, posted, canReview)}</div>

      <div class="flex-between mt-2" style="flex-wrap:wrap">
        <a class="link" href="#/bills">← Back to sales register</a>
        <span class="tiny muted">Created ${fmtDateTime(b.createdAt)} · Last updated ${fmtDateTime(b.updatedAt)}</span>
      </div>`;

    bind();
    mountValueSplit(root, b, ctx).catch(() => {});
  };

  function stateName(code) {
    return (ctx.state.meta?.states || {})[code] || "Other territory";
  }

  function postBlockReason(b) {
    const missing = [];
    if (b.assessment.einvRequired && !b.irnActive) missing.push("e-invoice (IRN)");
    if (b.assessment.ewbRequired && !b.ewbActive) missing.push(b.ewbExpired ? "valid e-way bill" : "e-way bill");
    return missing.length ? `Missing: ${missing.join(", ")}` : "";
  }

  function withinHours(dt, hours) {
    if (!dt) return false;
    const t = new Date(String(dt).replace(" ", "T")).getTime();
    return Date.now() - t <= hours * 3600 * 1000;
  }

  function tabHtml(tab, b, h, a, role, posted, canReview) {
    if (tab === "items") return itemsTab(b);
    if (tab === "history") return historyTab(h);
    if (tab === "documents") return documentsTab(b, posted);
    return overviewTab(b, h, a, role, posted, canReview);
  }

  function overviewTab(b, h, a, role, posted, canReview) {
    const note = b.status === "awaiting"
      ? `<div class="alert-strip">${icon("info")}<div><b>Awaiting review.</b> Main records can approve this draft, return it for correction, or generate documents after approval.</div></div>`
      : b.status === "approved"
        ? `<div class="alert-strip ok">${icon("check")}<div><b>Approved.</b> ${b.canPost ? "All required documents are ready — post to the immutable register." : "Generate the required GST documents to post this sale."}</div></div>`
        : b.status === "posted"
          ? `<div class="alert-strip ok">${icon("shield")}<div><b>Issued record.</b> This sale is locked without modification. Later changes are recorded as separate credit notes.</div></div>`
          : `<div class="alert-strip">${icon("edit")}<div><b>Draft in preparation.</b> Prepare the bill and submit it for review.</div></div>`;

    return `
      ${note}
      ${showRevisions && b.aiRevised ? `<div class="ai-note mt-2">${icon("sparkles")}<div><b>${b.activeRegenerationId ? "Regenerated bill awaiting the normal approval workflow" : "AI-assisted revision applied in Bill preparation"}</b>Reason: ${esc(b.aiReason)} · Reviewed by ${esc(workspaceText(b.aiReviewer))}<div class="tiny mt-1">Original source taxable value ${money(b.sourceValue)} · working taxable value ${money(b.taxable)}${b.activeRegenerationId ? ` · Before regeneration ${money(b.aiAnalysis.originalTotal)} · revised total ${money(b.total)}` : ""}</div></div></div>` : ""}
      ${showRevisions && b.regenerations.length ? `<div class="card card-pad mt-2">
        <div class="card-title">Regeneration history</div>${b.regenerations.map(r => `
          <details class="ops-record-more mt-2"><summary>${money(r.before.total)} → ${money(r.target_total)} · ${r.discarded_at ? "Discarded" : "Accepted"} · ${fmtDateTime(r.created_at)}</summary>
            <div class="ops-disclosure-body"><p>${esc(r.reason)}</p><dl class="ops-record-totals">
              <div><dt>Reviewer</dt><dd>${esc(workspaceText(r.reviewer))}</dd></div>
              <div><dt>Operator</dt><dd>${esc(r.created_by)}</dd></div>
              <div><dt>Discount before / after</dt><dd>${money2(r.before.discount)} / ${money2(r.after.discount)}</dd></div>
              <div><dt>GST before / after</dt><dd>${money2(r.before.cgst + r.before.sgst + r.before.igst)} / ${money2(r.after.cgst + r.after.sgst + r.after.igst)}</dd></div>
            </dl></div>
          </details>`).join("")}
      </div>` : ""}
      ${showRevisions && b.originalBill ? `<details class="card card-pad ops-record-more mt-2">
        <summary>Original saved bill · ${money(b.originalBill.total)} including GST</summary>
        <div class="ops-disclosure-body"><p>${esc(b.originalBill.customer_name)} · ${fmtDate(b.originalBill.invoice_date)}</p>
          ${JSON.parse(b.originalBill.items).map(it => `<div class="detail-line"><span>${esc(it.description)} · ${esc(it.qty)} × ${money2(it.rate)}</span><b>${money2(it.amount)}</b></div>`).join("")}
          <dl class="ops-record-totals"><div><dt>Original taxable value</dt><dd>${money2(b.originalBill.taxable)}</dd></div>
            <div><dt>Original invoice total</dt><dd>${money(b.originalBill.total)}</dd></div></dl>
        </div></details>` : ""}
      <div class="grid-2 mt-3">
        <div class="stack">
          <div class="card card-pad">
            <div class="card-title">GST assessment</div>
            <div class="card-sub mb-2">Evaluated independently for this bill</div>
            <div class="stat-line"><div><b>e-Invoice (IRN)</b><div class="tiny muted">${esc(a.einvReason)}</div></div><span class="pill ${a.einvRequired ? "warn" : "ok"}">${a.einvRequired ? "Required" : "Not required"}</span></div>
            <div class="stat-line"><div><b>e-Way bill</b><div class="tiny muted">${esc(a.ewbReason)}</div></div><span class="pill ${a.ewbRequired ? "warn" : "ok"}">${a.ewbRequired ? "Required" : "Not required"}</span></div>
            ${a.reviewFlag ? `<div class="alert-strip mt-1">${icon("warning")}<div>Unregistered bill above ₹${a.reviewThreshold.toLocaleString("en-IN")} — review flag. It does not change document eligibility.</div></div>` : ""}
          </div>

          <div class="card card-pad">
            <div class="card-title">Documents</div>
            <div class="card-sub mb-2">IRN and e-way bill status</div>
            <div class="doc-grid">
              <div class="doc-card">
                <div class="head"><span class="name">e-Invoice</span>${docChip("irn", b)}</div>
                <div class="num-line">${b.irn ? esc(b.irn.slice(0, 20)) + "…" : "—"}</div>
                <div class="muted">${b.irn ? `Ack ${esc(b.ackNo)} · ${fmtDateTime(b.ackDt)}` : a.einvRequired ? "Not generated yet" : "Not applicable"}</div>
              </div>
              <div class="doc-card">
                <div class="head"><span class="name">e-Way bill</span>${docChip("ewb", b)}</div>
                <div class="num-line">${b.ewbNo ? esc(b.ewbNo) : "—"}</div>
                <div class="muted">${b.ewbNo ? `${fmtDateTime(b.ewbDt)} · valid till ${fmtDateTime(b.ewbValidTill)}` : a.ewbRequired ? "Not generated yet" : "Not required"}</div>
              </div>
            </div>
            ${b.transporter ? `<div class="detail-line mt-2"><span>Transporter</span><b>${esc(b.transporter.name)}${b.transporter.vehicle ? " · " + esc(b.transporter.vehicle) : ""}</b></div>` : ""}
          </div>

          <div class="card card-pad">
            <div class="card-title">Bill details</div>
            <div class="detail-line mt-1"><span>Customer</span><b>${esc(b.customerName)}</b></div>
            <div class="detail-line"><span>Registration</span><b>${b.registered ? `<span class="mono">${esc(b.customerGstin)}</span>` : "Unregistered"}</b></div>
            <div class="detail-line"><span>Place of supply</span><b>${esc(stateName(b.placeOfSupply))} (${esc(b.placeOfSupply)})</b></div>
            <div class="detail-line"><span>Invoice date</span><b>${fmtDate(b.invoiceDate)}</b></div>
            <div class="detail-line"><span>Payment type</span><b>${esc(paymentTypeLabel(b.paymentPlan?.method) || "Not selected")}${b.paymentPlan?.needsReview ? ' <span class="pill warn">Needs review</span>' : ""}</b></div>
            ${b.paymentPlan?.parts?.length > 1 ? `<div class="detail-line"><span>Payment breakdown</span><b>${b.paymentPlan.parts.map(part => `${esc(paymentTypeLabel(part.method) || part.method)} ${money2(part.amount)}`).join(" · ")}</b></div>` : ""}
            <div class="detail-line"><span>Payment terms</span><b>${esc(b.paymentTerms || "—")}</b></div>
            ${b.notes ? `<div class="detail-line"><span>Notes</span><b>${esc(b.notes)}</b></div>` : ""}
            <div class="detail-line"><span>Prepared by</span><b>${esc(b.createdBy)}</b></div>
            ${b.reviewedBy ? `<div class="detail-line"><span>Reviewed by</span><b>${esc(b.reviewedBy)} · ${fmtDateTime(b.reviewedAt)}</b></div>` : ""}
            ${b.originalFile ? `<div class="detail-line"><span>Original bill</span><b><a class="link" href="/api/bills/${b.id}/file" target="_blank">View attachment</a></b></div>` : ""}
          </div>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-title">Totals</div>
            <div class="detail-line mt-1"><span>Taxable value</span><b>${money2(b.taxable)}</b></div>
            ${b.cgst ? `<div class="detail-line"><span>CGST</span><b>${money2(b.cgst)}</b></div>` : ""}
            ${b.sgst ? `<div class="detail-line"><span>SGST</span><b>${money2(b.sgst)}</b></div>` : ""}
            ${b.igst ? `<div class="detail-line"><span>IGST</span><b>${money2(b.igst)}</b></div>` : ""}
            ${b.discount ? `<div class="detail-line"><span>Discount</span><b>${money2(b.discount)}</b></div>` : ""}
            <div class="detail-line"><span>Round-off</span><b>${money2(b.roundOff)}</b></div>
            <div class="detail-line"><span>Invoice total</span><b class="strong">${money(b.total)}</b></div>
            ${b.creditNoteTotal ? `<div class="detail-line"><span>Credit notes</span><b style="color:var(--danger)">−${money(b.creditNoteTotal)}</b></div><div class="detail-line"><span>Net invoiced</span><b class="strong">${money(b.netTotal)}</b></div>` : ""}
          </div>
          <div class="card card-pad">
            <h2 class="card-title">Timeline</h2>
            <div class="card-sub mb-2">Recent bill activity</div>
            ${activityTimeline(h.slice(0, 6))}
            ${h.length ? '<button class="btn btn-sm mt-2" data-tab-link="history">Full history</button>' : ""}
          </div>
        </div>
      </div>`;
  }

  function itemsTab(b) {
    const rows = b.items.map(it => `
      <tr>
        <td>${it.slNo || ""}</td>
        <td><b>${esc(it.description)}</b><div class="tiny muted mono">HSN ${esc(it.hsn)} · ${esc(it.unit)}</div></td>
        <td class="num">${num(it.qty)}</td>
        <td class="num">${num(it.rate)}</td>
        <td class="num">${money2(it.discount || 0)}</td>
        <td class="num">${money2(it.taxable)}</td>
        <td class="num">${it.cgstAmount ? num(it.cgstRate) + "% / " + money2(it.cgstAmount) : "—"}</td>
        <td class="num">${it.sgstAmount ? num(it.sgstRate) + "% / " + money2(it.sgstAmount) : "—"}</td>
        <td class="num">${it.igstAmount ? num(it.igstRate) + "% / " + money2(it.igstAmount) : "—"}</td>
        <td class="num strong">${money2(it.amount)}</td>
      </tr>`).join("");
    return `<div class="stack">
      <div class="items-card">
        <div class="items-head"><div><div class="card-title">Line items</div><div class="card-sub">${b.items.length} item${b.items.length === 1 ? "" : "s"} · HSN and GST rate per line</div></div><span class="pill muted">${b.igst ? "IGST" : "CGST + SGST"}</span></div>
        <div class="items-body"><table class="item-table">
          <thead><tr><th>#</th><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Discount</th><th class="num">Taxable</th><th class="num">CGST</th><th class="num">SGST</th><th class="num">IGST</th><th class="num">Amount</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>
      <div class="${showRevisions ? "grid-3" : "grid-2"}">
        <div class="card card-pad">
          <div class="card-title">Tax summary</div>
          <div class="tax-head mt-2">
            <div><small>CGST</small><b>${money2(b.cgst)}</b></div>
            <div><small>SGST</small><b>${money2(b.sgst)}</b></div>
            <div><small>IGST</small><b>${money2(b.igst)}</b></div>
          </div>
          <div class="detail-line mt-2"><span>Taxable value</span><b>${money2(b.taxable)}</b></div>
          <div class="detail-line"><span>Total GST</span><b>${money2(b.taxTotal)}</b></div>
          <div class="detail-line"><span>Round-off</span><b>${money2(b.roundOff)}</b></div>
          <div class="detail-line"><span>Invoice total</span><b>${money(b.total)}</b></div>
        </div>
        ${showRevisions ? `<div class="card card-pad">
          <div class="card-title">Source vs working value</div>
          <div class="detail-line mt-1"><span>Original source bill</span><b>${money(b.sourceValue)}</b></div>
          <div class="detail-line"><span>Working taxable value</span><b>${money(b.taxable)}</b></div>
          <div class="detail-line"><span>Variance</span><b style="color:${b.taxable > b.sourceValue ? "var(--ok)" : b.taxable < b.sourceValue ? "var(--danger)" : "var(--ink-3)"}">${b.taxable === b.sourceValue ? "—" : (b.taxable > b.sourceValue ? "+" : "−") + money(Math.abs(b.taxable - b.sourceValue))}</b></div>
          <p class="help-note mt-1">The original bill is preserved unchanged. A revised draft is reviewed and approved separately, then posted as the official sale.</p>
        </div>` : ""}
        <div class="card card-pad">
          <div class="card-title">Supply and tax type</div>
          <div class="detail-line mt-1"><span>Place of supply</span><b>${esc(stateName(b.placeOfSupply))} (${esc(b.placeOfSupply)})</b></div>
          <div class="detail-line"><span>Tax type</span><b>${b.igst ? "IGST · inter-state" : "CGST + SGST · intra-state"}</b></div>
          <div class="detail-line"><span>E-way bill</span><b>${b.assessment.ewbRequired ? "Required" : "Not required"}</b></div>
          <div class="detail-line"><span>IRN</span><b>${b.assessment.einvRequired ? "Required" : "Not required"}</b></div>
          <div class="alert-strip mt-1">${icon("info")}<div class="tiny">Tax is computed per line on the discounted value and rounded to two decimals.</div></div>
        </div>
      </div>
    </div>`;
  }

  function documentsTab(b, posted) {
    const irn = b.irn;
    const ewb = b.ewbNo;
    return `<div class="grid-2">
      <div class="stack">
        <div class="card card-pad">
          <div class="spread"><div class="card-title">e-Invoice (IRN)</div>${docChip("irn", b)}</div>
          ${irn ? `
            <div class="detail-line mt-2"><span>IRN</span><b class="mono" style="word-break:break-all">${esc(irn)}</b></div>
            <div class="detail-line"><span>Acknowledgement</span><b class="mono">${esc(b.ackNo)}</b></div>
            <div class="detail-line"><span>Ack date</span><b>${fmtDateTime(b.ackDt)}</b></div>
            <div class="detail-line"><span>Status</span><b>${esc(b.irnStatus || "—")}</b></div>
            ${b.signedQr ? `<div class="mt-2" style="text-align:center"><img src="/api/bills/${b.id}/qr.svg" alt="Signed QR code" style="width:130px;height:130px;border:1px solid var(--border);border-radius:8px;background:#fff;padding:6px"><div class="tiny muted">Signed QR — scan to verify</div></div>` : ""}
            ${b.irnPayload ? `<details class="mt-2"><summary class="tiny muted" style="cursor:pointer">IRN request payload</summary><pre class="audit-json">${esc(JSON.stringify(b.irnPayload, null, 2))}</pre></details>` : ""}
          ` : `<p class="muted mt-2">${b.assessment.einvRequired ? (b.status === "awaiting" ? "Approve the bill first, then generate the e-invoice." : "Not generated yet. Use “Generate e-invoice” in the actions above.") : "Not required — the buyer is unregistered (B2C)."}</p>`}
        </div>

        <div class="card card-pad">
          <div class="spread"><div class="card-title">e-Way bill</div>${docChip("ewb", b)}</div>
          ${ewb ? `
            <div class="detail-line mt-2"><span>E-way bill no.</span><b class="mono">${esc(b.ewbNo)}</b></div>
            <div class="detail-line"><span>Generated</span><b>${fmtDateTime(b.ewbDt)}</b></div>
            <div class="detail-line"><span>Valid till</span><b style="color:${b.ewbExpired ? "var(--danger)" : "var(--ink)"}">${fmtDateTime(b.ewbValidTill)}${b.ewbExpired ? " · expired" : ""}</b></div>
            <div class="detail-line"><span>Status</span><b>${esc(b.ewbStatus || "—")}</b></div>
            ${b.transporter ? `
              <div class="detail-line"><span>Transporter</span><b>${esc(b.transporter.name)}</b></div>
              <div class="detail-line"><span>Vehicle</span><b class="mono">${esc(b.transporter.vehicle)}</b></div>
              <div class="detail-line"><span>Distance</span><b>${esc(b.transporter.distance)} km · ${b.ewbValidityDays || 1} day validity</b></div>` : ""}
          ` : `<p class="muted mt-2">${b.assessment.ewbRequired ? "Not generated yet." : esc(b.assessment.ewbReason)}</p>`}
        </div>
      </div>

      <div class="stack">
        <div class="card card-pad">
          <div class="spread"><div class="card-title">Credit notes</div><span class="pill ${b.creditNotes.length ? "warn" : "muted"}">${b.creditNotes.length}</span></div>
          <div class="card-sub mb-2">Separate and traceable — the original invoice is untouched</div>
          ${b.creditNotes.length ? b.creditNotes.map(cn => `
            <div class="detail-line"><span><b class="mono">${esc(cn.cn_no)}</b><div class="tiny muted">${fmtDate(cn.created_at)} · ${esc(cn.reason)}</div></span><b style="color:var(--danger)">−${money(cn.amount)}</b></div>
            <div class="flex-between mb-1"><span class="tiny muted">IRN: ${cn.irn ? esc(cn.irn.slice(0, 18)) + "…" : "not generated"}</span>${role === "l1" && !cn.irn && b.irnStatus === "ACT" ? `<button class="btn btn-xs" data-cn-irn="${esc(cn.id)}">Generate IRN</button>` : ""}</div>
          `).join("") : `<p class="muted">No credit notes linked.</p>`}
          ${b.creditNoteTotal ? `<div class="detail-line"><span>Total adjustments</span><b style="color:var(--danger)">−${money(b.creditNoteTotal)}</b></div><div class="detail-line"><span>Net invoiced</span><b>${money(b.netTotal)}</b></div>` : ""}
        </div>

        <div class="card card-pad">
          <div class="card-title">Document state</div>
          <div class="alert-strip ${b.canPost ? "ok" : ""} mt-2">${icon(b.canPost ? "check" : "warning")}<div><b>${posted ? "Posted" : b.canPost ? "Ready to post" : "Posting blocked"}</b><div>${posted ? "This is an immutable issued record." : postBlockReason(b) || "All documents ready."}</div></div></div>
          <div class="stat-line"><span>IRN required</span><b>${b.assessment.einvRequired ? "Yes" : "No"}</b></div>
          <div class="stat-line"><span>E-way bill required</span><b>${b.assessment.ewbRequired ? "Yes" : "No"}</b></div>
          <div class="stat-line"><span>Transporter assigned</span><b>${b.transporter ? esc(b.transporter.name) : "No"}</b></div>
        </div>
      </div>
    </div>`;
  }

  function historyTab(h) {
    return `<div class="card card-pad">
      <h2 class="card-title" id="transaction-history-title" tabindex="-1">Transaction history</h2>
      <div class="card-sub mb-2">Newest activity first</div>
      ${activityTimeline(h)}
    </div>`;
  }

  function bind() {
    root.querySelectorAll("#tabs .tab").forEach(tab => {
      tab.onclick = () => paint(tab.dataset.tab);
    });
    root.querySelectorAll("[data-tab-link]").forEach(btn => {
      btn.onclick = () => {
        paint(btn.dataset.tabLink);
        if (btn.dataset.tabLink === "history") root.querySelector("#transaction-history-title").focus();
      };
    });

    const approve = root.querySelector("#approve-btn");
    if (approve) approve.onclick = () => approveModal();
    const ret = root.querySelector("#return-btn");
    if (ret) ret.onclick = () => returnModal();
    const submit = root.querySelector("#submit-btn");
    if (submit) submit.onclick = () => doSubmit(submit);
    const ai = root.querySelector("#ai-btn");
    if (ai) ai.onclick = () => aiModal();
    const regenerate = root.querySelector("#regenerate-btn");
    if (regenerate) regenerate.onclick = () => openRegeneration(data.bill, ctx, () => reload("overview"));
    const discard = root.querySelector("#discard-regeneration");
    if (discard) discard.onclick = async () => {
      if (!await confirmDialog({ title: "Discard regenerated draft?", message: "Restore the bill values from before regeneration. The revision history will be retained.", confirmLabel: "Discard draft" })) return;
      try {
        await post(`/api/bills/${id}/regeneration/discard`);
        await reload("overview"); await ctx.refreshMeta(); toast("Original working bill restored");
      } catch (error) { toast(error.message, "err"); }
    };
    const irn = root.querySelector("#irn-btn");
    if (irn) irn.onclick = () => doIrn(irn);
    const ewbBtn = root.querySelector("#ewb-btn");
    if (ewbBtn) ewbBtn.onclick = () => ewbModal();
    const post = root.querySelector("#post-btn");
    if (post && !post.disabled) post.onclick = () => doPost(post);
    const cn = root.querySelector("#cn-btn");
    if (cn) cn.onclick = () => cnModal();
    const cancelIrn = root.querySelector("#cancel-irn");
    if (cancelIrn) cancelIrn.onclick = () => cancelIrnModal();
    const cancelEwb = root.querySelector("#cancel-ewb");
    if (cancelEwb) cancelEwb.onclick = () => cancelEwbModal();
    const extend = root.querySelector("#extend-btn");
    if (extend) extend.onclick = () => extendModal();
    const transp = root.querySelector("#transporter-btn");
    if (transp) transp.onclick = () => transporterModal();
    root.querySelectorAll("[data-cn-irn]").forEach(btn => {
      btn.onclick = async () => {
        try {
          const res = await post(`/api/bills/${data.bill.id}/credit-note/${btn.dataset.cnIrn}/irn`);
          toast("Credit note IRN generated", "ok", res.creditNote.irn.slice(0, 20) + "…");
          await reload("documents");
        } catch (e) { toast(e.message, "err"); }
      };
    });
  }

  async function reload(tab) {
    data = await get(`/api/bills/${id}`);
    paint(tab || activeTab);
  }

  async function doSubmit(btn) {
    setBusy(btn, true, "Submitting…");
    try {
      const res = await post(`/api/bills/${id}/submit`);
      toast("Submitted to Main records");
      data.bill = res.bill;
      paint("overview");
      ctx.refreshMeta();
    } catch (e) { toast(e.message, "err"); setBusy(btn, false); }
  }

  function approveModal() {
    const { root: m, close } = openModal({
      title: "Approve draft",
      subtitle: `Approve ${data.bill.id} and reserve the invoice number.`,
      body: `<div class="review-callout"><div class="grow"><b>${esc(data.bill.customerName)}</b><div class="tiny muted">Working value ${money(data.bill.taxable)} + GST ${money(data.bill.taxTotal)}</div></div><div class="amount">${money(data.bill.total)}</div></div>
        <div class="field mt-2"><span>Approval note (optional)</span><textarea class="textarea" name="note" placeholder="Verified against purchase order / rate contract"></textarea></div>
        ${data.bill.assessment.einvRequired ? `<div class="alert-strip">${icon("info")}<div>After approval, generate the e-invoice and e-way bill, then post the sale.</div></div>` : ""}`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>Approve draft</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      setBusy(e.target, true, "Approving…");
      try {
        const res = await post(`/api/bills/${id}/approve`, { note: m.querySelector("[name=note]").value });
        close();
        toast("Approved — invoice " + res.bill.invoiceNo + " reserved");
        data.bill = res.bill;
        paint("documents");
        ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  function returnModal() {
    const { root: m, close } = openModal({
      title: "Return to bill preparation",
      subtitle: "The draft goes back to Bill preparation for correction. Nothing is deleted.",
      body: `<div class="field"><span>Reason <span class="required">*</span></span><textarea class="textarea" name="reason" placeholder="e.g. GST rate on two items does not match the product master"></textarea><div class="hint">At least 5 characters. The reason is recorded in the audit trail.</div></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-danger" data-ok>Return draft</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const reason = m.querySelector("[name=reason]").value.trim();
      if (reason.length < 5) { toast("Enter a return reason of at least 5 characters", "err"); return; }
      setBusy(e.target, true, "Returning…");
      try {
        const res = await post(`/api/bills/${id}/return`, { reason });
        close(); toast("Returned to Bill preparation"); data.bill = res.bill; paint("overview"); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  async function doIrn(btn) {
    setBusy(btn, true, "Contacting IRP…");
    try {
      const res = await post(`/api/bills/${id}/irn`);
      data.bill = res.bill;
      paint("documents");
      toast("E-invoice generated", "ok", "IRN " + res.bill.irn.slice(0, 20) + "… · Ack " + res.bill.ackNo);
      ctx.refreshMeta();
    } catch (e) {
      toast(e.message, "err");
      setBusy(btn, false);
    }
  }

  function ewbModal() {
    const t = data.bill.transporter || ctx.state.meta?.transporter || {};
    const { root: m, close } = openModal({
      title: "Generate e-way bill",
      subtitle: "Transport details are part of the e-way bill. Keep the vehicle number exact.",
      size: "modal-lg",
      body: `
        <div class="form-grid">
          <label class="field span-2"><span>Transporter name <span class="required">*</span></span><input class="input" name="name" value="${esc(t.name || "")}" placeholder="Sri Venkateswara Transport"></label>
          <label class="field"><span>Transporter GSTIN (optional)</span><input class="input mono" name="gstin" value="${esc(t.gstin || "")}" placeholder="33AAECS4871F1ZE" maxlength="15"></label>
          <label class="field"><span>Transport mode</span><select class="select" name="mode">
            <option value="1" ${String(t.mode) === "1" ? "selected" : ""}>Road</option>
            <option value="2" ${String(t.mode) === "2" ? "selected" : ""}>Rail</option>
            <option value="3" ${String(t.mode) === "3" ? "selected" : ""}>Air</option>
            <option value="4" ${String(t.mode) === "4" ? "selected" : ""}>Ship</option>
          </select></label>
          <label class="field"><span>Vehicle / vessel number <span class="required">*</span></span><input class="input mono" name="vehicle" value="${esc(t.vehicle || "")}" placeholder="TN01AB1234"></label>
          <label class="field"><span>Distance (km) <span class="required">*</span></span><input class="input num" type="number" min="1" max="5000" name="distance" value="${esc(t.distance || 120)}"><div class="hint">Validity is calculated at 200 km per day (minimum 1 day).</div></label>
          <label class="field"><span>Transport document no.</span><input class="input" name="docNo" value="${esc(t.docNo || "")}" placeholder="LR-4471"></label>
          <label class="field"><span>Document date</span><input class="input" type="date" name="docDate" value="${esc(t.docDate || todayISO())}"></label>
        </div>
        <div class="alert-strip mt-2">${icon("truck")}<div>Consignment value for e-way bill: <b>${money(data.bill.assessment.value)}</b> · IRN: ${data.bill.irn ? "available" : "not generated"} · validity <b>${Math.min(30, Math.max(1, Math.ceil(Number(t.distance || 120) / 200)))} day${Math.min(30, Math.max(1, Math.ceil(Number(t.distance || 120) / 200))) === 1 ? "" : "s"}</b>.</div></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>${icon("truck")} Generate e-way bill</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[name=distance]").oninput = e => {
      const days = Math.min(30, Math.max(1, Math.ceil(Number(e.target.value || 1) / 200)));
      m.querySelector(".alert-strip div").innerHTML = `Consignment value for e-way bill: <b>${money(data.bill.assessment.value)}</b> · IRN: ${data.bill.irn ? "available" : "not generated"} · validity <b>${days} day${days === 1 ? "" : "s"}</b>.`;
    };
    m.querySelector("[data-ok]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      setBusy(e.target, true, "Generating…");
      try {
        const res = await post(`/api/bills/${id}/ewb`, { transporter: v });
        close(); data.bill = res.bill; paint("documents");
        toast("E-way bill generated", "ok", res.bill.ewbNo + " · valid till " + fmtDateTime(res.bill.ewbValidTill));
        ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  async function doPost(btn) {
    if (!data.bill.canPost) {
      toast("Generate the required documents before posting", "warn", postBlockReason(data.bill));
      return;
    }
    const ok = await confirmDialog({
      title: "Post this sale?",
      message: "Posting locks the record as an official issued invoice. Later changes can only be credit notes.",
      confirmLabel: "Post sale",
      detail: `${data.bill.invoiceNo} · ${money(data.bill.total)}`
    });
    if (!ok) return;
    setBusy(btn, true, "Posting…");
    try {
      const res = await post(`/api/bills/${id}/post`);
      toast("Sale posted — record locked");
      data.bill = res.bill; paint("overview"); ctx.refreshMeta();
    } catch (e) { toast(e.message, "err"); setBusy(btn, false); }
  }

  function cnModal() {
    const remaining = data.bill.total - data.bill.creditNoteTotal;
    const { root: m, close } = openModal({
      title: "Link a credit note",
      subtitle: "Recorded separately — the original invoice is never modified.",
      body: `<div class="review-callout"><div class="grow"><b>Remaining value</b><div class="tiny muted">${money(remaining)} of ${money(data.bill.total)}</div></div><div class="amount">${money(remaining)}</div></div>
        <div class="form-grid mt-2">
          <label class="field"><span>Amount <span class="required">*</span></span><input class="input num" type="number" name="amount" min="1" max="${remaining}" placeholder="₹"></label>
          <label class="field"><span>Reason <span class="required">*</span></span><input class="input" name="reason" placeholder="Documented return — 4 cases"></label>
        </div>
        <div class="alert-strip mt-2">${icon("info")}<div>Credit note number is generated automatically. You can generate its IRN from the Documents tab.</div></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>Link credit note</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      setBusy(e.target, true, "Linking…");
      try {
        const res = await post(`/api/bills/${id}/credit-note`, { amount: Number(v.amount), reason: v.reason });
        close(); toast("Credit note linked", "ok", res.creditNote.cnNo);
        await reload("documents"); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  function cancelIrnModal() {
    const { root: m, close } = openModal({
      title: "Cancel IRN",
      subtitle: "Cancellation is allowed only within 24 hours of generation. The linked e-way bill is cancelled automatically.",
      body: `<div class="alert-strip danger">${icon("warning")}<div>IRN cancellation is final. To adjust a posted sale after the window, issue a credit note instead.</div></div>
        <div class="field mt-2"><span>Reason <span class="required">*</span></span><textarea class="textarea" name="reason" placeholder="Invoice details entered incorrectly"></textarea></div>`,
      footer: `<button class="btn" data-cancel>Keep IRN</button><button class="btn btn-danger" data-ok>Cancel IRN</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const reason = m.querySelector("[name=reason]").value.trim();
      if (reason.length < 5) return toast("Enter a reason of at least 5 characters", "err");
      setBusy(e.target, true, "Cancelling…");
      try {
        const res = await post(`/api/bills/${id}/irn/cancel`, { reason });
        close(); data.bill = res.bill; paint("documents");
        toast("IRN cancelled", "warn", "Linked e-way bill also cancelled"); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  function cancelEwbModal() {
    const { root: m, close } = openModal({
      title: "Cancel e-way bill",
      subtitle: "Only an active e-way bill before expiry can be cancelled.",
      body: `<div class="field"><span>Reason <span class="required">*</span></span><textarea class="textarea" name="reason" placeholder="Goods not dispatched — delivery cancelled"></textarea></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-danger" data-ok>Cancel e-way bill</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const reason = m.querySelector("[name=reason]").value.trim();
      if (reason.length < 5) return toast("Enter a reason of at least 5 characters", "err");
      setBusy(e.target, true, "Cancelling…");
      try {
        const res = await post(`/api/bills/${id}/ewb/cancel`, { reason });
        close(); data.bill = res.bill; paint("documents");
        toast("E-way bill cancelled", "warn"); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  function extendModal() {
    const { root: m, close } = openModal({
      title: "Extend e-way bill",
      subtitle: "Allowed within 8 hours before or after expiry. Maximum 720 hours.",
      body: `<div class="form-grid">
        <label class="field"><span>Hours <span class="required">*</span></span><input class="input num" type="number" name="hours" min="1" max="720" value="24"></label>
        <label class="field"><span>Reason <span class="required">*</span></span><input class="input" name="reason" placeholder="Transit delay — vehicle breakdown"></label>
      </div>
      <div class="alert-strip mt-2">${icon("calendar")}<div>Current validity: ${fmtDateTime(data.bill.ewbValidTill)}</div></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>Extend validity</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      setBusy(e.target, true, "Extending…");
      try {
        const res = await post(`/api/bills/${id}/ewb/extend`, { hours: Number(v.hours), reason: v.reason });
        close(); data.bill = res.bill; paint("documents");
        toast("E-way bill extended", "ok", "Valid till " + fmtDateTime(res.bill.ewbValidTill)); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  function transporterModal() {
    const t = data.bill.transporter || {};
    const { root: m, close } = openModal({
      title: "Update transporter",
      subtitle: "Applies to the active e-way bill.",
      body: `<div class="form-grid">
        <label class="field"><span>Transporter name <span class="required">*</span></span><input class="input" name="name" value="${esc(t.name || "")}"></label>
        <label class="field"><span>Transporter GSTIN</span><input class="input mono" name="gstin" value="${esc(t.gstin || "")}" maxlength="15"></label>
        <label class="field"><span>Vehicle number <span class="required">*</span></span><input class="input mono" name="vehicle" value="${esc(t.vehicle || "")}"></label>
        <label class="field"><span>Distance (km)</span><input class="input num" type="number" name="distance" min="1" value="${esc(t.distance || 120)}"></label>
        <label class="field"><span>Document no.</span><input class="input" name="docNo" value="${esc(t.docNo || "")}"></label>
        <label class="field"><span>Document date</span><input class="input" type="date" name="docDate" value="${esc(t.docDate || todayISO())}"></label>
      </div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>Update transporter</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      setBusy(e.target, true, "Updating…");
      try {
        const res = await post(`/api/bills/${id}/ewb/transporter`, { transporter: v });
        close(); data.bill = res.bill; paint("documents");
        toast("Transporter updated"); ctx.refreshMeta();
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  async function aiModal() {
    let analysis;
    try {
      const res = await post(`/api/bills/${id}/ai-analyze`);
      analysis = res.analysis;
    } catch (e) { toast(e.message, "err"); return; }
    if (!analysis.revised) {
      openModal({
        title: "AI assist — no revision needed",
        subtitle: "The draft already matches the product master and GST rules.",
        body: `${analysis.issues.length ? `<div class="issue-list">${analysis.issues.map(i => `<div class="issue ${i.severity}"><div><b>Item ${i.item}: ${esc(i.field)}</b><small>${esc(i.message)}</small></div></div>`).join("")}</div>` : `<div class="alert-strip ok">${icon("check")}<div>${esc(analysis.message)}</div></div>`}`,
        footer: `<button class="btn btn-primary" data-close>Close</button>`
      });
      return;
    }
    const { root: m, close } = openModal({
      title: "AI-assisted draft",
      subtitle: "The assistant corrects GST rates against the product master and recomputes the invoice. Review before accepting.",
      size: "modal-lg",
      body: `
        <div class="issue-list">${analysis.issues.map(i => `<div class="issue ${i.severity}"><div><b>Item ${i.item}: ${esc(i.field)}</b><small>${esc(i.message)}</small></div></div>`).join("")}</div>
        <div class="diff-grid">
          <div class="diff-cell"><small>Current taxable</small><b>${money(analysis.current.taxable)}</b></div>
          <div class="diff-cell ${analysis.variance < 0 ? "down" : "up"}"><small>Proposed taxable</small><b>${money(analysis.totals.taxable)}</b></div>
          <div class="diff-cell"><small>Proposed total</small><b>${money(analysis.totals.total)}</b></div>
        </div>
        <div class="field mt-2"><span>Reason for revision <span class="required">*</span></span><textarea class="textarea" name="reason" placeholder="GST rate corrected to the product master rate of 12%">${esc(data.bill.aiReason || "")}</textarea></div>
        <div class="field mt-2"><span>Reviewed by <span class="required">*</span></span><input class="input" name="reviewer" placeholder="S. Priya (Bill preparation)" value="${esc(workspaceText(data.bill.aiReviewer || ""))}"></div>
        <div class="alert-strip mt-2">${icon("info")}<div>The original source bill stays at ${money(data.bill.sourceValue)}. The revision becomes the working draft only — it still needs Main records approval.</div></div>`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>Accept &amp; keep draft</button>`
    });
    m.querySelector("[data-cancel]").onclick = close;
    m.querySelector("[data-ok]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      if (v.reason.trim().length < 5) return toast("Enter a reason of at least 5 characters", "err");
      if (v.reviewer.trim().length < 3) return toast("Enter the reviewer name", "err");
      setBusy(e.target, true, "Applying…");
      try {
        const res = await post(`/api/bills/${id}/ai-apply`, v);
        close(); data.bill = res.bill; paint("overview");
        toast("AI-assisted draft accepted", "ok", "Submit it for review when ready");
      } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
    };
  }

  paint();
  if (ctx.query.regenerate === "1" && role === "l2" && data.bill.canRegenerate) openRegeneration(data.bill, ctx, () => reload("overview"));
}

