/* Login 2 — create or edit an original bill with live GST totals. */

import { get, post, put } from "../api.js";
import {
  esc, money, money2, num, icon, toast, fmtDate, todayISO
} from "../ui.js";

export async function render(root, ctx) {
  console.log("newbill start", root && root.id);
  const editId = ctx.query.id;
  let editing = null;
  if (editId) {
    try {
      const res = await get(`/api/bills/${editId}`);
      editing = res.bill;
      if (editing.status !== "preparing" || editing.activeRegenerationId) {
        toast(editing.activeRegenerationId && ctx.state.user.role !== "l1" ? "Discard the regenerated draft in Login 2 before editing" : "This bill cannot be edited here. Open its record to continue.", "warn");
        location.hash = "#/bills/" + editId;
        return;
      }
    } catch (e) {
      toast(e.message, "err");
      location.hash = "#/preparation";
      return;
    }
  }

  const meta = ctx.state.meta;
  const company = ctx.state.company;
  const customers = meta.customers || [];
  const products = meta.products || [];
  const gstRates = meta.gstRates || [0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28];
  const reviewThreshold = meta.thresholds?.review || 100000;

  let customerId = editing?.customerId || "";
  let discount = editing?.discount || 0;
  let invoiceDate = editing?.invoiceDate || todayISO();
  let paymentTerms = editing?.paymentTerms || "30 days credit";
  let notes = editing?.notes || "";
  let originalFile = null;
  let originalFileName = "";
  let items = (editing?.items || []).map(it => ({
    ...(it.productId ? { productId: it.productId } : {}),
    description: it.description, hsn: it.hsn, unit: it.unit || "PCS",
    qty: it.qty, rate: it.rate, gstRate: it.gstRate
  }));
  if (!items.length) items = [{ description: "", hsn: "", unit: "PCS", qty: 1, rate: 0, gstRate: 12 }];

  const customer = () => customers.find(c => c.id === Number(customerId));

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">${editing ? "Edit draft" : "New original bill"}</div>
        <div class="page-sub">${editing ? `${editing.id} · ${esc(editing.customerName)}${ctx.state.user.role === "l1" ? "" : ` · source bill preserved at ${money(editing.sourceValue)}`}` : "Enter the bill exactly as received. GST is computed on every line."}</div>
      </div>
      <div class="btn-row">
        <a class="btn" href="#/preparation">Back</a>
        ${editing ? `<a class="btn" href="#/bills/${editing.id}">View record</a>` : ""}
      </div>
    </div>

    <form id="bill-form" class="newbill-grid">
      <div class="newbill-main">
        <div class="card card-pad">
          <div class="form-section-title">Customer</div>
          <div class="customer-pick">
            <select class="select" id="customer-select" name="customerId" required>
              <option value="">Select a customer…</option>
              ${customers.map(c => `<option value="${c.id}" ${Number(customerId) === c.id ? "selected" : ""}>${esc(c.name)}${c.gstin ? " · " + esc(c.gstin) : " · unregistered"}</option>`).join("")}
            </select>
            <a class="btn btn-sm" href="#/customers">${icon("plus")} New customer</a>
          </div>
          <div id="customer-card"></div>
        </div>

        <div class="items-editor">
          <div class="items-editor-head">
            <div><div class="card-title">Line items</div><div class="card-sub">Product master drives HSN and GST rate</div></div>
            <button type="button" class="btn btn-sm" id="add-item">${icon("plus")} Add line</button>
          </div>
          <div id="items-list" style="overflow-x:auto"></div>
          <div class="items-foot">
            <div class="flex-between" style="width:100%;flex-wrap:wrap;gap:10px">
              <div class="flex">
                <span class="tiny muted">Invoice discount (₹)</span>
                <input class="input num" id="discount" type="number" min="0" step="0.01" value="${esc(discount)}" style="width:130px">
              </div>
              <span class="tiny muted" id="discount-note">Allocated proportionally across lines</span>
            </div>
          </div>
        </div>

        <div class="card card-pad">
          <div class="form-section-title">Invoice details</div>
          <div class="form-grid-3">
            <label class="field"><span>Invoice date</span><input class="input" type="date" id="invoice-date" value="${esc(invoiceDate)}" max="${todayISO()}"></label>
            <label class="field"><span>Payment terms</span><input class="input" id="payment-terms" value="${esc(paymentTerms)}"></label>
            <label class="field"><span>Place of supply</span><input class="input" id="pos" value="" disabled></label>
          </div>
          <label class="field mt-2"><span>Notes / evidence</span><textarea class="textarea" id="notes" placeholder="Purchase order reference, discount support, delivery note…">${esc(notes)}</textarea></label>
        </div>

        <div class="card card-pad">
          <div class="form-section-title">Original bill attachment</div>
          <div class="upload-box">
            ${icon("upload")}
            <input type="file" id="file-input" accept=".pdf,.png,.jpg,.jpeg,.webp">
            <span class="file-name" id="file-name">${editing?.originalFile ? esc(editing.originalFile) : "PDF, PNG, JPG or WebP · max 4 MB"}</span>
          </div>
          <p class="help-note mt-1">${ctx.state.user.role === "l1" ? "The attachment is stored with the bill record." : "The uploaded original is stored with the record. It is never modified by AI assist or draft edits."}</p>
        </div>
      </div>

      <aside class="totals-panel">
        <div class="card">
          <div class="totals-head"><b>Bill summary</b><small>Live GST computation</small></div>
          <div class="totals-body">
            <div class="line-total"><span>Taxable value</span><b id="t-taxable">₹0</b></div>
            <div class="line-total"><span>Discount</span><b id="t-discount">₹0</b></div>
            <div class="line-total"><span>CGST</span><b id="t-cgst">₹0</b></div>
            <div class="line-total"><span>SGST</span><b id="t-sgst">₹0</b></div>
            <div class="line-total"><span>IGST</span><b id="t-igst">₹0</b></div>
            <div class="line-total"><span>Round-off</span><b id="t-round">₹0</b></div>
            <div class="line-total grand"><span>Invoice total</span><b id="t-total">₹0</b></div>
            <p class="help-note" id="amount-words" style="margin-top:8px"></p>
            <div id="review-flag" class="mt-2"></div>
          </div>
        </div>
        <div class="card card-pad mt-2">
          <div class="card-title">Place of supply</div>
          <div class="detail-line mt-1"><span>Buyer state</span><b id="pos-state">—</b></div>
          <div class="detail-line"><span>Tax type</span><b id="tax-type">—</b></div>
          <div class="detail-line"><span>E-way bill</span><b id="eway-flag">—</b></div>
          <div class="alert-strip mt-1">${icon("info")}<div class="tiny">IRN is required for a registered buyer when supplier turnover exceeds ₹5 crore.</div></div>
        </div>
        <div class="btn-row mt-2">
          <button type="submit" class="btn btn-block btn-lg btn-primary" id="save-btn">${editing ? "Save draft" : "Save draft"}</button>
          <button type="button" class="btn btn-block btn-lg" id="submit-btn">${icon("arrowRight")} Save &amp; submit</button>
          <a class="btn btn-block" href="#/preparation">Cancel</a>
        </div>
      </aside>
    </form>`;

  const listEl = root.querySelector("#items-list");
  const customerSelect = root.querySelector("#customer-select");
  console.log("nb elements", !!customerSelect, !!root.querySelector("#discount"), !!root.querySelector("#file-input"), !!root.querySelector("#items-list"));
  const discountEl = root.querySelector("#discount");
  const notesEl = root.querySelector("#notes");
  const dateEl = root.querySelector("#invoice-date");
  const paymentEl = root.querySelector("#payment-terms");
  const fileInput = root.querySelector("#file-input");
  if (!customerSelect) throw new Error("customerSelect missing");
  if (!discountEl) throw new Error("discount missing");
  if (!fileInput) throw new Error("fileInput missing");
  if (!listEl) throw new Error("items list missing");
  const fileName = root.querySelector("#file-name");

  function placeOfSupply() {
    const c = customer();
    return c ? (c.gstin ? c.gstin.slice(0, 2) : c.state_code) : "33";
  }

  function compute() {
    const pos = placeOfSupply();
    const intra = String(pos) === String(company.stateCode || "33");
    const gross = items.map(i => (Number(i.qty) || 0) * (Number(i.rate) || 0));
    const subtotal = gross.reduce((a, b) => a + b, 0);
    const disc = Math.min(Math.max(0, Number(discount) || 0), subtotal);
    let taxable = 0, cgst = 0, sgst = 0, igst = 0;
    const perLine = items.map((it, idx) => {
      const allocated = subtotal > 0 ? Math.round(disc * gross[idx] / subtotal * 100) / 100 : 0;
      const lineTaxable = Math.round((gross[idx] - allocated) * 100) / 100;
      const tax = Math.round(lineTaxable * (Number(it.gstRate) || 0)) / 100;
      let c = 0, s = 0, i = 0;
      if (intra) { c = Math.round(tax / 2 * 100) / 100; s = Math.round((tax - c) * 100) / 100; }
      else i = tax;
      taxable += lineTaxable; cgst += c; sgst += s; igst += i;
      return { lineTaxable, c, s, i };
    });
    taxable = Math.round(taxable * 100) / 100;
    cgst = Math.round(cgst * 100) / 100;
    sgst = Math.round(sgst * 100) / 100;
    igst = Math.round(igst * 100) / 100;
    const raw = Math.round((taxable + cgst + sgst + igst) * 100) / 100;
    const total = Math.round(raw);
    const roundOff = Math.round((total - raw) * 100) / 100;
    return { subtotal, discount: disc, taxable, cgst, sgst, igst, roundOff, total, intra, pos, perLine };
  }

  function paintTotals() {
    const t = compute();
    root.querySelector("#t-taxable").textContent = money(t.taxable);
    root.querySelector("#t-discount").textContent = money(t.discount);
    root.querySelector("#t-cgst").textContent = money2(t.cgst);
    root.querySelector("#t-sgst").textContent = money2(t.sgst);
    root.querySelector("#t-igst").textContent = money2(t.igst);
    root.querySelector("#t-round").textContent = money2(t.roundOff);
    root.querySelector("#t-total").textContent = money(t.total);
    root.querySelector("#amount-words").textContent = "Rupees " + numberToWords(t.total) + " Only";
    root.querySelector("#pos").value = t.pos + " · " + (meta.states?.[t.pos] || "Other");
    root.querySelector("#pos-state").textContent = (meta.states?.[t.pos] || "Other") + " (" + t.pos + ")";
    root.querySelector("#tax-type").textContent = t.intra ? "CGST + SGST (intra-state)" : "IGST (inter-state)";
    const assessable = Math.round((t.taxable + t.cgst + t.sgst + t.igst) * 100) / 100;
    const tnIntra = String(company.stateCode) === "33" && String(t.pos) === "33";
    const ewbThreshold = tnIntra ? meta.thresholds?.ewbTamilNadu || 100000 : meta.thresholds?.ewb || 50000;
    root.querySelector("#eway-flag").textContent = `${assessable > ewbThreshold ? "Required above" : "Not required up to"} ${money(ewbThreshold)}${tnIntra ? " · Tamil Nadu" : ""}`;
    const c = customer();
    const flag = root.querySelector("#review-flag");
    if (c && !c.gstin && t.taxable >= reviewThreshold) {
      flag.innerHTML = `<div class="alert-strip">${icon("warning")}<div>Review flag — unregistered bill above ₹${reviewThreshold.toLocaleString("en-IN")}. Login 1 reviews it before posting; this does not change document eligibility.</div></div>`;
    } else flag.innerHTML = "";
    root.querySelectorAll(".amount-preview").forEach((el, i) => {
      const it = items[i];
      if (!it) return;
      el.textContent = money2((Number(it.qty) || 0) * (Number(it.rate) || 0));
    });
  }

  function paintCustomerCard() {
    const c = customer();
    const el = root.querySelector("#customer-card");
    if (!c) { el.innerHTML = ""; return; }
    el.innerHTML = `<div class="selected-customer">
      <div><b>${esc(c.name)}</b><div class="muted">${c.legal_name && c.legal_name !== c.name ? esc(c.legal_name) : ""}</div>
        <div class="muted mono">${c.gstin ? esc(c.gstin) : "Unregistered buyer"}</div></div>
      <div class="right"><span class="pill ${c.gstin ? "ok" : "muted"}">${c.gstin ? "Registered" : "B2C / unregistered"}</span>
        <div class="tiny muted mt-1">${esc(meta.states?.[c.state_code] || "")} ${c.pin ? "· " + esc(c.pin) : ""}</div>
        ${c.phone ? `<div class="tiny muted">${esc(c.phone)}</div>` : ""}</div>
    </div>`;
  }

  function itemRowHtml(it, idx) {
    const productMatch = products.find(p => p.id === it.productId) || products.find(p => p.name === it.description);
    return `<div class="item-edit-row" data-idx="${idx}">
      <div>
        <select class="select product-pick" data-field="product">
          <option value="">Product…</option>
          ${products.map(p => `<option value="${p.id}" ${productMatch && productMatch.id === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
        </select>
      </div>
      <input class="input" data-field="description" placeholder="Description" value="${esc(it.description)}" maxlength="100">
      <input class="input mono" data-field="hsn" placeholder="HSN" value="${esc(it.hsn)}" maxlength="8">
      <input class="input num" data-field="qty" type="number" min="0" step="0.01" value="${esc(it.qty)}">
      <input class="input num" data-field="rate" type="number" min="0" step="0.01" value="${esc(it.rate)}">
      <input class="input num" data-field="gstRate" type="number" min="0" step="0.5" value="${esc(it.gstRate)}">
      <div class="amount-preview">₹0</div>
      <button type="button" class="item-remove" title="Remove line">${icon("x", 15)}</button>
    </div>`;
  }

  function paintItems() {
    listEl.innerHTML = `<div class="item-edit-row item-edit-head">
      <div>Product</div><div>Description</div><div>HSN</div><div class="num">Qty</div>
      <div class="num">Rate</div><div class="num">GST %</div><div class="num">Amount</div><div></div>
    </div>` + items.map((it, i) => itemRowHtml(it, i)).join("");
    listEl.querySelectorAll(".item-edit-row:not(.item-edit-head)").forEach((row, idx) => {
      const item = items[idx];
      const get = f => row.querySelector(`[data-field="${f}"]`);
      const pick = row.querySelector(".product-pick");
      if (!pick) throw new Error("product pick missing row " + idx);
      pick.onchange = e => {
        const p = products.find(x => x.id === Number(e.target.value));
        if (!p) { delete item.productId; return; }
        if (p) {
          item.productId = p.id;
          item.description = p.name; item.hsn = p.hsn; item.rate = p.rate; item.gstRate = p.gst_rate; item.unit = p.unit;
          get("description").value = p.name; get("hsn").value = p.hsn; get("rate").value = p.rate; get("gstRate").value = p.gst_rate;
          if (!Number(item.qty)) item.qty = 1;
          get("qty").value = item.qty;
          recalc();
        }
      };
      ["description", "hsn", "qty", "rate", "gstRate"].forEach(f => {
        get(f).oninput = () => {
          item[f] = ["qty", "rate", "gstRate"].includes(f) ? Number(get(f).value) : get(f).value;
          recalc();
        };
      });
      row.querySelector(".item-remove").onclick = () => {
        if (items.length === 1) { toast("A bill needs at least one line", "warn"); return; }
        items.splice(idx, 1);
        paintItems(); recalc();
      };
    });
  }

  function recalc() {
    discount = Number(discountEl.value) || 0;
    paintTotals();
  }

  root.querySelector("#add-item").onclick = () => {
    items.push({ description: "", hsn: "", unit: "PCS", qty: 1, rate: 0, gstRate: 12 });
    paintItems(); recalc();
  };
  customerSelect.onchange = () => {
    customerId = customerSelect.value;
    paintCustomerCard(); recalc();
  };
  discountEl.oninput = recalc;
  paintCustomerCard();
  paintItems();
  recalc();

  fileInput.onchange = () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { toast("File must be under 4 MB", "err"); fileInput.value = ""; return; }
    const reader = new FileReader();
    reader.onload = () => {
      originalFile = reader.result;
      originalFileName = file.name;
      fileName.textContent = file.name + " · " + Math.round(file.size / 1024) + " KB";
    };
    reader.readAsDataURL(file);
  };

  function validate() {
    if (!customerSelect.value) { toast("Select a customer", "err"); customerSelect.focus(); return null; }
    const cleaned = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const description = String(it.description || "").trim();
      if (!description) { toast(`Line ${i + 1}: enter a description`, "err"); return null; }
      if (!/^\d{4,8}$/.test(String(it.hsn || "").replace(/\D/g, ""))) { toast(`Line ${i + 1}: HSN must be 4-8 digits`, "err"); return null; }
      if (!(Number(it.qty) > 0)) { toast(`Line ${i + 1}: quantity must be positive`, "err"); return null; }
      if (Number(it.rate) < 0) { toast(`Line ${i + 1}: rate is invalid`, "err"); return null; }
      cleaned.push({
        description, hsn: String(it.hsn).replace(/\D/g, ""), unit: it.unit || "PCS",
        qty: Number(it.qty), rate: Number(it.rate), gstRate: Number(it.gstRate)
      });
    }
    if (discount < 0) { toast("Discount cannot be negative", "err"); return null; }
    if (dateEl.value > todayISO()) { toast("Invoice date cannot be in the future", "err"); return null; }
    return {
      customerId: Number(customerSelect.value),
      items: cleaned,
      discount: Number(discount) || 0,
      invoiceDate: dateEl.value || todayISO(),
      paymentTerms: paymentEl.value.trim() || "30 days credit",
      notes: notesEl.value.trim(),
      originalFile
    };
  }

  async function save(submit) {
    const payload = validate();
    if (!payload) return;
    const btn = root.querySelector(submit ? "#submit-btn" : "#save-btn");
    btn.disabled = true;
    btn.textContent = submit ? "Saving & submitting…" : "Saving…";
    try {
      let bill;
      if (editing) {
        const res = await put(`/api/bills/${editing.id}`, payload);
        bill = res.bill;
      } else {
        const res = await post("/api/bills", payload);
        bill = res.bill;
      }
      if (submit) {
        const res = await post(`/api/bills/${bill.id}/submit`);
        bill = res.bill;
      }
      toast(submit ? "Bill submitted to Login 1" : "Draft saved", "ok", bill.id);
      await ctx.refreshMeta();
      location.hash = "#/bills/" + bill.id;
    } catch (e) {
      toast(e.message, "err");
      btn.disabled = false;
      btn.textContent = submit ? "Save & submit" : "Save draft";
    }
  }

  root.querySelector("#bill-form").addEventListener("submit", e => { e.preventDefault(); save(false); });
  root.querySelector("#submit-btn").onclick = () => save(true);
  root.querySelector("#save-btn").type = "submit";
}

function numberToWords(n) {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = x => x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : "");
  const three = x => x > 99 ? ones[Math.floor(x / 100)] + " Hundred" + (x % 100 ? " " + two(x % 100) : "") : two(x);
  const parts = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = n % 1000;
  if (crore) parts.push(three(crore) + " Crore");
  if (lakh) parts.push(two(lakh) + " Lakh");
  if (thousand) parts.push(two(thousand) + " Thousand");
  if (hundred) parts.push(three(hundred));
  return parts.length ? parts.join(" ") : "Zero";
}
