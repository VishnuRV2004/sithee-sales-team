import { get, post, put, downloadCsv } from '../api.js';
import { stateOptions, validateGstin } from '../ui.js';
import { esc, toast, money2, qty, field, select, option, tabs, kpi, canWrite, formModal, bindSearch, exported, paymentDialog, creditDialog, todayISO, simpleHeader, simpleSteps, simpleEmpty } from '../operations-ui.js';
import { billingTotals } from '../billing-totals.js';

export async function render(root, ctx) {
  const [pData, sData, inventory] = await Promise.all([get('/api/purchases'), get('/api/suppliers'), get('/api/inventory')]);
  const purchases = pData.purchases, suppliers = sData.suppliers, products = inventory.products;
  const supplierTab = ctx.query.tab === 'suppliers', writable = canWrite(ctx);
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const received = purchases.filter(purchase => purchase.status === 'received');
  const shown = purchases.filter(purchase => !ctx.query.status || purchase.status === ctx.query.status);
  const statusLabel = { draft: 'Not received yet', received: 'Goods received', cancelled: 'Cancelled' };
  root.innerHTML = `<div class="simple-page">
    ${simpleHeader('Purchases', 'Keep track of what you buy and what you owe suppliers.', writable ? '<button class="btn btn-primary" data-new>Add purchase</button><button class="btn" data-supplier>Add supplier</button>' : '')}
    ${simpleSteps(['Choose a supplier', 'Add what you bought', 'Mark goods received'])}
    ${tabs([{ key: 'purchases', label: 'What we bought', href: '#/purchases' }, { key: 'suppliers', label: 'Our suppliers', href: '#/purchases?tab=suppliers' }], supplierTab ? 'suppliers' : 'purchases')}
    <div class="kpi-grid">${kpi('Waiting for goods', purchases.filter(purchase => purchase.status === 'draft').length)}${kpi('Purchases received', received.length)}${kpi('We still owe', money2(received.reduce((sum, purchase) => sum + Math.max(0, purchase.outstanding), 0)), 'Current unpaid purchase bills')}</div>
    <section class="simple-section">
      <div class="simple-section-head"><h2>${supplierTab ? 'Our suppliers' : 'Purchase bills'}</h2><label class="field"><span>Find a supplier or bill</span><input class="input" type="search" id="purchase-search" placeholder="Type a name or bill number"></label></div>
      ${!supplierTab ? `<div class="simple-filter-bar">${select('Show', 'status', [['', 'All purchases'], ['draft', 'Waiting for goods'], ['received', 'Goods received'], ['cancelled', 'Cancelled']].map(([value, label]) => option(value, label, ctx.query.status || '')).join(''))}</div>` : ''}
      <div class="simple-card-grid">${supplierTab ? suppliers.map(supplier => `<article class="simple-record" data-search-card>
        <h3>${esc(supplier.name)}</h3><p class="simple-meta">${esc(supplier.phone || 'No phone added')}${supplier.email ? ' · ' + esc(supplier.email) : ''}</p>
        <p class="simple-meta">${supplier.outstanding < 0 ? 'Credit with this supplier' : 'We still owe'}</p><div class="simple-number">${money2(Math.abs(supplier.outstanding))}</div>
        <div class="btn-row"><a class="btn btn-primary" href="#/accounts?type=supplier&id=${supplier.id}">Open account</a>${writable ? `<button class="btn" data-edit-supplier="${supplier.id}">Edit supplier</button>` : ''}</div>
        <details class="simple-more"><summary>More details</summary><p class="simple-meta">${esc(supplier.address || 'No address added')}</p><p class="simple-meta">GSTIN: ${esc(supplier.gstin || 'Not registered')} · ${esc(ctx.state.meta?.states?.[supplier.state_code] || supplier.state_code)}</p><div class="simple-facts"><div><span>Total bought</span><b>${money2(supplier.purchased)}</b></div><div><span>Payments made</span><b>${money2(supplier.paid)}</b></div><div><span>Supplier credits</span><b>${money2(supplier.credits)}</b></div></div></details>
      </article>`).join('') || simpleEmpty('Add your first supplier', 'A supplier is the person or business you buy from.') : shown.map(purchase => `<article class="simple-record" data-search-card>
        <div class="simple-record-head"><h3>${esc(purchase.supplier_name)}</h3><span class="pill ${purchase.status === 'received' ? 'ok' : purchase.status === 'draft' ? 'warn' : ''}">${statusLabel[purchase.status]}</span></div>
        <p class="simple-meta">${esc(purchase.invoice_no || 'No supplier bill number yet')} · ${esc(purchase.purchase_date)}</p><p class="simple-meta">${esc(purchase.id)}</p>
        <div class="simple-facts"><div><span>Bill total</span><b>${money2(purchase.total)}</b></div><div><span>Still to pay</span><b>${purchase.status === 'received' ? money2(Math.max(0, purchase.outstanding)) : 'After goods arrive'}</b></div></div>
        <div class="btn-row">${writable && purchase.status === 'draft' ? `<button class="btn btn-primary" data-receive="${purchase.id}">Goods have arrived</button>` : ''}${writable && purchase.status === 'received' && purchase.outstanding > 0 ? `<button class="btn btn-primary" data-pay="${purchase.id}">Record payment</button>` : ''}<button class="btn" data-open="${purchase.id}">View purchase</button></div>
        <details class="simple-more"><summary>More options</summary><div class="btn-row">${writable && purchase.status === 'draft' ? `<button class="btn" data-edit="${purchase.id}">Edit purchase</button><button class="btn" data-cancel="${purchase.id}">Cancel purchase</button>` : ''}<a class="btn" href="#/accounts?type=supplier&id=${purchase.supplier_id}">Supplier account</a></div><p class="simple-meta">Payment due: ${esc(purchase.due_date || 'Not set')}</p>${purchase.outstanding < 0 ? `<p class="simple-meta">Credit with supplier: ${money2(-purchase.outstanding)}</p>` : ''}</details>
      </article>`).join('') || simpleEmpty('No purchases here yet', writable ? 'Choose Add purchase to enter a supplier bill.' : 'Purchase bills appear here when they are added.')}</div>
    </section>
    <details class="simple-tools"><summary>More options</summary><button class="btn" data-export>Download received purchases (CSV)</button><p class="simple-help">Saving a purchase keeps a draft. Stock and supplier balances update only after you confirm that the goods arrived. Received purchases stay locked.</p></details>
    </div>`;
  bindSearch(root, '#purchase-search', '[data-search-card]');
  root.querySelector('[name=status]')?.addEventListener('change', event => { location.hash = '#/purchases' + (event.target.value ? '?status=' + event.target.value : ''); });
  root.querySelector('[data-export]').onclick = () => exported(() => downloadCsv('/api/reports/operations/export?type=purchases', 'sithee-received-purchases.csv'));
  root.querySelector('[data-supplier]')?.addEventListener('click', () => supplierForm());
  root.querySelector('[data-new]')?.addEventListener('click', () => purchaseForm());
  root.querySelectorAll('[data-edit-supplier]').forEach(button => button.onclick = () => supplierForm(suppliers.find(supplier => supplier.id === Number(button.dataset.editSupplier))));
  root.querySelectorAll('[data-open]').forEach(button => button.onclick = () => purchaseDetail(purchases.find(purchase => purchase.id === button.dataset.open)));
  root.querySelectorAll('[data-edit]').forEach(button => button.onclick = () => purchaseForm(purchases.find(purchase => purchase.id === button.dataset.edit)));
  root.querySelectorAll('[data-pay]').forEach(button => button.onclick = () => paymentDialog('supplier', purchases.find(purchase => purchase.id === button.dataset.pay), refresh));
  for (const action of ['receive', 'cancel']) root.querySelectorAll(`[data-${action}]`).forEach(button => button.onclick = () => {
    const purchase = purchases.find(purchase => purchase.id === button.dataset[action]);
    formModal({ title: action === 'receive' ? 'Have all the goods arrived?' : 'Cancel this purchase?', submit: action === 'receive' ? 'Yes, add goods to stock' : 'Yes, cancel this purchase',
      body: `<p class="simple-form-help">${action === 'receive' ? 'Confirm that every item on this purchase has arrived. We will add the goods to stock and record the amount owed to the supplier.' : 'This cancels the draft. Your stock and supplier balance will stay the same.'}</p><p><b>${esc(purchase.supplier_name)}</b> · ${esc(purchase.id)} · ${money2(purchase.total)}</p>`,
      onSubmit: async () => { await post(`/api/purchases/${purchase.id}/${action}`); toast(action === 'receive' ? 'Goods received and stock updated' : 'Purchase cancelled'); await refresh(); } });
  });

  if (ctx.query.id) {
    const selected = purchases.find(purchase => purchase.id === ctx.query.id);
    if (selected) purchaseDetail(selected);
  }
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
  function purchaseForm(p) {
    if (!suppliers.length) { toast('Add a supplier first', 'info'); supplierForm(); return; }
    if (!products.length) { toast('Add products in Inventory first', 'info'); return; }
    const lines = p ? p.items.map(i => ({ productId: i.productId, qty: i.qty, rate: i.rate })) : [{ productId: '', qty: 1, rate: 0 }];
    const modal = formModal({ title: p ? `Edit purchase ${p.id}` : 'Add a purchase', size: 'modal-lg', submit: 'Save purchase',
      body: `<h4>1. Who did you buy from?</h4><div class="form-grid mt-2">${select('Supplier name', 'supplierId', option('', 'Choose a supplier') + suppliers.map(s => option(s.id, s.name, p?.supplier_id)).join(''), 'required')}${field('Supplier’s bill number', 'invoiceNo', p?.invoice_no, 'text', 'maxlength="60"')}</div><h4 class="mt-3">2. What did you buy?</h4><div class="purchase-lines" data-lines></div><button class="btn mt-2" type="button" data-add-line>Add another product</button><h4 class="mt-3">3. Check the total</h4><div class="ops-estimate" aria-live="polite" data-estimate></div><details class="simple-more"><summary>Extra details</summary><div class="form-grid">${field('Purchase date', 'purchaseDate', p?.purchase_date || todayISO(), 'date', 'required')}${field('Pay the supplier by (optional)', 'dueDate', p?.due_date, 'date')}${field('Notes (optional)', 'notes', p?.notes, 'text', 'maxlength="1000"')}</div></details><p class="simple-form-help">Saving keeps this as a draft. When all the goods arrive, choose Goods have arrived. Add the supplier’s bill number before receiving goods.</p>`,
      onSubmit: async values => { const input = { ...values, items: lines }; if (p) await put(`/api/purchases/${p.id}`, input); else await post('/api/purchases', input); toast('Purchase draft saved'); await refresh(); } });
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
    const modal = formModal({ title: `${p.supplier_name} · ${p.id}`, submit: 'Close', size: 'modal-lg',
      body: `<p class="simple-form-help">${esc(p.invoice_no || 'No supplier bill number yet')} · ${esc(p.purchase_date)} · ${statusLabel[p.status]}</p><div class="simple-facts"><div><span>Bill total</span><b>${money2(p.total)}</b></div><div><span>Still to pay</span><b>${p.status === 'received' ? money2(Math.max(0, p.outstanding)) : 'After goods arrive'}</b></div></div><h4>What we bought</h4><ul class="simple-history">${p.items.map(item => `<li><div class="simple-history-line"><h3>${esc(item.description)}</h3><b>${money2(item.amount)}</b></div><p>${qty(item.qty)} ${esc(item.unit)} × ${money2(item.rate)} each, before tax</p><p>Tax added: ${money2(item.cgstAmount + item.sgstAmount + item.igstAmount)}</p></li>`).join('')}</ul><details class="simple-more"><summary>Payments, credits and other details</summary><div class="simple-facts"><div><span>Payments made</span><b>${money2(p.paid)}</b></div><div><span>Supplier credits</span><b>${money2(p.creditTotal)}</b></div>${p.outstanding < 0 ? `<div><span>Credit with this supplier</span><b>${money2(-p.outstanding)}</b></div>` : ''}</div><p class="simple-form-help">Pay by: ${esc(p.due_date || 'Not set')}<br>${esc(p.notes)}</p>${p.payments.length ? '<h4>Payments made</h4><ul class="simple-history">' + p.payments.map(payment => `<li><div class="simple-history-line"><span>${esc(payment.payment_date)}</span><b>${money2(payment.amount)}</b></div><p>${esc(payment.reference)}</p></li>`).join('') + '</ul>' : ''}${p.credits.length ? '<h4>Supplier credit notes</h4><ul class="simple-history">' + p.credits.map(credit => `<li><div class="simple-history-line"><span>${esc(credit.credit_date)}</span><b>${money2(credit.amount)}</b></div><p>${esc(credit.reference)} · ${esc(credit.reason)}</p></li>`).join('') + '</ul>' : ''}${writable && p.status === 'received' ? '<button type="button" class="btn mt-2" data-credit>Add supplier credit note</button>' : ''}</details>`,
      onSubmit: async () => {} });
    modal.root.querySelector('.modal-foot [data-close]')?.remove();
    modal.root.querySelector('[data-credit]')?.addEventListener('click', () => { modal.close(); creditDialog(p, refresh); });
  }
}
