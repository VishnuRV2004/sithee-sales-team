/* Optional ERP transport copy from the saved e-way generation payload. */
import { get } from "../api.js";
import { esc, money2, fmtDateTime, icon, documentWatermark } from "../ui.js";
import { printDocument, billingReturnUrl } from "../print-document.js";

export function ewayBillMarkup(b, states = {}) {
  if (!b.ewbNo) throw new Error("Generate an e-way bill before printing it");
  const p = b.ewbPayload;
  const stateName = code => `${states[String(code).padStart(2, "0")] || "State"} (${code})`;
  const address = a => a ? [a.Addr1, a.Addr2, a.Loc, a.Pin, stateName(a.Stcd)].filter(Boolean).map(esc).join(", ") : "—";
  const transport = b.transporter || {};
  const status = b.ewbStatus === "CNL" ? "Cancelled — do not use for transport" : b.ewbExpired ? "Expired — do not use for transport" : b.ewbStatus === "ACT" ? "Active" : b.ewbStatus || "Unknown";
  const field = (label, value) => `<div><dt>${label}</dt><dd>${esc(value || "—")}</dd></div>`;
  return `<article class="invoice-sheet eway-sheet">
      ${documentWatermark}
      <div class="inv-head"><div><h1>E-way bill</h1><p>ERP transport copy</p>${b.ewbSimulated ? '<p class="eway-status-warning">Sandbox — simulated document, not valid for transport</p>' : ""}</div><div class="eway-number"><span>E-way bill number</span><b>${esc(b.ewbNo)}</b></div></div>
      <dl class="eway-document-meta">${field("Generated on (IST)", fmtDateTime(b.ewbDt, true))}${field("Valid until (IST)", fmtDateTime(b.ewbValidTill, true))}${field("Status", status)}${field("Invoice number", p?.docNo || b.invoiceNo || b.id)}${field("Invoice date", p?.docDt || b.invoiceDate)}${field("Invoice total", money2(p?.totInvValue ?? b.total))}</dl>
      ${p ? `<div class="inv-parties"><section class="party"><h4>Supplier / dispatch from</h4><b>${esc(p.fromTrdName)}</b><p>${address(p.fromTrdAddr)}</p><div class="gstin">GSTIN ${esc(p.fromTrdGSTIN)}</div></section><section class="party"><h4>Recipient / delivery to</h4><b>${esc(p.toTrdName)}</b><p>${address(p.toTrdAddr)}</p><div class="gstin">GSTIN ${esc(p.toTrdGSTIN || "URP")}</div></section></div>
      <h2 class="eway-section-title">Goods details</h2><table class="inv-items"><thead><tr><th>#</th><th>Product</th><th>HSN</th><th class="num">Qty</th><th>Unit</th><th class="num">Taxable ₹</th><th class="num">GST %</th></tr></thead><tbody>${(p.itemList || []).map((i, index) => `<tr><td>${index + 1}</td><td>${esc(i.productName || i.productDesc)}</td><td>${esc(i.hsnCode)}</td><td class="num">${esc(i.qty)}</td><td>${esc(i.qtyUnit)}</td><td class="num">${money2(i.taxableAmt)}</td><td class="num">${esc(Number(i.cgstRate || 0) + Number(i.sgstRate || 0) + Number(i.igstRate || 0))}%</td></tr>`).join("")}</tbody></table>
      <div class="eway-tax-summary"><span>Taxable ${money2(p.totalValue)}</span><span>CGST ${money2(p.cgstValue)}</span><span>SGST ${money2(p.sgstValue)}</span><span>IGST ${money2(p.igstValue)}</span><span>Cess ${money2(p.cessValue)}</span></div>` : '<p class="eway-status-warning">Full generation details are unavailable in this older record. Use the e-way portal copy for the complete transport document.</p>'}
      <h2 class="eway-section-title">Transport details</h2><div class="eway-transport"><dl class="eway-document-meta">${field("Transporter", transport.name || p?.transporterName)}${field("Transporter ID / GSTIN", transport.gstin || p?.transporterId)}${field("Vehicle", transport.vehicle || p?.vehicleNo)}${field("Mode", ({1:"Road",2:"Rail",3:"Air",4:"Ship"})[transport.mode || p?.transMode])}${field("Distance (km)", transport.distance || p?.transDistance)}${field("Transport document", transport.docNo || p?.transporterDocNo)}${field("Transport document date", transport.docDate || p?.transporterDocDt)}${field("Supply", p?.subSupplyDesc || "Supply of goods")}</dl><figure class="eway-details-qr"><img src="/api/bills/${encodeURIComponent(b.id)}/eway-qr.svg" alt="ERP e-way bill details QR" width="176" height="176"><figcaption>ERP QR · saved e-way details</figcaption></figure></div>
      <p class="inv-note">This copy uses the saved e-way bill record. The ERP details QR contains the e-way number, generation date, validity, invoice and transport references; it is separate from the signed e-invoice QR. Keep the invoice and the required e-way bill copy or electronic number available during transport.</p>
    </article>`;
}

export async function render(root, ctx) {
  const { bill: b } = await get(`/api/bills/${encodeURIComponent(ctx.params.id)}`);
  const autoPrint = ctx.query?.print === "1";
  root.innerHTML = `<div class="print-page"><div class="print-toolbar"><a class="btn btn-sm" href="#/invoice/${encodeURIComponent(b.id)}">Back to invoice</a>${autoPrint ? "" : `<button class="btn btn-primary" id="eway-print-btn">${icon("print")} Print E-way Bill / Save PDF</button>`}</div><p id="eway-print-error" class="form-error no-print" role="alert" hidden></p>${ewayBillMarkup(b, ctx.state.meta?.states)}</div>`;
  const print = async () => {
    const button = root.querySelector("#eway-print-btn");
    if (button) button.disabled = true;
    try {
      const sheet = root.querySelector(".eway-sheet");
      await printDocument(sheet);
      const next = billingReturnUrl(b, ctx.state.user.role);
      if (sheet.isConnected && next) location.hash = next;
    } catch (error) {
      const message = root.querySelector("#eway-print-error"); message.textContent = error.message; message.hidden = false;
    } finally { if (button) button.disabled = false; }
  };
  root.querySelector("#eway-print-btn")?.addEventListener("click", print);
  if (autoPrint) await print();
}
