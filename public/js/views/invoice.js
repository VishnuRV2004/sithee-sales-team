/* Printable GST tax invoice with IRN and signed QR. */

import { get } from "../api.js";
import { savesSaleOnPrint, missingInvoiceDocuments, postPendingSale } from "../invoice-completion.js";
import { printDocument, billingReturnUrl } from "../print-document.js";
import { ewayBillMarkup } from "./eway-bill.js";
import {
  esc, money, money2, fmtDate, fmtDateTime, icon, amountInWords, paymentTypeLabel, documentWatermark
} from "../ui.js";

export async function render(root, ctx) {
  const id = ctx.params.id;
  let data;
  try {
    data = await get(`/api/bills/${id}`);
  } catch (e) {
    root.innerHTML = `<div class="card card-pad"><h2>Invoice not available</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }
  const b = data.bill;
  const variant = new URLSearchParams(location.hash.split("?")[1] || "").get("variant") === "actual" && b.dual ? "actual" : "official";
  const states = ctx.state.meta?.states || {};
  const posted = b.status === "posted";
  const autoSale = variant === "official" && savesSaleOnPrint(b, ctx.state.user.role), missing = missingInvoiceDocuments(b);
  root.innerHTML = `
    <div class="print-page">
      <div class="print-toolbar">
        <a class="btn btn-sm" href="#/bills/${b.id}">${icon("arrowRight")} Back to record</a>
        <div class="btn-row">
          ${!posted ? `<span class="pill warn">Draft — not an issued invoice</span>` : `<span class="pill ok">Posted invoice</span>`}
          <button class="btn btn-primary" id="print-btn" ${autoSale && missing.length ? "disabled" : ""}>${icon("print")} ${b.ewbNo ? "Print invoice &amp; e-way bill" : autoSale || posted ? "Print invoice" : "Print draft"}</button>
        </div>
      </div>
      ${variant === "actual" ? `<p class="no-print tiny muted mb-2">Full-value copy for the customer file. Nothing is posted and no e-way bill is needed.</p>` : autoSale ? `<p class="no-print tiny muted mb-2">${missing.length ? `Generate ${missing.map(esc).join(" and ")} before printing the final invoice` : "Printing saves the sale before opening the browser dialog"}</p>` : ""}
      <p id="invoice-print-error" class="form-error no-print" role="alert" hidden></p>

      <div class="invoice-print-bundle">${invoiceMarkup(b, ctx.state.company, states, variant)}${b.ewbNo ? ewayBillMarkup(b, states) : ""}</div>
    </div>`;

  root.querySelector("#print-btn").onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      // The full-value copy is a draft print; only the regenerated invoice posts.
      const next = variant === "actual" ? b : await postPendingSale(b, ctx.state.user.role);
      if (next !== b) { await ctx.refreshMeta(); await render(root, ctx); }
      const documents = root.querySelector(".invoice-print-bundle");
      if (!documents) return;
      await printDocument(documents);
      if (documents.isConnected && billingReturnUrl(next, ctx.state.user.role) === "#/new-bill") location.hash = "#/new-bill";
    } catch (error) {
      const message = root.querySelector("#invoice-print-error");
      if (message) { message.textContent = error.message; message.hidden = false; }
    } finally { button.disabled = false; }
  };
}

export function invoiceMarkup(b, c, states = {}, variant = "official", { eInvoice = false, sandbox = false } = {}) {
  const sheet = variant === "actual"
    ? { ...b, items: b.dual.actualItems, total: b.dual.actualTotal, taxable: b.dual.actualTaxable,
        discount: b.dual.actualDiscount, cgst: b.dual.actualCgst, sgst: b.dual.actualSgst,
        igst: b.dual.actualIgst, cess: b.dual.actualCess, roundOff: b.dual.actualRoundOff }
    : b;
  const companyName = c.legalName || "Sithee Foods";
  const brand = companyName.replace(/\s+(?:Private Limited|Pvt\.? Ltd\.?)$/i, "");
  const posted = b.status === "posted";
  const hasIrn = b.irn && b.irnStatus === "ACT";
  const paymentType = paymentTypeLabel(b.paymentPlan?.method);
  const showDiscount = Boolean(sheet.discount || sheet.items.some(item => item.discount));
  const taxColumns = [
    ["cgst", "CGST"], ["sgst", "SGST"], ["igst", "IGST"]
  ].filter(([key]) => sheet[key] || sheet.items.some(item => item[key + "Amount"]));

  const items = sheet.items.map((it, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><b>${esc(it.description)}</b><br><span class="tiny">HSN ${esc(it.hsn)} · ${esc(it.unit)}</span></td>
      <td class="num">${Number(it.qty).toLocaleString("en-IN")}</td>
      <td class="num">${money2(it.rate)}${it.inclusiveRate == null ? "" : `<br><span class="tiny">${money2(it.inclusiveRate)} incl. GST</span>`}</td>
      ${showDiscount ? `<td class="num">${money2(it.discount || 0)}</td>` : ""}
      <td class="num">${money2(it.taxable)}</td>
      ${taxColumns.map(([key]) => `<td class="num">${it[key + "Amount"] ? `<span class="inv-tax-rate">${num2(it[key + "Rate"])}%</span>${money2(it[key + "Amount"])}` : "—"}</td>`).join("")}
      <td class="num strong">${money2(it.amount)}</td>
    </tr>`).join("");

  const taxWords = taxColumns.map(([, label]) => label).join(" + ");
  return `<div class="invoice-sheet tax-invoice-sheet">
        ${documentWatermark}
        <div class="inv-head">
          <div class="inv-brand">
            <img class="inv-brand-logo" src="/assets/sithee-logo.webp" alt="${esc(brand)} logo" width="660" height="386">
            <div>
              <b>${esc(brand)}</b>
              ${companyName !== brand ? `<small>${esc(companyName)}</small>` : ""}
              <div class="inv-address">${esc([c.address1, c.address2, c.city].filter(Boolean).join(", "))} — ${esc(c.pin)}<br>GSTIN: <span class="mono">${esc(c.gstin)}</span> · Ph: ${esc(c.phone)}</div>
            </div>
          </div>
          <div class="inv-title">
            ${eInvoice && sandbox ? '<p class="eway-status-warning">Sandbox — simulated e-invoice</p>' : ""}
            ${!eInvoice && (b.irnSimulated || b.ewbSimulated) ? '<p class="eway-status-warning">Sandbox document — for testing only</p>' : ""}
            <h1>${b.preparationOnly ? "Bill preparation draft" : eInvoice ? "E-invoice" : variant === "actual" ? "Tax invoice — full value" : posted ? "Tax invoice" : "Draft invoice"}</h1>
            <div class="tagline">${String(b.placeOfSupply) === String(c.stateCode) ? "Intra-state supply" : "Inter-state supply"}${taxWords ? " · " + taxWords : ""}${variant === "actual" ? ` · books value ${money(b.total)}` : b.dual ? ` · full value ${money(b.dual.actualTotal)}` : ""}</div>
            <div class="inv-meta">
              Invoice no. <b>${esc(b.draftInvoiceNo || b.invoiceNo || b.id)}</b><br>
              Dated <b>${fmtDate(b.invoiceDate)}</b><br>
              Place of supply <b>${esc(states[b.placeOfSupply] || b.placeOfSupply)} (${esc(b.placeOfSupply)})</b>
            </div>
          </div>
        </div>

        <div class="inv-parties">
          <div class="party">
            <h4>Sold by (supplier)</h4>
            <b>${esc(c.legalName)}</b>
            <p>${esc([c.address1, c.address2, c.city].filter(Boolean).join(", "))} — ${esc(c.pin)}<br>
              State: ${esc(states[c.stateCode] || c.stateCode)} · Ph: ${esc(c.phone)}</p>
            <div class="gstin">GSTIN ${esc(c.gstin)}</div>
          </div>
          <div class="party">
            <h4>Buyer / billed to</h4>
            <b>${esc(b.customerName)}</b>
            <p>${esc(b.customerAddress || "—")}<br>
              State: ${esc(states[b.placeOfSupply] || b.placeOfSupply)} ${b.customerPhone ? "· Ph: " + esc(b.customerPhone) : ""}</p>
            <div class="gstin">GSTIN ${b.customerGstin ? esc(b.customerGstin) : "URP (unregistered)"}</div>
          </div>
        </div>

        <div class="invoice-lines" role="region" aria-label="Invoice items" tabindex="0">
          <table class="inv-items">
            <thead><tr>
              <th scope="col">#</th><th scope="col" class="inv-description">Description</th>
              <th scope="col" class="num">Qty</th><th scope="col" class="num">Rate</th>
              ${showDiscount ? '<th scope="col" class="num">Discount</th>' : ""}
              <th scope="col" class="num">Taxable value</th>
              ${taxColumns.map(([, label]) => `<th scope="col" class="num">${label}</th>`).join("")}
              <th scope="col" class="num">Amount</th>
            </tr></thead>
            <tbody>${items}</tbody>
          </table>
        </div>

        <div class="inv-totals">
          <div class="inv-words"><b>Amount in words</b>${esc(amountInWords(sheet.total))}</div>
          <div class="inv-sum">
            <div class="line"><span>Taxable value</span><span>${money2(sheet.taxable)}</span></div>
            ${sheet.cgst ? `<div class="line"><span>CGST</span><span>${money2(sheet.cgst)}</span></div>` : ""}
            ${sheet.sgst ? `<div class="line"><span>SGST</span><span>${money2(sheet.sgst)}</span></div>` : ""}
            ${sheet.igst ? `<div class="line"><span>IGST</span><span>${money2(sheet.igst)}</span></div>` : ""}
            ${sheet.discount ? `<div class="line"><span>Discount</span><span>${money2(sheet.discount)}</span></div>` : ""}
            <div class="line"><span>Round-off</span><span>${money2(sheet.roundOff)}</span></div>
            ${paymentType ? `<div class="line"><span>Payment type</span><span>${esc(paymentType)}</span></div>` : ""}
            <div class="line grand"><span>Total invoice value</span><span>${money(sheet.total)}</span></div>
            ${variant === "actual" ? `<p class="tiny muted" style="margin-top:.25rem">Full value kept on the customer account. The portal and GST value is ${money(b.total)}.</p>` : ""}
          </div>
        </div>

        ${variant === "official" && b.ewbNo ? `<section class="inv-eway-summary" aria-label="E-way bill details"><div><span>E-way bill number</span><b>${esc(b.ewbNo)}</b></div><div><span>Generated on (IST)</span><b>${fmtDateTime(b.ewbDt, true)}</b></div><div><span>Valid until (IST)</span><b>${fmtDateTime(b.ewbValidTill, true)}</b></div><div><span>Status</span><b>${b.ewbStatus === "CNL" ? "Cancelled" : b.ewbExpired ? "Expired" : esc(b.ewbStatus === "ACT" ? "Active" : b.ewbStatus || "Unknown")}</b></div></section>` : ""}

        <div class="inv-foot">
          <div class="inv-bank">
            <b>Bank details</b><br>
            ${esc(c.bankName)} · A/c ${esc(c.accountNo)}<br>
            IFSC: <span class="mono">${esc(c.ifsc)}</span><br>
            ${b.paymentTerms ? "Payment terms: " + esc(b.paymentTerms) : ""}
            ${b.paymentPlan ? `<br>Payment allocation: ${b.paymentPlan.parts.map(p => `${esc(p.method.toUpperCase())} ${money2(p.amount)}${p.reference ? " (" + esc(p.reference) + ")" : ""}`).join(" · ")}` : ""}
            ${b.paymentPlan?.cashReceived !== undefined ? `<br>Cash received: ${money2(b.paymentPlan.cashReceived)} · Change: ${money2(b.paymentPlan.cashChange)}` : ""}
          </div>
          ${variant === "official" && (hasIrn || b.assessment.einvRequired) ? `<div class="inv-qr">
            ${hasIrn ? `<img src="/api/bills/${encodeURIComponent(b.id)}/qr.svg" alt="GST e-invoice signed QR">
              <small>Signed QR — verify at einvoice1.gst.gov.in</small>` : `<div class="tiny muted" style="width:130px;padding:40px 8px;text-align:center">Signed QR is added when the IRN is generated.</div>`}
          </div>` : ""}
          <div class="inv-sign">
            <b>For ${esc(brand)}</b><br>
            <span>Authorised signatory</span>
            <div style="margin-top:26px;border-top:1px solid #17211f;width:160px"></div>
          </div>
        </div>

        ${variant === "official" && hasIrn ? `<div class="inv-note">
          <b>e-Invoice details:</b> IRN <span class="mono">${esc(b.irn)}</span> · Ack no. <span class="mono">${esc(b.ackNo)}</span> · Ack dt ${esc(b.ackDt)}<br>
          ${eInvoice && sandbox ? "Generated in a sandbox environment. For testing only." : "This is a computer-generated invoice. The saved IRN and signed QR are shown above."}
        </div>` : b.assessment.einvRequired ? `<div class="inv-note">This invoice is not yet registered with the IRP. IRN and signed QR are added after generation.</div>` : ""}

        ${b.creditNotes.length ? `<div class="inv-note"><b>Credit notes linked:</b> ${b.creditNotes.map(cn => `${esc(cn.cn_no)} (−${money(cn.amount)})`).join(", ")}</div>` : ""}
      </div>`;
}

function num2(n) { return (Math.round(Number(n) * 100) / 100).toString(); }
