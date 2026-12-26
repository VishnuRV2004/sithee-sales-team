import { get, post, put, downloadCsv } from '../api.js';
import { esc, toast, money2, qty, field, select, option, table, tabs, kpi, canWrite, formModal, bindSearch, exported, paymentDialog, creditDialog, todayISO } from '../operations-ui.js';

export async function render(root, ctx) {
  const [pData, sData, inventory] = await Promise.all([get('/api/purchases'), get('/api/suppliers'), get('/api/inventory')]);
  const purchases = pData.purchases, suppliers = sData.suppliers, products = inventory.products;
  const supplierTab = ctx.query.tab === 'suppliers', writable = canWrite(ctx);
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const received = purchases.filter(p => p.status === 'received');
  const shown = purchases.filter(p => !ctx.query.status || p.status === ctx.query.status);
  root.innerHTML = `<div class="page-head"><div><div class="page-title">Purchases</div><div class="page-sub">Supplier invoices, goods receipts and purchase credit</div></div><div class="btn-row"><button class="btn" data-export>Export CSV</button>${writable ? '<button class="btn" data-supplier>Add supplier</button><button class="btn btn-primary" data-new>New purchase</button>' : ''}</div></div>
    <div class="kpi-grid ops-kpis">${kpi('Received purchases', money2(received.reduce((s, p) => s + p.total, 0)), `${received.length} supplier invoices`)}${kpi('Supplier balance', money2(received.reduce((s, p) => s + p.outstanding, 0)), 'After payments and supplier credits')}${kpi('Draft purchases', purchases.filter(p => p.status === 'draft').length, 'Stock changes only when received')}</div>
    ${tabs([{ key: 'purchases', label: 'Purchase register', href: '#/purchases' }, { key: 'suppliers', label: 'Suppliers', href: '#/purchases?tab=suppliers' }], supplierTab ? 'suppliers' : 'purchases')}
    <div class="card"><div class="card-head"><div><div class="card-title">${supplierTab ? 'Supplier directory' : 'Purchase register'}</div><div class="card-sub">${supplierTab ? suppliers.length + ' suppliers' : 'Draft → receive goods → settle supplier credit'}</div></div><label><span class="sr-only">Search purchases</span><input class="input" id="purchase-search" placeholder="Search supplier or invoice"></label></div>
    ${!supplierTab ? `<div class="ops-filters">${select('Status', 'status', ['', 'draft', 'received', 'cancelled'].map(s => option(s, s || 'All statuses', ctx.query.status || '')).join(''))}</div>` : ''}
    ${supplierTab ? table(['Supplier', 'GSTIN / state', 'Contact', 'Purchased', 'Credits', 'Paid', 'Balance', 'Actions'], suppliers.map(s => `<tr><td><b>${esc(s.name)}</b><div class="tiny muted">${esc(s.address)}</div></td><td>${esc(s.gstin || 'Unregistered')}<div class="tiny muted">${esc(ctx.state.meta?.states?.[s.state_code] || s.state_code)}</div></td><td>${esc(s.phone)}<div class="tiny muted">${esc(s.email)}</div></td><td class="num">${money2(s.purchased)}</td><td class="num">${money2(s.credits)}</td><td class="num">${money2(s.paid)}</td><td class="num strong">${money2(s.outstanding)}</td><td>${writable ? `<button class="btn btn-sm" data-edit-supplier="${s.id}">Edit</button>` : ''}<a class="btn btn-sm" href="#/accounts?type=supplier&id=${s.id}">Statement</a></td></tr>`), 'Add a supplier to start purchasing') : table(['Purchase / invoice', 'Supplier', 'Purchase date', 'Total', 'Status', 'Outstanding', 'Actions'], shown.map(p => `<tr><td><button class="btn btn-sm" data-open="${p.id}">${esc(p.id)}</button><div class="tiny mono">${esc(p.invoice_no || 'No supplier invoice yet')}</div></td><td>${esc(p.supplier_name)}</td><td>${esc(p.purchase_date)}</td><td class="num">${money2(p.total)}</td><td><span class="pill ${p.status === 'received' ? 'ok' : p.status === 'draft' ? 'warn' : ''}">${esc(p.status)}</span></td><td class="num">${p.status === 'received' ? money2(p.outstanding) : '—'}</td><td><div class="btn-row">${writable && p.status === 'draft' ? `<button class="btn btn-sm" data-edit="${p.id}">Edit</button><button class="btn btn-sm" data-receive="${p.id}">Receive</button><button class="btn btn-sm" data-cancel="${p.id}">Cancel</button>` : ''}${writable && p.status === 'received' && p.outstanding > 0 ? `<button class="btn btn-sm" data-pay="${p.id}">Pay</button>` : ''}</div></td></tr>`), 'No purchases in this view')}
    </div><p class="help-note mt-2">Received purchases are locked. Financial supplier credits do not move stock. Use Inventory adjustments for returns or damaged goods.</p>`;
  bindSearch(root, '#purchase-search', 'tbody tr');
  root.querySelector('[name=status]')?.addEventListener('change', e => { location.hash = '#/purchases' + (e.target.value ? '?status=' + e.target.value : ''); });
  root.querySelector('[data-export]').onclick = () => exported(() => downloadCsv('/api/reports/operations/export?type=purchases', 'sithee-received-purchases.csv'));
  root.querySelector('[data-supplier]')?.addEventListener('click', () => supplierForm());
  root.querySelector('[data-new]')?.addEventListener('click', () => purchaseForm());
  root.querySelectorAll('[data-edit-supplier]').forEach(b => b.onclick = () => supplierForm(suppliers.find(s => s.id === Number(b.dataset.editSupplier))));
  root.querySelectorAll('[data-open]').forEach(b => b.onclick = () => purchaseDetail(purchases.find(p => p.id === b.dataset.open)));
  root.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => purchaseForm(purchases.find(p => p.id === b.dataset.edit)));
  root.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => paymentDialog('supplier', purchases.find(p => p.id === b.dataset.pay), refresh));
  for (const action of ['receive', 'cancel']) root.querySelectorAll(`[data-${action}]`).forEach(button => button.onclick = () => {
    const p = purchases.find(p => p.id === button.dataset[action]);
    formModal({ title: `${action === 'receive' ? 'Receive goods' : 'Cancel draft'} · ${p.id}`, submit: action === 'receive' ? 'Confirm receipt' : 'Cancel purchase',
      body: `<p>${action === 'receive' ? 'Confirm all goods have arrived. This adds the purchase quantities to stock and creates a supplier payable.' : 'This cancels the draft. No stock or account balance will change.'}</p><p class="help-note mt-2">${esc(p.supplier_name)} · ${money2(p.total)}</p>`,
      onSubmit: async () => { await post(`/api/purchases/${p.id}/${action}`); toast(action === 'receive' ? 'Goods received and stock updated' : 'Draft cancelled'); await refresh(); } });
  });

  function supplierForm(s = {}) {
    formModal({ title: s.id ? 'Edit supplier' : 'Add supplier', body: `<div class="form-grid">${field('Supplier name', 'name', s.name, 'text', 'required minlength="3" maxlength="120"')}${field('GSTIN (optional)', 'gstin', s.gstin, 'text', 'maxlength="15"')}${select('State', 'state_code', Object.entries(ctx.state.meta?.states || {}).map(([code, name]) => option(code, name, s.state_code || ctx.state.company.stateCode)).join(''))}${field('Phone', 'phone', s.phone, 'tel', 'maxlength="25"')}${field('Email', 'email', s.email, 'email')}${field('Address', 'address', s.address, 'text', 'maxlength="400"')}</div>`,
      onSubmit: async values => { if (s.id) await put(`/api/suppliers/${s.id}`, values); else await post('/api/suppliers', values); toast('Supplier saved'); await refresh(); } });
  }
  function purchaseForm(p) {
    if (!suppliers.length) { toast('Add a supplier first', 'info'); supplierForm(); return; }
    if (!products.length) { toast('Add products in Inventory first', 'info'); return; }
    const lines = p ? p.items.map(i => ({ productId: i.productId, qty: i.qty, rate: i.rate })) : [{ productId: '', qty: 1, rate: 0 }];
    const modal = formModal({ title: p ? `Edit ${p.id}` : 'New purchase', size: 'modal-lg', submit: 'Save draft',
      body: `<div class="form-grid">${select('Supplier', 'supplierId', option('', 'Choose supplier') + suppliers.map(s => option(s.id, s.name, p?.supplier_id)).join(''), 'required')}${field('Supplier invoice number', 'invoiceNo', p?.invoice_no, 'text', 'maxlength="60"')}${field('Purchase date', 'purchaseDate', p?.purchase_date || todayISO(), 'date', 'required')}${field('Due date (optional)', 'dueDate', p?.due_date, 'date')}</div><div class="purchase-lines" data-lines></div><button class="btn btn-sm mt-2" type="button" data-add-line>Add line</button><div class="ops-estimate" aria-live="polite" data-estimate></div>${field('Notes', 'notes', p?.notes, 'text', 'maxlength="1000"')}<p class="help-note mt-2">Unit costs exclude GST. Product GST rates are used; final tax totals are calculated when saved. Saving a draft does not change stock.</p>`,
      onSubmit: async values => { const input = { ...values, items: lines }; if (p) await put(`/api/purchases/${p.id}`, input); else await post('/api/purchases', input); toast('Purchase draft saved'); await refresh(); } });
    const lineRoot = modal.root.querySelector('[data-lines]');
    function estimate() {
      const total = lines.reduce((sum, line) => { const product = products.find(p => p.id === Number(line.productId)); return sum + Number(line.qty) * Number(line.rate) * (1 + (product?.gst_rate || 0) / 100); }, 0);
      modal.root.querySelector('[data-estimate]').textContent = 'Estimated invoice total: ' + money2(Math.round(total));
    }
    function paint() {
      lineRoot.innerHTML = lines.map((line, i) => `<div class="purchase-line"><label class="field"><span>Product</span><select class="select" data-product="${i}" required>${option('', 'Choose product')}${products.map(p => option(p.id, p.name + ' · ' + p.unit + ' · GST ' + p.gst_rate + '%', line.productId)).join('')}</select></label><label class="field"><span>Quantity</span><input class="input" type="number" data-qty="${i}" value="${esc(line.qty)}" min="0.001" step="0.001" required></label><label class="field"><span>Cost / unit</span><input class="input" type="number" data-rate="${i}" value="${esc(line.rate)}" min="0" step="0.01" required></label><button class="btn" type="button" data-remove="${i}" aria-label="Remove purchase line ${i + 1}">Remove</button></div>`).join('');
      lineRoot.querySelectorAll('[data-product]').forEach(el => el.onchange = () => { const line = lines[Number(el.dataset.product)]; line.productId = Number(el.value); const product = products.find(p => p.id === line.productId); line.rate = product?.average_cost || 0; paint(); });
      for (const name of ['qty', 'rate']) lineRoot.querySelectorAll(`[data-${name}]`).forEach(el => el.oninput = () => { lines[Number(el.dataset[name])][name] = Number(el.value); estimate(); });
      lineRoot.querySelectorAll('[data-remove]').forEach(el => el.onclick = () => { if (lines.length === 1) return toast('Keep at least one purchase line', 'info'); lines.splice(Number(el.dataset.remove), 1); paint(); });
      estimate();
    }
    modal.root.querySelector('[data-add-line]').onclick = () => { if (lines.length >= 50) return toast('Maximum 50 lines', 'info'); lines.push({ productId: '', qty: 1, rate: 0 }); paint(); };
    paint();
  }
  function purchaseDetail(p) {
    const modal = formModal({ title: `${p.id} · ${p.supplier_name}`, submit: 'Close', size: 'modal-lg',
      body: `<p>${esc(p.invoice_no || 'Draft purchase')} · ${esc(p.purchase_date)} · <b>${esc(p.status)}</b></p>${table(['Product', 'Qty', 'Unit cost', 'Taxable', 'GST', 'Total'], p.items.map(i => `<tr><td>${esc(i.description)}</td><td>${qty(i.qty)} ${esc(i.unit)}</td><td>${money2(i.rate)}</td><td>${money2(i.taxable)}</td><td>${money2(i.cgstAmount + i.sgstAmount + i.igstAmount)}</td><td>${money2(i.amount)}</td></tr>`))}<div class="ops-totals"><span>Invoice total <b>${money2(p.total)}</b></span><span>Credits <b>${money2(p.creditTotal)}</b></span><span>Paid <b>${money2(p.paid)}</b></span><span>Outstanding <b>${money2(p.outstanding)}</b></span></div><p class="help-note">Due: ${esc(p.due_date || 'Not set')} · ${esc(p.notes)}</p>${p.payments.length ? '<h4>Payments</h4>' + table(['Date', 'Reference', 'Amount'], p.payments.map(x => `<tr><td>${esc(x.payment_date)}</td><td>${esc(x.reference)}</td><td>${money2(x.amount)}</td></tr>`)) : ''}${p.credits.length ? '<h4>Supplier credits</h4>' + table(['Date', 'Reference', 'Reason', 'Amount'], p.credits.map(x => `<tr><td>${esc(x.credit_date)}</td><td>${esc(x.reference)}</td><td>${esc(x.reason)}</td><td>${money2(x.amount)}</td></tr>`)) : ''}${writable && p.status === 'received' ? '<button type="button" class="btn mt-2" data-credit>Add supplier credit</button>' : ''}`,
      onSubmit: async () => {} });
    modal.root.querySelector('[data-credit]')?.addEventListener('click', () => { modal.close(); creditDialog(p, refresh); });
  }
}
