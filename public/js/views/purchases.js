import { get, post, put, downloadCsv } from '../api.js';
import { stateOptions, validateGstin } from '../ui.js';
import { esc, icon, toast, money2, qty, field, select, option, tabs, canWrite, formModal, bindSearch, exported, paymentDialog, creditDialog, todayISO, simpleHeader, simpleSteps, simpleEmpty, activityPeriodSelect, workspaceToolbar, renderWorkspace } from '../operations-ui.js';
import { billingTotals } from '../billing-totals.js';
import { activityPeriod, purchaseFilters, purchaseMatches, purchaseOverview } from '../operations-overview.js';
import { purchaseDashboard } from './purchase-dashboard.js';

const statusLabel = { draft: 'Not received yet', received: 'Goods received', cancelled: 'Cancelled' };

function purchasesUrl(view, period, status, product) {
  const params = new URLSearchParams();
  if (view !== 'overview') params.set('tab', view);
  if (period !== (view === 'bills' ? 'all' : 'month')) params.set('period', period);
  if (status) params.set('status', status);
  if (product) params.set('product', product);
  return '#/purchases' + (params.size ? '?' + params : '');
}

function purchaseBillRow(purchase, reviewUrl) {
  const id = esc(purchase.id);
  const draft = purchase.status === 'draft';
  const received = purchase.status === 'received';
  return `<article class="ops-record" data-search-card>
    <div class="ops-record-info">
      <div class="ops-record-name">
        <h3>${esc(purchase.supplier_name)}</h3>
        <span class="pill ${received ? 'ok' : draft ? 'warn' : ''}">${statusLabel[purchase.status]}</span>
      </div>
      <p>${esc(purchase.invoice_no || 'No supplier bill number yet')} · ${esc(purchase.purchase_date)} · ${id}</p>
    </div>
    <dl class="ops-record-totals">
      <div><dt>Bill total</dt><dd>${money2(purchase.total)}</dd></div>
      <div><dt>Still to pay</dt><dd>${received ? money2(Math.max(0, purchase.outstanding)) : 'After goods arrive'}</dd></div>
    </dl>
    <div class="ops-record-actions">
      <a class="btn" href="${esc(reviewUrl)}">View purchase</a>
    </div>
  </article>`;
}

