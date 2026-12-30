import { get, post, put } from '../api.js';
import { esc, icon, toast, money2, todayISO, openModal, stateOptions, validateGstin } from '../ui.js';
import { formModal, canWrite, option, exported, renderWorkspace } from '../operations-ui.js';
import { billingTotals } from '../billing-totals.js';
import { activityPeriod, purchaseFilters, purchaseMatches, purchaseOverview, activityPeriods } from '../operations-overview.js';
import { purchaseDashboard } from './purchase-dashboard.js';

const labels = { draft: 'Pending receipt', received: 'Received', cancelled: 'Cancelled' };
const badge = p => `<span class="badge ${p.status === 'draft' ? 'pending' : p.status}">${labels[p.status]}</span>`;
const dateText = value => value ? new Date(value + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'No due date';
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const input = (label, name, value = '', type = 'text', attrs = '', help = '') => `<div><label for="purchase-${name}">${label}</label><input class="input" id="purchase-${name}" name="${name}" type="${type}" value="${esc(value)}" ${attrs}>${help}</div>`;
const optional = text => `${text} <span class="optional">(optional)</span>`;
const payableUrl = id => `#/accounts?type=supplier&tab=bills&bill=${encodeURIComponent(id)}`;
// SQLite NOCASE compares ASCII letters case-insensitively.
const invoiceKey = value => String(value || '').trim().slice(0, 60).replace(/[A-Z]/g, letter => letter.toLowerCase());
let activeDialog;

export function closeDialogs() {
  if (activeDialog) { activeDialog.replacing = true; activeDialog.close(); activeDialog = null; }
}

export function purchasesUrl(view, period, status = '', product) {
  const query = new URLSearchParams();
  if (view !== 'overview') query.set('tab', view);
  query.set('period', period);
  if (status) query.set('status', status);
  if (product) query.set('product', product);
  return '#/purchases?' + query;
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const [pData, sData, inventory] = await Promise.all([get('/api/purchases'), get('/api/suppliers'), get('/api/inventory')]);
  if (location.hash !== requestedHash) return;
  closeDialogs();
  const purchases = pData.purchases, suppliers = sData.suppliers, products = inventory.products;
  const writable = canWrite(ctx), today = todayISO();
  const view = ctx.query.tab === 'suppliers' ? 'suppliers' : ctx.query.tab === 'bills' || ctx.query.status || ctx.query.buyProduct || ctx.query.product ? 'bills' : 'overview';
  const { period, from, to } = activityPeriod(today, ctx.query.period ?? (view === 'bills' ? 'all' : 'month'));
  const statusChoices = purchaseFilters.map(([key, label]) => [key, ({ draft: 'Pending receipt', received: 'Received', 'waiting-week': 'Pending over 7 days' })[key] || label]);
  statusChoices.splice(7, 0, ['paid', 'Paid']);
  const filter = statusChoices.some(([key]) => key === ctx.query.status) ? ctx.query.status : '';
  const product = products.find(p => String(p.id) === ctx.query.product);
  const firstProduct = products.find(p => String(p.id) === ctx.query.buyProduct);
  const pageUrl = purchasesUrl(view, period, filter, product?.id);
  const detailUrl = id => pageUrl + '&id=' + encodeURIComponent(id);
  const within = p => !from || p.purchase_date >= from && p.purchase_date <= to;
  const rows = purchases.filter(p => within(p) && (filter === 'paid' ? p.status === 'received' && p.outstanding <= 0 : purchaseMatches(p, filter, today)) && (!product || p.items.some(i => Number(i.productId) === product.id)));
  const primaryButton = writable ? `<button type="button" class="btn btn-primary" id="purchase-primary">${view === 'suppliers' ? 'Add supplier' : 'Add purchase'}</button>` : '';
  const toolbar = `<div class="toolbar ops-toolbar"><nav class="ops-tabs" aria-label="Purchase sections">${[['overview', 'Overview'], ['bills', 'Purchases'], ['suppliers', 'Suppliers']].map(([key, label]) => `<a class="btn" href="${purchasesUrl(key, period)}" ${view === key ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav><div class="ops-toolbar-actions"><label for="purchase-period">Period</label><select class="select" id="purchase-period">${activityPeriods.map(([key, label]) => option(key, label, period)).join('')}</select><button class="btn" data-report>Purchase report</button>${primaryButton}</div></div>`;
  const search = supplier => `<div class="search-wrap"><label for="purchase-search">Search ${supplier ? 'suppliers' : 'purchases'}</label>${icon('search')}<input class="input" type="search" id="purchase-search" aria-label="Search ${supplier ? 'suppliers' : 'purchases'}" placeholder="${supplier ? 'Search supplier, phone or GSTIN' : 'Search supplier or bill number'}"></div>`;
  const list = view === 'suppliers'
    ? `<section id="suppliers" class="tab-panel"><div class="simple-section ops-records"><div class="list-head simple-section-head"><div><h2>Supplier directory</h2><p class="list-subtitle">${count(suppliers.length, 'supplier')} · Balances include all dates</p></div>${search(true)}</div><div id="supplierRows">${suppliers.map(supplierRow).join('') || '<div class="empty">No suppliers found.</div>'}</div><div class="empty" data-no-matches hidden>No suppliers match your search.</div></div></section>`
    : `<section id="purchases" class="tab-panel"><div class="flow"><span><strong>01</strong> Record bill</span><span class="divider"></span><span><strong>02</strong> Receive goods</span><span class="divider"></span><span><strong>03</strong> Record payment</span></div><div class="simple-section ops-records"><div class="list-head simple-section-head"><div><h2>Purchase bills</h2><p class="list-subtitle">Track receipts and payments in one place.</p></div><div class="search-tools ops-record-filters">${search(false)}<div class="field"><label for="purchase-status">Status</label><select class="select" id="purchase-status">${statusChoices.map(([key, label]) => option(key, label, filter)).join('')}</select></div></div></div>${product || firstProduct ? `<div class="ops-filter-summary"><span>${product ? 'Product' : 'Reorder'}: <strong>${esc((product || firstProduct).name)}</strong></span><a href="${purchasesUrl('bills', period, filter)}">Clear product selection</a></div>` : ''}<div id="purchaseRows">${rows.map(purchaseRow).join('') || '<div class="empty">No purchases match your filters.</div>'}</div><div class="empty" data-no-matches hidden>No purchases match your search.</div><div class="table-footer"><span id="purchase-results" role="status">${count(rows.length, 'purchase')} shown</span><button class="link" data-clear>Clear filters</button></div></div><details class="simple-tools"><summary>Additional options</summary><div class="ops-disclosure-body"><button class="btn" data-export-received>Export received purchases</button></div></details><p class="status-note">Payment is available after goods are received. A supplier bill number is required to receive goods.</p></section>`;
  renderWorkspace(root, `<div class="simple-page ops-workspace purchase-workspace" data-workspace="purchases">${toolbar}${view === 'overview' ? `<section id="overview" class="tab-panel">${purchaseDashboard(purchaseOverview(purchases, today, period), suppliers, detailUrl)}</section>` : list}<div class="footnote"><span>${ctx.state.gstMode === 'sandbox' ? 'Sandbox mode' : 'Live workspace'} · Purchases, receipts and payments saved to your workspace</span><button class="link" data-refresh>Refresh data</button></div></div>`);
  root.querySelector('#purchase-primary')?.addEventListener('click', () => view === 'suppliers' ? supplierForm() : purchaseForm(null, firstProduct));
  root.querySelector('#purchase-period').onchange = e => { location.hash = purchasesUrl(view, e.target.value, filter, product?.id) + (ctx.query.id ? '&id=' + encodeURIComponent(ctx.query.id) : ''); };
  root.querySelector('#purchase-status')?.addEventListener('change', e => { location.hash = purchasesUrl('bills', period, e.target.value, product?.id); });
  const searchInput = root.querySelector('#purchase-search');
  function applySearch() {
    const q = searchInput.value.trim().toLowerCase();
    let visible = 0;
    root.querySelectorAll('[data-search]').forEach(el => { el.hidden = !el.dataset.search.includes(q); if (!el.hidden) visible++; });
    root.querySelector('[data-no-matches]').hidden = !q || visible > 0;
    const result = root.querySelector('#purchase-results');
    if (result) result.textContent = `${count(visible, 'purchase')} shown`;
  }
  searchInput?.addEventListener('input', applySearch);
  root.querySelector('[data-clear]')?.addEventListener('click', () => { location.hash = purchasesUrl('bills', period); searchInput.value = ''; applySearch(); });
  root.querySelector('[data-report]').onclick = report;
  root.querySelector('[data-refresh]').onclick = async () => {
    try { await refresh(); toast('Purchase data refreshed'); }
    catch (error) { toast(error.message, 'err'); }
  };
  root.querySelector('[data-export-received]')?.addEventListener('click', () => exportRows(purchases.filter(p => within(p) && p.status === 'received')));
  root.querySelectorAll('[data-account]').forEach(el => el.onclick = () => account(Number(el.dataset.account)));
  root.querySelectorAll('[data-edit-supplier]').forEach(el => el.onclick = () => supplierForm(suppliers.find(s => s.id === Number(el.dataset.editSupplier))));
  if (ctx.query.id) {
    const selected = purchases.find(p => p.id === ctx.query.id);
    if (selected) detail(selected);
    else dialog({ title: 'Purchase unavailable', body: '<p>This purchase could not be found.</p>', footer: `<a class="btn" href="${pageUrl}">Back to purchase bills</a>` });
  }

  function purchaseRow(p) {
    return `<article class="ops-record" data-search="${esc([p.supplier_name, p.invoice_no, p.id].join(' ').toLowerCase())}"><div class="ops-record-info"><div class="ops-record-name"><h3>${esc(p.supplier_name)}</h3>${badge(p)}</div><p>${esc(p.invoice_no || 'Bill number required')} · ${dateText(p.purchase_date)} · ${esc(p.id)}</p></div><dl class="ops-record-totals"><div><dt>Bill total</dt><dd>${money2(p.total)}</dd></div><div><dt>Balance due</dt><dd>${p.status === 'received' ? money2(p.outstanding) : p.status === 'cancelled' ? '—' : 'After receipt'}</dd></div></dl><div class="ops-record-actions"><a class="btn" href="${detailUrl(p.id)}">View purchase</a>${p.status === 'received' && p.outstanding > 0 ? `<p class="meta ${p.due_date && p.due_date < today ? 'overdue' : ''}">${p.due_date ? (p.due_date < today ? 'Overdue · ' : 'Due ') + dateText(p.due_date) : 'No due date'}</p>` : ''}</div></article>`;
  }
  function supplierRow(s) {
    const state = ctx.state.meta.states[s.state_code];
    const facts = [
      ['Address', esc(s.address || 'Address not provided')], ['State', esc(state)],
      ['GSTIN', esc(s.gstin || 'Not registered')], ['Purchases', money2(s.purchased)],
      ['Payments', money2(s.paid)], ['Credits', money2(s.credits)]
    ];
    return `<article class="ops-record" data-search="${esc([s.name, s.phone, s.gstin, s.email].join(' ').toLowerCase())}">
      <div class="ops-record-info"><div class="ops-record-name"><h3>${esc(s.name)}</h3></div>
        <p>${esc(s.phone || 'Phone not provided')} · ${esc(s.email || state)}</p></div>
      <dl class="ops-record-totals"><div><dt>${s.outstanding < 0 ? 'Supplier credit' : 'Balance due'}</dt><dd>${money2(Math.abs(s.outstanding))}</dd></div></dl>
      <div class="ops-record-actions"><div class="btn-row"><button class="btn btn-primary" data-account="${s.id}">View account</button>
        ${writable ? `<button class="btn" data-edit-supplier="${s.id}">Edit supplier</button>` : ''}</div></div>
      <details class="ops-record-more"><summary>Supplier details</summary>
        <div class="ops-disclosure-body"><dl class="ops-record-totals">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl></div>
      </details></article>`;
  }
  async function refresh() { await ctx.refreshMeta(); await render(root, ctx); }
  function closeSelected() { if (location.hash === requestedHash && ctx.query.id) location.hash = pageUrl; }
  function dialog({ title, body, footer, narrow = false }) {
    if (activeDialog) { activeDialog.replacing = true; activeDialog.close(); }
    const previous = document.activeElement;
    const handle = openModal({ title, body, footer: footer || '<button class="btn" data-dialog-close>Close</button>', size: `purchase-dialog simple-dialog ${narrow ? '' : 'modal-lg'}`, onClose: () => { if (previous?.isConnected) previous.focus(); if (!handle.replacing) closeSelected(); } });
    activeDialog = handle;
    handle.root.querySelector('[data-dialog-close]')?.addEventListener('click', handle.close);
    handle.root.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const controls = [...handle.root.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,summary,a[href]')].filter(el => el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    queueMicrotask(() => handle.root.querySelector('.modal-close').focus());
    return handle;
  }
  function form(options) {
    if (activeDialog) { activeDialog.replacing = true; activeDialog.close(); }
    const handle = formModal({ ...options, size: `purchase-dialog ${options.wide ? 'modal-lg' : ''} ${options.fullscreen ? 'purchase-entry-fullscreen' : ''}`, onClose: () => {
      options.onClose?.();
      if (handle.replacing) return;
      const selected = purchases.find(p => p.id === ctx.query.id);
      if (selected && location.hash === requestedHash) detail(selected);
    } });
    activeDialog = handle;
    if (options.fullscreen) handle.root.classList.add('purchase-entry-backdrop');
    if (ctx.query.id) handle.root.querySelector('.modal-foot [data-close]').textContent = 'Back';
    return handle;
  }
  function supplierForm(s = {}) {
    const states = ctx.state.meta.states;
    const modal = form({ title: s.id ? 'Edit supplier' : 'Add supplier', submit: 'Save supplier', body: `<div class="form-grid">${input('Supplier name', 'name', s.name, 'text', 'required minlength="3" maxlength="120"')}<div><label for="purchase-state_code">State</label><select class="select" id="purchase-state_code" name="state_code">${stateOptions(states).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => option(code, name, s.state_code || ctx.state.company.stateCode)).join('')}</select></div>${input(optional('Phone'), 'phone', s.phone, 'tel', 'maxlength="25"')}</div><details open class="supplier-tax"><summary>Tax &amp; contact details</summary><div class="form-grid">${input('GSTIN <span class="optional">(if registered)</span>', 'gstin', s.gstin, 'text', 'maxlength="15" spellcheck="false" autocapitalize="characters"')}${input(optional('Email'), 'email', s.email, 'email')}<div class="span-two"><label for="purchase-address">${optional('Address')}</label><textarea class="input textarea" id="purchase-address" name="address" rows="2" maxlength="400">${esc(s.address)}</textarea></div></div><p class="meta">A valid GSTIN selects the state automatically.</p></details>`, onSubmit: async values => { await (s.id ? put(`/api/suppliers/${s.id}`, values) : post('/api/suppliers', values)); toast(s.id ? 'Supplier updated' : 'Supplier added'); await refresh(); } });
    const { gstin, state_code: state } = modal.form.elements;
    let manual = state.value;
    const sync = () => { const valid = validateGstin(gstin.value); const inferred = valid.ok && states[valid.state] ? valid.state : ''; state.value = inferred || manual; state.disabled = Boolean(inferred); };
    state.onchange = () => { manual = state.value; }; gstin.oninput = sync; sync();
  }
  function purchaseForm(p, product) {
    if (!suppliers.length) { toast('Add a supplier first', 'info'); supplierForm(); return; }
    if (!products.length) { toast('Add products in Inventory first', 'info'); location.hash = '#/inventory'; return; }
    const initialQty = Math.round(Number(ctx.query.buyQuantity) * 1000) / 1000;
    const lines = p ? p.items.map(i => ({ productId: i.productId, qty: i.qty, rate: i.rate })) : [{ productId: product?.id || '', qty: initialQty > 0 && initialQty <= 1000000 ? initialQty : 1, rate: product?.average_cost || 0 }];
    const pageSize = () => innerWidth <= 700 ? 1 : innerWidth <= 1100 ? Math.max(1, Math.min(2, Math.floor((innerHeight - 400) / 120))) : Math.max(1, Math.min(4, Math.floor((innerHeight - 400) / 78)));
    let linePage = 0;
    let renderedSize = pageSize();
    const resizeController = new AbortController();
    const modal = form({ title: p ? 'Edit purchase' : 'Add purchase', wide: true, fullscreen: true, onClose: () => resizeController.abort(), submit: 'Save purchase', body: `<div class="form-section purchase-entry-supplier"><h3 class="section-label"><span>1</span>Supplier &amp; bill details</h3><div class="form-grid"><div><label for="purchase-supplierId">Supplier</label><select class="select" id="purchase-supplierId" name="supplierId" required>${option('', 'Select supplier')}${suppliers.map(s => option(s.id, s.name, p?.supplier_id)).join('')}</select></div>${input('Supplier bill number <span class="optional">(optional for draft)</span>', 'invoiceNo', p?.invoice_no, 'text', 'maxlength="60" placeholder="Enter bill number" aria-describedby="purchase-invoice-warning"', '<p class="purchase-invoice-warning" id="purchase-invoice-warning" aria-live="polite" hidden>This supplier bill number is already in use.</p>')}${input('Bill date', 'purchaseDate', p?.purchase_date || today, 'date', `required max="${today}"`)}${input(optional('Payment due date'), 'dueDate', p?.due_date, 'date')}</div></div><div class="form-section purchase-entry-items"><h3 class="section-label"><span>2</span>Purchase items</h3><div class="purchase-lines" data-lines></div><div class="purchase-entry-controls"><button class="btn add-item" type="button" data-add-line>Add item</button><div class="item-pagination" data-item-pages></div></div></div><div class="totals"><details><summary>Additional details</summary><label for="purchase-notes">${optional('Notes')}</label><textarea class="input textarea" id="purchase-notes" name="notes" rows="3" maxlength="1000" placeholder="Delivery instructions or purchase notes">${esc(p?.notes)}</textarea></details><div class="total-box" data-estimate aria-live="polite"></div></div><p class="hint">Save as draft. Receive goods to update stock and enable supplier payments.</p>`, onSubmit: async values => {
      if (values.dueDate && values.dueDate < values.purchaseDate) throw new Error('Payment due date cannot be before the bill date.');
      if (lines.some(line => !line.productId || !Number.isFinite(line.qty) || line.qty < 0.001 || line.qty > 1000000 || !Number.isFinite(line.rate) || line.rate < 0 || line.rate > 10000000)) throw new Error('Choose a product and enter a valid quantity and unit price for every item.');
      if (new Set(lines.map(i => Number(i.productId))).size !== lines.length) throw new Error('Each product can appear only once in a purchase.');
      const result = await (p ? put(`/api/purchases/${p.id}`, { ...values, items: lines }) : post('/api/purchases', { ...values, items: lines }));
      toast('Purchase draft saved'); await ctx.refreshMeta();
      if (p && ctx.query.id === p.id) await refresh(); else location.hash = detailUrl(result.purchase.id);
    } });
    const lineRoot = modal.root.querySelector('[data-lines]');
    function estimate() {
      const supplier = suppliers.find(s => s.id === Number(modal.form.elements.supplierId.value));
      const total = billingTotals(lines.map(i => ({ ...i, gstRate: products.find(p => p.id === Number(i.productId))?.gst_rate || 0 })), { supplierState: supplier?.state_code || ctx.state.company.stateCode, buyerState: ctx.state.company.stateCode });
      modal.root.querySelector('[data-estimate]').innerHTML = `<div class="total-line"><span>Subtotal</span><span>${money2(total.subtotal)}</span></div><div class="total-line"><span>Tax</span><span>${money2(total.tax)}</span></div>${total.roundOff ? `<div class="total-line"><span>Round off</span><span>${money2(total.roundOff)}</span></div>` : ''}<div class="total-line grand"><span>Total</span><span>${money2(total.total)}</span></div>`;
      total.lines.forEach((line, n) => { const element = lineRoot.querySelector(`[data-line-total="${n}"]`); if (element) element.textContent = money2(line.total); });
    }
    function paint() {
      const size = pageSize();
      renderedSize = size;
      linePage = Math.min(linePage, Math.floor((lines.length - 1) / size));
      const start = linePage * size;
      lineRoot.innerHTML = lines.slice(start, start + size).map((line, offset) => {
        const n = start + offset;
        return `<div class="purchase-line"><label class="field"><span>Product ${n + 1}</span><select class="select" data-product="${n}" required aria-label="Product ${n + 1}">${option('', 'Select product')}${products.map(p => option(p.id, p.name, line.productId)).join('')}</select></label><label class="field"><span>Quantity</span><input class="input" type="number" data-qty="${n}" value="${esc(line.qty)}" min="0.001" max="1000000" step="0.001" required aria-label="Quantity ${n + 1}"></label><label class="field"><span>Unit price (before tax)</span><input class="input" type="number" data-rate="${n}" value="${esc(line.rate)}" min="0" max="10000000" step="0.01" required aria-label="Unit price ${n + 1}"></label><button class="btn" type="button" data-remove="${n}" aria-label="Remove item ${n + 1}" ${lines.length === 1 ? 'disabled' : ''}>Remove</button><div class="line-note"><span>Tax: ${products.find(p => p.id === Number(line.productId))?.gst_rate || 0}%</span><strong data-line-total="${n}"></strong></div></div>`;
      }).join('');
      const pager = modal.root.querySelector('[data-item-pages]');
      pager.innerHTML = `<span role="status">Items ${start + 1}–${Math.min(start + size, lines.length)} of ${lines.length}</span><button class="btn" type="button" data-previous-items ${linePage === 0 ? 'disabled' : ''}>Previous</button><button class="btn" type="button" data-next-items ${start + size >= lines.length ? 'disabled' : ''}>Next</button>`;
      pager.querySelector('[data-previous-items]').onclick = () => { linePage--; paint(); };
      pager.querySelector('[data-next-items]').onclick = () => { linePage++; paint(); };
      lineRoot.querySelectorAll('[data-product]').forEach(el => el.onchange = () => { const line = lines[Number(el.dataset.product)]; line.productId = Number(el.value); line.rate = products.find(p => p.id === line.productId)?.average_cost || 0; paint(); });
      for (const key of ['qty', 'rate']) lineRoot.querySelectorAll(`[data-${key}]`).forEach(el => el.oninput = () => { lines[Number(el.dataset[key])][key] = Number(el.value); estimate(); });
      lineRoot.querySelectorAll('[data-remove]').forEach(el => el.onclick = () => { if (lines.length > 1) { lines.splice(Number(el.dataset.remove), 1); paint(); } });
      estimate();
    }
    modal.root.querySelector('[data-add-line]').onclick = () => { if (lines.length === 50) return toast('Maximum 50 lines', 'info'); lines.push({ productId: '', qty: 1, rate: 0 }); linePage = Math.floor((lines.length - 1) / pageSize()); paint(); };
    const { supplierId, invoiceNo } = modal.form.elements;
    const warning = modal.root.querySelector('#purchase-invoice-warning');
    function checkInvoiceNumber() {
      const number = invoiceKey(invoiceNo.value);
      const duplicate = Boolean(number && purchases.some(other => other.id !== p?.id &&
        other.supplier_id === Number(supplierId.value) && other.status !== 'cancelled' && invoiceKey(other.invoice_no) === number));
      warning.hidden = !duplicate;
      if (duplicate) invoiceNo.setAttribute('aria-invalid', 'true');
      else invoiceNo.removeAttribute('aria-invalid');
    }
    supplierId.onchange = () => { estimate(); checkInvoiceNumber(); };
    invoiceNo.oninput = checkInvoiceNumber;
    checkInvoiceNumber();
    paint();
    window.addEventListener('resize', () => {
      const size = pageSize();
      if (size !== renderedSize) { linePage = Math.floor(linePage * renderedSize / size); paint(); }
    }, { signal: resizeController.signal });
  }
  function detail(p) {
    const draft = p.status === 'draft', received = p.status === 'received';
    const handle = dialog({ title: p.id, body: `<div class="detail-meta"><div><h3>${esc(p.supplier_name)}</h3><p class="meta">Bill ${esc(p.invoice_no || 'number not added')} · ${dateText(p.purchase_date)}</p></div><div>${badge(p)}<p class="meta">${p.due_date ? 'Due ' + dateText(p.due_date) : 'No payment due date'}</p></div></div><div class="detail-summary"><div><label>Bill total</label><strong>${money2(p.total)}</strong></div><div><label>Paid</label><strong>${money2(p.paid)}</strong></div><div><label>Balance due</label><strong>${received ? money2(p.outstanding) : draft ? 'After receipt' : '—'}</strong></div></div><div class="table-wrap"><table class="table"><thead><tr><th>Product</th><th>Qty</th><th class="num">Unit price</th><th class="num">Tax</th><th class="num">Amount</th></tr></thead><tbody>${p.items.map(i => `<tr><td>${esc(i.description)}</td><td>${i.qty}</td><td class="num">${money2(i.rate)}</td><td class="num">${i.gstRate}%</td><td class="num">${money2(i.amount)}</td></tr>`).join('')}</tbody></table></div>${p.notes ? `<div class="hint">${esc(p.notes)}</div>` : ''}${p.creditTotal ? `<p class="status-note">Supplier credits: ${money2(p.creditTotal)}</p>` : ''}<div class="detail-actions">${writable && draft ? '<button class="btn btn-primary" data-receive>Receive goods</button><button class="btn" data-edit>Edit bill details</button><button class="btn btn-outline-danger" data-cancel-purchase>Cancel purchase</button>' : ''}${writable && received ? `${p.outstanding > 0 ? '<button class="btn btn-primary" data-payment>Record payment</button>' : ''}<button class="btn" data-credit>Add supplier credit note</button>` : ''}<button class="btn" data-view-account>View supplier account</button></div>${p.payments.length ? `<h3 class="history-heading">Payment history</h3>${p.payments.map(v => `<div class="payment-row"><div>${dateText(v.payment_date)}<div class="meta">${esc(v.reference)}</div></div><strong>${money2(v.amount)}</strong></div>`).join('')}` : ''}${p.credits.length ? `<h3 class="history-heading">Supplier credit history</h3>${p.credits.map(v => `<div class="payment-row"><div>${dateText(v.credit_date)}<div class="meta">${esc(v.reference)} · ${esc(v.reason)}</div></div><strong>${money2(v.amount)}</strong></div>`).join('')}` : ''}` });
    handle.root.querySelector('[data-receive]')?.addEventListener('click', () => receive(p));
    handle.root.querySelector('[data-edit]')?.addEventListener('click', () => purchaseForm(p));
    handle.root.querySelector('[data-cancel-purchase]')?.addEventListener('click', () => form({ title: 'Cancel purchase', submit: 'Cancel purchase', body: `<p>Cancel <strong>${esc(p.id)}</strong>? This purchase will remain in your records with a cancelled status.</p>`, onSubmit: async () => { await post(`/api/purchases/${p.id}/cancel`); toast('Purchase cancelled'); await refresh(); } }));
    handle.root.querySelector('[data-payment]')?.addEventListener('click', () => payment(p));
    handle.root.querySelector('[data-credit]')?.addEventListener('click', () => credit(p));
    handle.root.querySelector('[data-view-account]').onclick = () => account(p.supplier_id);
  }
  function receive(p) {
    form({ title: 'Receive goods', submit: 'Confirm receipt', body: `<p class="simple-form-help">Confirm that all items in <strong>${esc(p.id)}</strong> have been received from <strong>${esc(p.supplier_name)}</strong>.</p>${input('Supplier bill number', 'invoiceNo', p.invoice_no, 'text', 'required maxlength="60"')}<div class="hint">Confirming receipt adds ${count(p.items.length, 'item')} to stock and shows the unpaid bill in Accounts → Payables.</div>`, onSubmit: async values => {
      const invoiceNo = values.invoiceNo.trim(); if (!invoiceNo) throw new Error('Enter the supplier bill number.');
      if (invoiceNo !== p.invoice_no) await put(`/api/purchases/${p.id}`, { supplierId: p.supplier_id, purchaseDate: p.purchase_date, dueDate: p.due_date, notes: p.notes, invoiceNo, items: p.items.map(i => ({ productId: i.productId, qty: i.qty, rate: i.rate })) });
      await post(`/api/purchases/${p.id}/receive`); toast('Goods received. Stock and supplier balance updated.'); await refresh();
    } });
  }
  function payment(p) {
    const generatedReference = 'PAY-' + crypto.randomUUID();
    const modal = form({ title: 'Purchase payment', submit: 'Save payment', body: `
      <div class="account-info"><strong>${esc(p.supplier_name)}</strong><p>${esc(p.id)} · Balance due <strong>${money2(p.outstanding)}</strong></p></div>
      <fieldset class="purchase-payment-methods">
        <legend>Payment option</legend>
        <div class="payment-method-options">
          ${['Bank transfer', 'UPI', 'Cash', 'Cheque'].map((method, index) => `<label class="payment-method-option"><input type="radio" name="paymentMethod" value="${method}" ${index === 0 ? 'checked' : ''}><span>${method}</span></label>`).join('')}
          <label class="payment-method-option payment-method-credit"><input type="radio" name="paymentMethod" value="credit"><span>Credit (pay later)</span></label>
        </div>
      </fieldset>
      <fieldset class="purchase-payment-fields form-grid" data-payment-fields aria-label="Payment details">
        ${input('Amount', 'amount', p.outstanding, 'number', `required min="0.01" max="${p.outstanding}" step="0.01"`)}
        ${input('Payment date', 'paymentDate', today, 'date', `required min="${p.purchase_date}" max="${today}"`)}
        <div class="span-two">${input(optional('Reference'), 'reference', '', 'text', 'minlength="3" maxlength="80" placeholder="Optional payment reference"')}</div>
      </fieldset>
      <fieldset class="purchase-payment-fields" data-credit-fields aria-label="Credit terms" hidden disabled>
        ${input(p.due_date ? 'Payment due date' : optional('Payment due date'), 'dueDate', p.due_date, 'date', `min="${p.purchase_date}" ${p.due_date ? 'required' : ''}`)}
        <p class="meta">The unpaid balance stays in Accounts → Payables until you record a payment.</p>
      </fieldset>`,
      onSubmit: async values => {
        if (values.paymentMethod === 'credit') {
          if (values.dueDate && values.dueDate !== p.due_date) {
            await put(`/api/accounts/bills/supplier/${p.id}/due-date`, { dueDate: values.dueDate, reason: 'Supplier purchase on credit' });
          }
          location.hash = payableUrl(p.id);
          return;
        }
        await post(`/api/purchases/${p.id}/payments`, { ...values, reference: `${values.paymentMethod} · ${values.reference.trim() || generatedReference}` });
        toast('Payment recorded. Supplier balance updated.');
        await refresh();
      }
    });
    const paymentFields = modal.form.querySelector('[data-payment-fields]');
    const creditFields = modal.form.querySelector('[data-credit-fields]');
    const dueDate = modal.form.elements.dueDate;
    const submit = modal.root.querySelector('[type="submit"]');
    const creditButtonText = () => dueDate.value && dueDate.value !== p.due_date ? 'Save and view Payables' : 'View in Payables';
    dueDate.addEventListener('input', () => { submit.textContent = creditButtonText(); });
    modal.form.addEventListener('change', event => {
      if (event.target.name !== 'paymentMethod') return;
      const payLater = event.target.value === 'credit';
      paymentFields.hidden = paymentFields.disabled = payLater;
      creditFields.hidden = creditFields.disabled = !payLater;
      submit.textContent = payLater ? creditButtonText() : 'Save payment';
      modal.form.querySelector('[data-error]').hidden = true;
    });
  }
  function credit(p) {
    form({ title: 'Supplier credit', submit: 'Record supplier credit', body: `<p class="simple-form-help">Record a financial credit from ${esc(p.supplier_name)}. Record returned goods separately as a stock adjustment.</p><div class="form-grid">${input('Credit amount', 'amount', '', 'number', `required min="0.01" max="${p.total - p.creditTotal}" step="0.01"`)}${input('Credit date', 'creditDate', today, 'date', `required min="${p.purchase_date}" max="${today}"`)}${input('Supplier credit reference', 'reference', '', 'text', 'required minlength="3" maxlength="100"')}${input('Reason', 'reason', '', 'text', 'required minlength="5" maxlength="300"')}</div>`, onSubmit: async values => { await post(`/api/purchases/${p.id}/credits`, values); toast('Supplier credit recorded'); await refresh(); } });
  }
  function account(id) {
    const s = suppliers.find(s => s.id === id); if (!s) return toast('Supplier unavailable', 'err');
    const bills = purchases.filter(p => p.supplier_id === id && p.status === 'received');
    const handle = dialog({ title: 'Supplier account', body: `<div class="account-info"><h3>${esc(s.name)}</h3><p>${esc(ctx.state.meta.states[s.state_code])} · ${esc(s.email || 'Email not provided')}</p><p>GSTIN: ${esc(s.gstin || 'Not provided')}</p></div><div class="report-totals"><span>${count(bills.length, 'received bill')} · All dates</span><strong>Balance due ${money2(s.outstanding)}</strong></div><div class="table-wrap"><table class="table"><thead><tr><th>Bill / Date</th><th class="num">Bill total</th><th class="num">Paid</th><th class="num">Balance due</th><th></th></tr></thead><tbody>${bills.map(p => `<tr><td><strong>${esc(p.invoice_no || p.id)}</strong><div class="meta">${dateText(p.purchase_date)}</div></td><td class="num">${money2(p.total)}</td><td class="num">${money2(p.paid)}</td><td class="num">${money2(p.outstanding)}</td><td><a class="btn table-button" data-view-purchase="${esc(p.id)}" href="${detailUrl(p.id)}">View</a></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No received purchase bills.</td></tr>'}</tbody></table></div>`, footer: `<button class="btn" data-dialog-close>Close</button><a class="btn btn-primary" href="#/accounts?type=supplier&amp;id=${id}">Open full account</a>` });
    handle.root.querySelectorAll('[data-view-purchase]').forEach(link => link.onclick = event => {
      if (location.hash === link.getAttribute('href')) { event.preventDefault(); detail(purchases.find(p => p.id === link.dataset.viewPurchase)); }
    });
  }
  function report() {
    const list = purchases.filter(within), received = list.filter(p => p.status === 'received');
    const sum = key => received.reduce((a, p) => a + p[key], 0), params = new URLSearchParams({ tab: 'purchases', ...(from && { from, to }) });
    const handle = dialog({ title: 'Purchase report', body: `<p class="meta">${activityPeriods.find(([key]) => key === period)[1]} · ${count(list.length, 'purchase record')}</p><div class="report-totals"><span>Received bills <strong>${money2(sum('total'))}</strong></span><span>Balance due <strong>${money2(sum('outstanding'))}</strong></span></div><div class="table-wrap"><table class="table"><thead><tr><th>Purchase / Supplier</th><th>Status</th><th class="num">Total</th><th class="num">Balance</th></tr></thead><tbody>${list.map(p => `<tr><td><strong>${esc(p.id)}</strong><div class="meta">${esc(p.supplier_name)} · ${dateText(p.purchase_date)}</div></td><td>${badge(p)}</td><td class="num">${money2(p.total)}</td><td class="num">${p.status === 'received' ? money2(p.outstanding) : '—'}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No purchase records in this period.</td></tr>'}</tbody></table></div><p class="meta report-note">Pending and cancelled purchases are excluded from received-bill and balance totals.</p>`, footer: `<button class="btn" data-dialog-close>Close</button><a class="btn" href="#/reports?${esc(params.toString())}">Open reports</a><button class="btn" data-print-report>Print</button><button class="btn btn-primary" data-export-report>Export CSV</button>` });
    handle.root.querySelector('[data-print-report]').onclick = () => window.print();
    handle.root.querySelector('[data-export-report]').onclick = () => exportRows(list);
  }
  function exportRows(list) {
    exported(async () => {
      const cell = value => '"' + String(value ?? '').replace(/^[=+@\-]/, "'$&").replaceAll('"', '""') + '"';
      const data = [['Purchase', 'Supplier', 'Bill number', 'Date', 'Due date', 'Status', 'Bill total', 'Paid', 'Supplier credits', 'Balance due'], ...list.map(p => [p.id, p.supplier_name, p.invoice_no, p.purchase_date, p.due_date, labels[p.status], p.total, p.paid, p.creditTotal, p.status === 'received' ? p.outstanding : ''])];
      const url = URL.createObjectURL(new Blob(['\uFEFF' + data.map(row => row.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'Sithee_Purchase_Report.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
}
