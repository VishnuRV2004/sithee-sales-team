import { get, post, put } from '../api.js';
import { esc, money2, icon, todayISO, amountInWords } from '../ui.js';
import { billingTotals } from '../billing-totals.js';

const blankItem = () => ({ description: '', hsn: '', unit: 'PCS', qty: 1, rate: 0, gstRate: 0 });

export async function render(root, ctx) {
  let editing = null;
  if (ctx.query.id) {
    const data = await get('/api/bills/' + encodeURIComponent(ctx.query.id));
    editing = data.bill;
    if (editing.status !== 'preparing' || editing.activeRegenerationId) {
      location.hash = '#/bills/' + editing.id;
      return;
    }
  }
  const meta = ctx.state.meta || {}, company = ctx.state.company;
  const customers = meta.customers || [], products = meta.products || [];
  const items = editing ? editing.items.map(item => ({ ...item })) : [blankItem()];
  const existingDiscount = Number(editing?.discount) || 0;
  let savedBill = editing, originalFile = null, loadingFile = false, saving = false;

  root.innerHTML = `
    <div class="billing-page">
      <div class="page-head">
        <div><h1 class="page-title">${editing ? 'Edit bill' : 'Make a bill'}</h1><p class="page-sub">Choose a customer. Add products. We’ll do the maths.</p></div>
        <a class="btn" href="#/bills">Back to Sales Register</a>
      </div>
      <ol class="billing-steps" aria-label="Three steps to make a bill">
        <li><span>1</span> Choose customer</li><li><span>2</span> Add products</li><li><span>3</span> Check and save</li>
      </ol>
      <form id="bill-form" class="billing-layout" novalidate>
        <div class="billing-main">
          <section class="billing-section" aria-labelledby="billing-customer-title">
            <div class="billing-heading"><span class="billing-step-number">1</span><div><h2 id="billing-customer-title">Who is buying?</h2><p>Pick the customer’s name.</p></div></div>
            <label class="field"><span>Customer name</span><select class="select" id="customer-select" data-search-options="Search customers" required aria-describedby="customer-hint">
              <option value="">Choose a customer</option>
              ${customers.map(customer => `<option value="${customer.id}" ${customer.id === editing?.customerId ? 'selected' : ''}>${esc(customer.name)}</option>`).join('')}
            </select></label>
            <div id="customer-card" class="billing-customer-info"></div>
            <p class="billing-help" id="customer-hint">Name missing? <a href="#/customers">Open customers</a> to add it.</p>
          </section>
          <section class="billing-section" aria-labelledby="billing-products-title">
            <div class="billing-heading"><span class="billing-step-number">2</span><div><h2 id="billing-products-title">What are they buying?</h2><p>Choose a product and enter how many.</p></div></div>
            <div id="items-list" class="billing-products"></div>
            <button type="button" class="btn billing-add" id="add-item">${icon('plus')} Add another product</button>
            <p class="billing-help">Prices and tax come from your product list.</p>
          </section>
          <details class="billing-section billing-extra" id="bill-extra">
            <summary>Extra details <span>Only if you need them</span></summary>
            <div class="billing-extra-body">
              <div class="form-grid">
                <label class="field"><span>Bill date</span><input class="input" type="date" id="invoice-date" value="${esc(editing?.invoiceDate || todayISO())}" max="${todayISO()}" required></label>
                <label class="field"><span>When will the customer pay?</span><input class="input" id="payment-terms" maxlength="120" value="${esc(editing?.paymentTerms || '30 days credit')}"></label>
              </div>
              <label class="field"><span>Notes</span><textarea class="textarea" id="notes" placeholder="For example: deliver on Monday" maxlength="1000">${esc(editing?.notes || '')}</textarea></label>
              <label class="field"><span>Attach an original bill (optional)</span><input class="input" type="file" id="file-input" accept=".pdf,.png,.jpg,.jpeg,.webp"><span class="billing-help" id="file-name">${esc(editing?.originalFile || 'PDF or image, up to 4 MB')}</span></label>
            </div>
          </details>
        </div>
        <aside class="billing-section billing-summary" aria-labelledby="billing-total-title">
          <div class="billing-heading"><span class="billing-step-number">3</span><div><h2 id="billing-total-title">Check your bill</h2><p id="bill-ready">Choose a customer and a product to start.</p></div></div>
          <div class="billing-summary-line"><span>Products</span><b id="t-subtotal">₹0.00</b></div>
          ${existingDiscount ? '<div class="billing-summary-line"><span>Existing discount</span><b id="t-discount"></b></div>' : ''}
          <div class="billing-summary-line"><span>Tax (GST)</span><b id="t-tax">₹0.00</b></div>
          <div class="billing-summary-line" id="round-line" hidden><span>Rounding</span><b id="t-round"></b></div>
          <div class="billing-grand"><span>Customer pays</span><output id="t-total" aria-live="polite" aria-atomic="true">₹0.00</output></div>
          <p class="billing-help" id="amount-words"></p>
          <details class="billing-tax-details"><summary>See tax details</summary><div id="tax-details"></div></details>
          <div id="bill-error" class="form-error" role="alert" tabindex="-1" hidden></div>
          <button type="submit" class="btn btn-primary btn-block" id="save-btn">Save bill</button>
          <p class="billing-save-note">You can print it or send it for checking after saving.</p>
        </aside>
      </form>
    </div>`;

  const form = root.querySelector('#bill-form'), list = root.querySelector('#items-list');
  const customerSelect = root.querySelector('#customer-select');
  const errorBox = root.querySelector('#bill-error');
  const customer = () => customers.find(value => value.id === Number(customerSelect.value));
  function totals() {
    const selected = customer();
    return billingTotals(items, { supplierState: company.stateCode,
      buyerState: selected ? selected.gstin?.slice(0, 2) || selected.state_code : company.stateCode,
      existingDiscount });
  }
  function showError(message, input, focus = true) {
    errorBox.textContent = message; errorBox.hidden = false;
    if (input) { input.setAttribute('aria-invalid', 'true'); if (focus) input.focus(); }
    else if (focus) errorBox.focus();
  }
  function clearError() {
    errorBox.hidden = true;
    root.querySelectorAll('[aria-invalid]').forEach(element => element.removeAttribute('aria-invalid'));
  }
  function paintTotals() {
    const values = totals();
    root.querySelector('#t-subtotal').textContent = money2(values.subtotal);
    if (existingDiscount) root.querySelector('#t-discount').textContent = '−' + money2(values.discount);
    root.querySelector('#t-tax').textContent = money2(values.tax);
    root.querySelector('#t-total').textContent = money2(values.total);
    root.querySelector('#round-line').hidden = !values.roundOff;
    root.querySelector('#t-round').textContent = (values.roundOff < 0 ? '−' : '+') + money2(Math.abs(values.roundOff));
    root.querySelector('#amount-words').textContent = amountInWords(values.total);
    root.querySelector('#bill-ready').textContent = customer() && items.every(item => item.description)
      ? `For ${customer().name} · ${items.length} product${items.length === 1 ? '' : 's'}` : 'Choose a customer and a product to start.';
    root.querySelector('#tax-details').innerHTML = `<div class="billing-summary-line"><span>CGST</span><b>${money2(values.cgst)}</b></div><div class="billing-summary-line"><span>SGST</span><b>${money2(values.sgst)}</b></div><div class="billing-summary-line"><span>IGST</span><b>${money2(values.igst)}</b></div><p class="billing-help">Tax is worked out automatically from the products and customer’s state.</p>`;
    list.querySelectorAll('[data-line-total]').forEach((element, index) => { element.textContent = money2(values.lines[index].total); });
    list.querySelectorAll('[data-less]').forEach((button, index) => { button.disabled = Number(items[index].qty) <= 1; });
  }
  function paintCustomer() {
    const selected = customer();
    root.querySelector('#customer-card').innerHTML = selected ? `<div><b>${esc(selected.name)}</b><span>${esc(meta.states?.[selected.state_code] || selected.state_code)}${selected.phone ? ' · ' + esc(selected.phone) : ''}</span></div><details><summary>Customer details</summary><p>${esc(selected.billing_address || '')}</p><p>${selected.gstin ? 'GSTIN: ' + esc(selected.gstin) : 'Retail customer (no GST number)'}</p></details>` : '';
  }
  function paintItems(focusIndex) {
    list.innerHTML = items.map((item, index) => {
      const chosen = products.find(product => product.id === item.productId) || products.find(product => product.name === item.description);
      const legacy = !chosen && !!item.description;
      return `<article class="billing-product" aria-label="Product ${index + 1}">
        <div class="billing-product-top"><span>Product ${index + 1}</span>${items.length > 1 ? `<button type="button" class="btn btn-ghost" data-remove="${index}" aria-label="Remove product ${index + 1}">Remove</button>` : ''}</div>
        <label class="field"><span>Product name</span><select class="select product-pick" data-search-options="Search products" data-index="${index}" required aria-label="Product ${index + 1} name"><option value="">Choose a product</option>${legacy ? `<option value="existing" selected>${esc(item.description)} (existing item)</option>` : ''}${products.map(product => {
          const added = items.some((other, otherIndex) => otherIndex !== index && (other.productId === product.id || other.description === product.name));
          return `<option value="${product.id}" ${chosen?.id === product.id ? 'selected' : ''} ${added ? 'disabled' : ''}>${esc(product.name)}${added ? ' (already added)' : ''}</option>`;
        }).join('')}</select></label>
        <div class="billing-product-bottom">
          <div class="billing-quantity"><label for="billing-qty-${index}">How many?${item.description ? ' (' + esc(item.unit) + ')' : ''}</label><div><button type="button" class="btn" data-less="${index}" aria-label="One less of product ${index + 1}">−</button><input class="input num" id="billing-qty-${index}" data-qty="${index}" type="number" inputmode="decimal" min="0.001" max="1000000" step="0.001" value="${esc(item.qty)}" required><button type="button" class="btn" data-more="${index}" aria-label="One more of product ${index + 1}">+</button></div></div>
          <div class="billing-product-price"><span>Price each</span><b>${item.description ? money2(item.inclusiveRate ?? item.rate) : '—'}</b><small>${item.description ? esc(item.gstRate) + (item.inclusiveRate == null ? '% GST added' : '% GST included') : 'Choose a product first'}</small></div>
          <div class="billing-product-total"><span>With tax</span><b data-line-total>₹0.00</b></div>
        </div>
        ${item.description ? `<details class="billing-product-details"><summary>Product details</summary><span>HSN ${esc(item.hsn)} · Stock unit ${esc(item.unit)}</span></details>` : ''}
      </article>`;
    }).join('');
    list.querySelectorAll('.product-pick').forEach(select => {
      select.onchange = () => {
        const index = Number(select.dataset.index), product = products.find(value => value.id === Number(select.value));
        const quantity = items[index].qty;
        items[index] = product ? { productId: product.id, description: product.name, hsn: product.hsn, unit: product.unit, qty: quantity, rate: product.rate, gstRate: product.gst_rate, inclusiveRate: product.inclusive_rate } : blankItem();
        clearError(); paintItems(index);
      };
    });
    list.querySelectorAll('[data-qty]').forEach(input => {
      input.oninput = () => { items[Number(input.dataset.qty)].qty = input.value; clearError(); paintTotals(); };
      input.onblur = () => { if (!input.validity.valid) showError('Enter a quantity above zero, using up to 3 decimal places.', input, false); };
    });
    for (const action of ['less', 'more']) list.querySelectorAll(`[data-${action}]`).forEach(button => {
      button.onclick = () => {
        const index = Number(button.dataset[action]);
        items[index].qty = Math.max(1, Math.min(1000000, Math.round(((Number(items[index].qty) || 0) + (action === 'more' ? 1 : -1)) * 1000) / 1000));
        list.querySelector(`[data-qty="${index}"]`).value = items[index].qty;
        clearError(); paintTotals();
      };
    });
    list.querySelectorAll('[data-remove]').forEach(button => button.onclick = () => {
      items.splice(Number(button.dataset.remove), 1); clearError(); paintItems(Math.max(0, Number(button.dataset.remove) - 1));
    });
    paintTotals();
    if (focusIndex != null) list.querySelector(`[data-qty="${focusIndex}"]`)?.focus();
  }
  customerSelect.onchange = () => { clearError(); paintCustomer(); paintTotals(); };
  root.querySelector('#add-item').onclick = () => {
    if (items.length >= 50) return showError('A bill can contain up to 50 products.');
    items.push(blankItem()); clearError(); paintItems(); list.querySelector(`[data-index="${items.length - 1}"]`).focus();
  };
  root.querySelector('#file-input').onchange = async event => {
    const input = event.target, file = input.files[0]; originalFile = null;
    if (!file) { root.querySelector('#file-name').textContent = editing?.originalFile || 'PDF or image, up to 4 MB'; return; }
    if (file.size > 4 * 1024 * 1024 || !/\.(pdf|png|jpe?g|webp)$/i.test(file.name)) { input.value = ''; return showError('Choose a PDF or image smaller than 4 MB.', input); }
    loadingFile = true; root.querySelector('#file-name').textContent = 'Reading file…';
    try {
      originalFile = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Could not read this file. Please choose it again.')); reader.readAsDataURL(file); });
      root.querySelector('#file-name').textContent = file.name;
    } catch (error) { showError(error.message, input); }
    finally { loadingFile = false; }
  };
  function payload() {
    clearError();
    if (!customer()) { showError('First, choose the customer’s name.', customerSelect); return null; }
    for (let index = 0; index < items.length; index++) {
      if (!items[index].description) { showError(`Choose a name for product ${index + 1}.`, list.querySelector(`[data-index="${index}"]`)); return null; }
      const quantity = list.querySelector(`[data-qty="${index}"]`);
      if (!quantity.validity.valid || !Number.isFinite(Number(items[index].qty))) { showError(`Check how many of product ${index + 1} you are selling.`, quantity); return null; }
    }
    const date = root.querySelector('#invoice-date');
    if (!date.validity.valid || date.value > todayISO()) { root.querySelector('#bill-extra').open = true; showError('Choose today or an earlier date for this bill.', date); return null; }
    if (loadingFile) { showError('Please wait a moment for the attached file to finish loading.'); return null; }
    return { customerId: customer().id, items: items.map(item => ({ ...item, qty: Number(item.qty) })),
      discount: existingDiscount, invoiceDate: date.value, paymentTerms: root.querySelector('#payment-terms').value.trim() || '30 days credit', notes: root.querySelector('#notes').value.trim(), originalFile };
  }
  form.onsubmit = async event => {
    event.preventDefault(); if (saving) return;
    const data = payload(); if (!data) return;
    saving = true; const saveButton = root.querySelector('#save-btn'); saveButton.disabled = true; saveButton.textContent = 'Saving…';
    try {
      const response = savedBill ? await put('/api/bills/' + savedBill.id, data) : await post('/api/bills', data);
      savedBill = response.bill; await ctx.refreshMeta(); showSaved();
    } catch (error) { showError(error.message); saveButton.disabled = false; saveButton.textContent = 'Save bill'; }
    finally { saving = false; }
  };
  function showSaved() {
    root.innerHTML = `<section class="billing-saved billing-section" aria-labelledby="bill-saved-title"><span class="billing-success-mark">${icon('check', 28)}</span><h1 id="bill-saved-title" tabindex="-1">${savedBill.status === 'preparing' ? 'Your bill is saved' : 'Sent for checking'}</h1><p>${esc(savedBill.customerName)} · ${esc(savedBill.id)}</p><div class="billing-grand"><span>Bill total</span><b>${money2(savedBill.total)}</b></div><p class="billing-help">${savedBill.status === 'preparing' ? 'This is a draft. You can print it, keep editing, or send it to Main records.' : 'Main records can now check and approve this bill.'}</p><div class="form-error" data-send-error role="alert" hidden></div><div class="billing-saved-actions">${savedBill.status === 'preparing' ? '<button class="btn btn-primary" data-send>Send for checking</button>' : ''}<a class="btn" href="#/invoice/${savedBill.id}" target="_blank" rel="noopener">${icon('print')} Print draft</a>${savedBill.status === 'preparing' ? '<button class="btn" data-edit>Keep editing</button>' : ''}<a class="btn" href="#/bills/${savedBill.id}">View bill</a></div><button class="btn billing-another" data-another>Make another bill</button></section>`;
    root.querySelector('#bill-saved-title').focus();
    root.querySelector('[data-send]')?.addEventListener('click', async event => {
      const button = event.currentTarget, error = root.querySelector('[data-send-error]');
      button.disabled = true; button.textContent = 'Sending…'; error.hidden = true;
      try { const response = await post('/api/bills/' + savedBill.id + '/submit'); savedBill = response.bill; await ctx.refreshMeta(); showSaved(); }
      catch (failure) { error.textContent = failure.message; error.hidden = false; button.disabled = false; button.textContent = 'Send for checking'; }
    });
    root.querySelector('[data-edit]')?.addEventListener('click', () => {
      if (ctx.query.id === savedBill.id) render(root, { ...ctx, query: { id: savedBill.id } });
      else location.hash = '#/new-bill?id=' + savedBill.id;
    });
    root.querySelector('[data-another]').onclick = () => {
      if (ctx.query.id) location.hash = '#/new-bill'; else render(root, { ...ctx, query: {} });
    };
  }
  paintCustomer(); paintItems();
}