function supplierRow(supplier, writable, states) {
  return `<article class="ops-record" data-search-card>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(supplier.name)}</h3></div>
      <p>${esc(supplier.phone || 'No phone added')}${supplier.email ? ' · ' + esc(supplier.email) : ''}</p>
    </div>
    <dl class="ops-record-totals">
      <div>
        <dt>${supplier.outstanding < 0 ? 'Credit with this supplier' : 'We still owe'}</dt>
        <dd>${money2(Math.abs(supplier.outstanding))}</dd>
      </div>
    </dl>
    <div class="ops-record-actions">
      <div class="btn-row">
        <a class="btn btn-primary" href="#/accounts?type=supplier&amp;id=${encodeURIComponent(supplier.id)}">Open account</a>
        ${writable ? `<button type="button" class="btn" data-edit-supplier="${esc(supplier.id)}">Edit supplier</button>` : ''}
      </div>
      <details class="ops-record-more">
        <summary>More details</summary>
        <p>${esc(supplier.address || 'No address added')}</p>
        <p>GSTIN: ${esc(supplier.gstin || 'Not registered')} · ${esc(states?.[supplier.state_code] || supplier.state_code)}</p>
        <dl class="ops-record-totals">
          <div><dt>Total bought</dt><dd>${money2(supplier.purchased)}</dd></div>
          <div><dt>Payments made</dt><dd>${money2(supplier.paid)}</dd></div>
          <div><dt>Supplier credits</dt><dd>${money2(supplier.credits)}</dd></div>
        </dl>
      </details>
    </div>
  </article>`;
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const [pData, sData, inventory] = await Promise.all([get('/api/purchases'), get('/api/suppliers'), get('/api/inventory')]);
  if (location.hash !== requestedHash) return;
  const purchases = pData.purchases, suppliers = sData.suppliers, products = inventory.products;
  const supplierTab = !ctx.query.id && ctx.query.tab === 'suppliers', writable = canWrite(ctx);
  const view = supplierTab ? 'suppliers' : ctx.query.tab === 'bills' || ctx.query.status || ctx.query.id || ctx.query.buyProduct ? 'bills' : 'overview';
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const today = todayISO();
  const { period, from, to } = activityPeriod(today, ctx.query.period ?? (view === 'bills' ? 'all' : 'month'));
  const reportParams = new URLSearchParams({ tab: 'purchases', ...(from && { from, to }) });
  const filter = purchaseFilters.some(([key]) => key === ctx.query.status) ? ctx.query.status : '';
  const product = view === 'bills' ? products.find(item => String(item.id) === ctx.query.product) : null;
  const review = ctx.query.id ? purchases.find(purchase => purchase.id === ctx.query.id) : null;
  const prefill = writable && view === 'bills' && !ctx.query.id && ctx.query.buyProduct
    ? products.find(item => String(item.id) === ctx.query.buyProduct) : null;
  const buyQuantity = Math.round(Number(ctx.query.buyQuantity) * 1000) / 1000;
  const billsUrl = purchasesUrl('bills', period, filter, product?.id);
  const shown = view === 'bills' ? purchases.filter(purchase =>
    purchaseMatches(purchase, filter, today)
    && (!product || purchase.items.some(item => Number(item.productId) === product.id))
    && (!from || (purchase.purchase_date >= from && purchase.purchase_date <= to))) : [];
  const navigation = tabs([
    { key: 'overview', label: 'Overview', href: purchasesUrl('overview', period) },
    { key: 'bills', label: 'What we bought', href: purchasesUrl('bills', period) },
    { key: 'suppliers', label: 'Our suppliers', href: purchasesUrl('suppliers', period) }
  ], view);
  const search = `<label class="field">
    <span>${supplierTab ? 'Find a supplier' : 'Find a supplier or bill'}</span>
    <input class="input" type="search" id="purchase-search" placeholder="${supplierTab ? 'Type a supplier name' : 'Type a name or bill number'}">
  </label>`;
  renderWorkspace(root, `<div class="simple-page ops-workspace" data-workspace="purchases">
    ${simpleHeader('Purchases', 'Track incoming goods and supplier payments.', writable && !ctx.query.id && view !== 'overview'
      ? supplierTab ? '<button class="btn btn-primary" data-supplier>Add supplier</button>'
        : '<button class="btn btn-primary" data-new>Add purchase</button>' : '')}
    ${workspaceToolbar(navigation, `${activityPeriodSelect(period)}
      <a class="btn btn-sm" href="#/reports?${esc(reportParams.toString())}">Purchase report ${icon('arrowRight')}</a>`)}
     ${ctx.query.id ? (review ? purchaseDetail(review) : `<section class="simple-section">${simpleEmpty('Purchase unavailable')}<a href="${esc(billsUrl)}">Back to purchase bills</a></section>`) :
    view === 'overview' ? purchaseDashboard(purchaseOverview(purchases, today, period), suppliers) : `
    ${simpleSteps(['Record the supplier bill', 'Mark goods received', 'Record payment'])}
    <section class="simple-section ops-records">
      <div class="simple-section-head">
        <h2>${supplierTab ? 'Our suppliers' : 'Purchase bills'}</h2>
        <div class="ops-record-filters">
          ${search}
          ${supplierTab ? '' : select('Show', 'status', purchaseFilters.map(([value, label]) => option(value, label, filter)).join(''))}
        </div>
      </div>
      ${prefill ? `<div class="ops-filter-summary"><span>Reorder: <strong>${esc(prefill.name)}</strong>. Add purchase opens a prefilled draft.</span><a href="${esc(billsUrl)}">Clear reorder selection</a></div>` : ''}
      ${product ? `<div class="ops-filter-summary"><span>Product: <strong>${esc(product.name)}</strong></span><a href="${esc(purchasesUrl('bills', period, filter))}">Clear product filter</a></div>` : ''}
      ${supplierTab ? suppliers.map(supplier => supplierRow(supplier, writable, ctx.state.meta?.states)).join('')
        || simpleEmpty('Add your first supplier', 'A supplier is the person or business you buy from.')
        : shown.map(purchase => purchaseBillRow(purchase, billsUrl + '&id=' + encodeURIComponent(purchase.id))).join('') || (from || filter || product
        ? simpleEmpty('No matching purchases', 'Choose another activity period or purchase status.')
        : simpleEmpty('No purchases here yet', writable ? 'Choose Add purchase to enter a supplier bill.' : 'Purchase bills appear here when they are added.'))}
    </section>
    <details class="simple-tools"><summary>More options</summary><button class="btn" data-export>Download received purchases (CSV)</button><p class="simple-help">Saving a purchase keeps a draft. Stock and supplier balances update only after you confirm that the goods arrived. Received purchases stay locked.</p></details>`}
    </div>`);
  bindSearch(root, '#purchase-search', '[data-search-card]');
  root.querySelector('[name=status]')?.addEventListener('change', event => {
    location.hash = purchasesUrl('bills', period, event.target.value, product?.id);
  });
  root.querySelector('[name=period]')?.addEventListener('change', event => {
    const target = purchasesUrl(view, event.target.value, filter, product?.id);
    location.hash = ctx.query.id ? target + '&id=' + encodeURIComponent(ctx.query.id) : target;
  });
  root.querySelector('[data-export]')?.addEventListener('click', () =>
    exported(() => downloadCsv('/api/reports/operations/export?type=purchases', 'sithee-received-purchases.csv')));
  root.querySelector('[data-supplier]')?.addEventListener('click', () => supplierForm());
  root.querySelector('[data-new]')?.addEventListener('click', () => purchaseForm(null, prefill
    ? { productId: prefill.id, qty: buyQuantity > 0 && buyQuantity <= 1000000 ? buyQuantity : 1, rate: prefill.average_cost || 0 }
    : undefined));
  root.querySelectorAll('[data-edit-supplier]').forEach(button => button.onclick = () => supplierForm(suppliers.find(supplier => supplier.id === Number(button.dataset.editSupplier))));
  root.querySelector('[data-credit]')?.addEventListener('click', () => creditDialog(review, refresh));
  root.querySelectorAll('[data-edit]').forEach(button => button.onclick = () => purchaseForm(purchases.find(purchase => purchase.id === button.dataset.edit)));
  root.querySelectorAll('[data-pay]').forEach(button => button.onclick = () => paymentDialog('supplier', purchases.find(purchase => purchase.id === button.dataset.pay), refresh));
  for (const action of ['receive', 'cancel']) root.querySelectorAll(`[data-${action}]`).forEach(button => button.onclick = () => {
    const purchase = purchases.find(purchase => purchase.id === button.dataset[action]);
    formModal({ title: action === 'receive' ? 'Have all the goods arrived?' : 'Cancel this purchase?', submit: action === 'receive' ? 'Yes, add goods to stock' : 'Yes, cancel this purchase',
      body: `<p class="simple-form-help">${action === 'receive' ? 'Confirm that every item on this purchase has arrived. We will add the goods to stock and record the amount owed to the supplier.' : 'This cancels the draft. Your stock and supplier balance will stay the same.'}</p><p><b>${esc(purchase.supplier_name)}</b> · ${esc(purchase.id)} · ${money2(purchase.total)}</p>`,
      onSubmit: async () => { await post(`/api/purchases/${purchase.id}/${action}`); toast(action === 'receive' ? 'Goods received and stock updated' : 'Purchase cancelled'); await refresh(); } });
  });

  function supplierForm(s = {}) {
    const states = ctx.state.meta?.states || {};
    const selectedState = s.state_code || ctx.state.company.stateCode;
    const stateChoices = stateOptions(states)
      .sort(([, a], [, b]) => a.localeCompare(b, 'en-IN'))
      .map(([code, name]) => option(code, name, selectedState)).join('');
    const { form } = formModal({
      title: s.id ? 'Edit supplier' : 'Add a supplier',
      submit: 'Save supplier',
      body: `<p class="simple-form-help">A supplier is the person or business you buy from.</p>
        <div class="form-grid">
          ${field('Supplier name', 'name', s.name, 'text', 'required minlength="3" maxlength="120"')}
          ${select('State', 'state_code', stateChoices)}
          ${field('Phone (optional)', 'phone', s.phone, 'tel', 'maxlength="25"')}
        </div>
        <details class="simple-more" ${s.gstin ? 'open' : ''}>
          <summary>Tax and contact details</summary>
          <div class="form-grid">
            ${field('GST number (GSTIN, if registered)', 'gstin', s.gstin, 'text', 'maxlength="15" spellcheck="false" autocapitalize="characters" aria-describedby="supplier-gstin-hint"')}
            ${field('Email (optional)', 'email', s.email, 'email')}
            ${field('Address (optional)', 'address', s.address, 'text', 'maxlength="400"')}
          </div>
          <p id="supplier-gstin-hint" class="simple-help">A valid GSTIN selects the state automatically.</p>
        </details>`,
      onSubmit: async values => {
        if (s.id) await put(`/api/suppliers/${s.id}`, values);
        else await post('/api/suppliers', values);
        toast('Supplier saved');
        await refresh();
      }
    });
    const { gstin, state_code: stateSelect } = form.elements;
    let manualState = stateSelect.value;
    const syncState = () => {
      const result = validateGstin(gstin.value);
      const inferredState = result.ok && Object.hasOwn(states, result.state) ? result.state : '';
      stateSelect.value = inferredState || manualState;
      stateSelect.disabled = Boolean(inferredState);
    };
    stateSelect.addEventListener('change', () => { manualState = stateSelect.value; });
    gstin.addEventListener('input', syncState);
    syncState();
  }
  function purchaseForm(p, firstLine = { productId: '', qty: 1, rate: 0 }) {
    if (!suppliers.length) { toast('Add a supplier first', 'info'); supplierForm(); return; }
    if (!products.length) { toast('Add products in Inventory first', 'info'); return; }
    const lines = p ? p.items.map(i => ({ productId: i.productId, qty: i.qty, rate: i.rate })) : [firstLine];
    const modal = formModal({ title: p ? `Edit purchase ${p.id}` : 'Add a purchase', size: 'modal-lg', submit: 'Save purchase',
      body: `<h4>1. Who did you buy from?</h4><div class="form-grid mt-2">${select('Supplier name', 'supplierId', option('', 'Choose a supplier') + suppliers.map(s => option(s.id, s.name, p?.supplier_id)).join(''), 'required')}${field('Supplier’s bill number', 'invoiceNo', p?.invoice_no, 'text', 'maxlength="60"')}</div><h4 class="mt-3">2. What did you buy?</h4><div class="purchase-lines" data-lines></div><button class="btn mt-2" type="button" data-add-line>Add another product</button><h4 class="mt-3">3. Check the total</h4><div class="ops-estimate" aria-live="polite" data-estimate></div><details class="simple-more"><summary>Extra details</summary><div class="form-grid">${field('Purchase date', 'purchaseDate', p?.purchase_date || todayISO(), 'date', 'required')}${field('Pay the supplier by (optional)', 'dueDate', p?.due_date, 'date')}${field('Notes (optional)', 'notes', p?.notes, 'text', 'maxlength="1000"')}</div></details><p class="simple-form-help">Saving keeps this as a draft. When all the goods arrive, choose Goods have arrived. Add the supplier’s bill number before receiving goods.</p>`,
      onSubmit: async values => {
        const input = { ...values, items: lines };
        if (p) {
          await put(`/api/purchases/${p.id}`, input);
          toast('Purchase draft saved');
          await refresh();
        } else {
          const { purchase } = await post('/api/purchases', input);
          toast('Purchase draft saved');
          await ctx.refreshMeta();
          location.hash = billsUrl + '&id=' + encodeURIComponent(purchase.id);
        }
      } });
    const lineRoot = modal.root.querySelector('[data-lines]');
    function estimate() {
      const supplier = suppliers.find(supplier => supplier.id === Number(modal.form.querySelector('[name=supplierId]').value));
      const total = billingTotals(lines.map(line => ({ ...line, gstRate: products.find(product => product.id === Number(line.productId))?.gst_rate || 0 })), { supplierState: supplier?.state_code || ctx.state.company.stateCode, buyerState: ctx.state.company.stateCode });
      modal.root.querySelector('[data-estimate]').textContent = 'Total, including tax: ' + money2(total.total);
    }
    function paint() {
      lineRoot.innerHTML = lines.map((line, i) => `<div class="purchase-line"><label class="field"><span>Product ${i + 1}</span><select class="select" data-product="${i}" required>${option('', 'Choose a product')}${products.map(p => option(p.id, p.name, line.productId)).join('')}</select></label><label class="field"><span>How many?</span><input class="input" type="number" data-qty="${i}" value="${esc(line.qty)}" min="0.001" step="0.001" required></label><label class="field"><span>Price each (before tax)</span><input class="input" type="number" data-rate="${i}" value="${esc(line.rate)}" min="0" step="0.01" required></label><button class="btn" type="button" data-remove="${i}" aria-label="Remove purchase line ${i + 1}">Remove</button></div>`).join('');
      lineRoot.querySelectorAll('[data-product]').forEach(el => el.onchange = () => { const line = lines[Number(el.dataset.product)]; line.productId = Number(el.value); const product = products.find(p => p.id === line.productId); line.rate = product?.average_cost || 0; paint(); });
      for (const name of ['qty', 'rate']) lineRoot.querySelectorAll(`[data-${name}]`).forEach(el => el.oninput = () => { lines[Number(el.dataset[name])][name] = Number(el.value); estimate(); });
      lineRoot.querySelectorAll('[data-remove]').forEach(el => el.onclick = () => { if (lines.length === 1) return toast('Keep at least one purchase line', 'info'); lines.splice(Number(el.dataset.remove), 1); paint(); });
      estimate();
    }
    modal.root.querySelector('[data-add-line]').onclick = () => { if (lines.length >= 50) return toast('Maximum 50 lines', 'info'); lines.push({ productId: '', qty: 1, rate: 0 }); paint(); };
    modal.form.querySelector('[name=supplierId]').onchange = estimate;
    paint();
  }
  function purchaseDetail(p) {
    const id = esc(p.id), draft = p.status === 'draft', received = p.status === 'received';
    const ready = Boolean(p.invoice_no?.trim());
    return `<section class="simple-section purchase-detail" aria-labelledby="purchase-detail-title">
      <div class="simple-section-head">
        <div><h2 id="purchase-detail-title">${esc(p.supplier_name)} · ${id}</h2>
          <p class="simple-help">${esc(p.invoice_no || 'No supplier bill number yet')} · ${esc(p.purchase_date)} · ${statusLabel[p.status]}</p></div>
        <a class="btn btn-sm" href="${esc(billsUrl)}">Back to purchase bills</a>
      </div>
      <div class="simple-facts">
        <div><span>Bill total</span><b>${money2(p.total)}</b></div>
        <div><span>Still to pay</span><b>${received ? money2(Math.max(0, p.outstanding)) : 'After goods arrive'}</b></div>
        <div><span>Payment due</span><b>${esc(p.due_date || 'Not set')}</b></div>
      </div>
      <h3>Products on this bill</h3>
      <ul class="simple-history">${p.items.map(item => `<li>
        <div class="simple-history-line"><h3>${esc(item.description)}</h3><b>${money2(item.amount)}</b></div>
        <p>${qty(item.qty)} ${esc(item.unit)} × ${money2(item.rate)} before tax · Tax ${money2(item.cgstAmount + item.sgstAmount + item.igstAmount)}</p>
      </li>`).join('')}</ul>
      <details class="simple-more"><summary>Payments, credits and notes</summary>
        <div class="simple-facts"><div><span>Payments made</span><b>${money2(p.paid)}</b></div><div><span>Supplier credits</span><b>${money2(p.creditTotal)}</b></div></div>
        ${p.outstanding < 0 ? `<p class="simple-help">Credit with this supplier: ${money2(-p.outstanding)}</p>` : ''}
        ${p.notes ? `<p class="simple-help">${esc(p.notes)}</p>` : ''}
        ${p.payments.length ? '<h4>Payments made</h4><ul class="simple-history">' + p.payments.map(payment => `<li><b>${money2(payment.amount)}</b> · ${esc(payment.payment_date)} · ${esc(payment.reference)}</li>`).join('') + '</ul>' : ''}
        ${p.credits.length ? '<h4>Supplier credit notes</h4><ul class="simple-history">' + p.credits.map(credit => `<li><b>${money2(credit.amount)}</b> · ${esc(credit.credit_date)} · ${esc(credit.reference)}<p>${esc(credit.reason)}</p></li>`).join('') + '</ul>' : ''}
      </details>
      <div class="btn-row record-detail-actions">
        ${writable && draft ? `<button type="button" class="btn ${ready ? '' : 'btn-primary'}" data-edit="${id}">${ready ? 'Edit purchase' : 'Enter bill number'}</button>
          ${ready ? `<button type="button" class="btn btn-primary" data-receive="${id}">Goods have arrived</button>` : ''}
          <button type="button" class="btn" data-cancel="${id}">Cancel purchase</button>` : ''}
        ${writable && received ? `${p.outstanding > 0 ? `<button type="button" class="btn btn-primary" data-pay="${id}">Record payment</button>` : ''}
          <button type="button" class="btn" data-credit>Add supplier credit note</button>` : ''}
        <a class="btn" href="#/accounts?type=supplier&amp;id=${encodeURIComponent(p.supplier_id)}">Supplier account</a>
      </div>
    </section>`;
  }
}
