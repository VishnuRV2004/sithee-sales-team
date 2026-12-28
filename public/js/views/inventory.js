import { get, post, put, downloadCsv } from '../api.js';
import { esc, icon, toast, money2, qty, field, select, option, tabs, todayISO, canWrite, formModal, bindSearch, exported, simpleHeader, simpleEmpty, activityPeriodSelect, workspaceToolbar, renderWorkspace } from '../operations-ui.js';
import { activityPeriod } from '../operations-overview.js';
import { draftQuantities, inventoryDashboard, inventoryUrl, movementLabels, reorderShortage, stockStatus } from './inventory-dashboard.js';

const stockFilters = [
  ['', 'All products'], ['tracked', 'Stock counted'], ['low', 'Low stock'],
  ['out', 'Out of stock'], ['untracked', 'Not counted yet']
];

function stockMatches(product, filter) {
  switch (filter) {
    case 'tracked': return Boolean(product.tracked);
    case 'low': return product.low_stock;
    case 'out': return product.tracked && product.quantity <= 0;
    case 'untracked': return !product.tracked;
    default: return true;
  }
}

function stockRecord(product, writable, period, purchaseLink = '') {
  const id = esc(product.id);
  const [status, tone] = stockStatus(product);
  return `<article class="ops-record" data-search-card>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(product.name)}</h3><span class="pill ${tone}">${status}</span></div>
      <p>Tax code (HSN): ${esc(product.hsn)}</p>
    </div>
    <dl class="ops-record-totals">
      <div><dt>In stock</dt><dd>${product.tracked ? qty(product.quantity) : '—'} ${esc(product.unit)}</dd></div>
      <div><dt>Selling price before GST</dt><dd>${money2(product.rate)}</dd></div>
    </dl>
    <div class="ops-record-actions">
      <div class="btn-row">${writable ? `<button type="button" class="btn btn-primary" data-adjust="${id}">${product.tracked ? 'Add or remove stock' : 'Set starting stock'}</button>` : ''}${purchaseLink}</div>
      <details class="ops-record-more">
        <summary>More details</summary>
        <dl class="ops-record-totals">
          <div><dt>Average cost each</dt><dd>${product.tracked ? money2(product.average_cost) : 'Not counted'}</dd></div>
          <div><dt>Stock value</dt><dd>${money2(product.stock_value)}</dd></div>
          <div><dt>Warning level</dt><dd>${qty(product.reorder_level)} ${esc(product.unit)}</dd></div>
        </dl>
        <div class="btn-row">
          ${writable ? `<button type="button" class="btn" data-edit="${id}">Edit product</button><button type="button" class="btn" data-level="${id}">Set low-stock warning</button>` : ''}
          <a class="btn" href="${esc(inventoryUrl('movements', { period, productId: product.id }))}">See stock history</a>
        </div>
      </details>
    </div>
  </article>`;
}

function movementRecord(movement) {
  return `<article class="ops-record" data-search-card>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(movement.product_name)}</h3></div>
      <p>${esc(movement.movement_date)} · ${esc(movementLabels[movement.kind] || movement.kind)} · ${esc(movement.reference)}</p>
    </div>
    <dl class="ops-record-totals">
      <div><dt>Change</dt><dd>${movement.quantity > 0 ? '+' : '−'}${qty(Math.abs(movement.quantity))} ${esc(movement.unit)}</dd></div>
      <div><dt>Stock afterwards</dt><dd>${qty(movement.balance)} ${esc(movement.unit)}</dd></div>
    </dl>
    <div class="ops-record-actions">
      <details class="ops-record-more">
        <summary>More details</summary>
        <p>${esc(movement.reason)} · recorded by ${esc(movement.actor)}</p>
        <p>Cost each: ${money2(movement.unit_cost)}</p>
      </details>
    </div>
  </article>`;
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const writable = canWrite(ctx);
  const history = ctx.query.tab === 'movements';
  const view = history ? 'movements' : ctx.query.tab === 'stock' ? 'stock' : 'overview';
  const { period, from, to } = activityPeriod(todayISO(), ctx.query.period ?? (history ? 'all' : 'month'));
  const range = from ? { from, to } : {};
  const productId = view === 'overview' ? '' : ctx.query.productId || '';
  const status = view === 'stock' && stockFilters.some(([value]) => value === ctx.query.status) ? ctx.query.status : '';
  const movementQuery = new URLSearchParams({ ...range, ...(productId && { productId }) });
  const [catalog, data, incoming] = await Promise.all([
    get('/api/inventory'),
    history ? get('/api/inventory/movements?' + movementQuery) :
      view === 'overview' ? get('/api/inventory/activity?' + new URLSearchParams(range)) : null,
    (view === 'overview' || (view === 'stock' && productId)) && ctx.state.user.role !== 'l2' ? get('/api/purchases?status=draft').catch(() => null) : null
  ]);
  if (location.hash !== requestedHash) return;
  const { products } = catalog;
  const focusProduct = view === 'stock' && products.find(product => String(product.id) === productId);
  const countedDrafts = incoming ? draftQuantities(incoming.purchases) : null;
  let purchaseLink = '';
  if (writable && focusProduct?.low_stock && countedDrafts) {
    const drafts = countedDrafts.get(focusProduct.id) || 0;
    const shortage = reorderShortage(focusProduct, drafts);
    if (shortage > 0 || !drafts) {
      const request = new URLSearchParams({ tab: 'bills', buyProduct: focusProduct.id, buyQuantity: Math.min(1000000, shortage > 0 ? shortage : 1) });
      purchaseLink = `<a class="btn" href="#/purchases?${esc(request.toString())}">Prepare reorder</a>`;
    }
  }
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const navigation = tabs([
    { key: 'overview', label: 'Overview', href: inventoryUrl('overview', { period }) },
    { key: 'stock', label: 'Stock levels', href: inventoryUrl('stock', { period }) },
    { key: 'movements', label: 'Stock history', href: inventoryUrl('movements', { period }) }
  ], view);
  const report = new URLSearchParams({ tab: 'inventory', ...range });
  const reportAllowed = ctx.state.user.role !== 'l2';

  renderWorkspace(root, `<div class="simple-page ops-workspace" data-workspace="inventory">
    ${simpleHeader('Inventory', 'Track stock levels and see what came in or went out.', writable && view === 'stock' ? '<button type="button" class="btn btn-primary" data-add>Add product</button>' : '')}
    ${workspaceToolbar(navigation, activityPeriodSelect(period) + (reportAllowed
      ? `<a class="btn btn-sm" href="#/reports?${esc(report.toString())}">Stock report ${icon('arrowRight')}</a>` : ''))}
    ${view === 'overview' ? inventoryDashboard(products, data, period, incoming?.purchases) : `<section class="simple-section ops-records">
      <div class="simple-section-head">
        <h2>${history ? 'Stock movements' : 'Current stock'}</h2>
        <div class="ops-record-filters">
          <label class="field"><span>Find a product${history ? ' or reference' : ''}</span><input class="input" id="stock-search" type="search" placeholder="${history ? 'Type a name or reference' : 'Type a product name'}"></label>
          ${history
            ? select('Show history for', 'productId', option('', 'All products', productId) + products.map(product => option(product.id, product.name, productId)).join(''))
            : select('Show', 'status', stockFilters.map(([key, label]) => option(key, label, status)).join(''))}
        </div>
      </div>
      ${focusProduct ? `<div class="ops-filter-summary"><span>Product: <strong>${esc(focusProduct.name)}</strong></span><a href="${esc(inventoryUrl('stock', { period }))}">Show all products</a></div>` : ''}
      ${history
        ? data.movements.map(movementRecord).join('') || simpleEmpty('No stock changes in this period', 'Choose another period or product.')
        : products.filter(product => (!productId || String(product.id) === productId) && stockMatches(product, status)).map(product => stockRecord(product, writable, period, purchaseLink)).join('')
          || (status ? simpleEmpty('No products match this filter', 'Choose another stock status.') : simpleEmpty('No products yet', writable ? 'Use Add product to start your stock list.' : 'Products will appear here when they are added.'))}
      ${history && data.movements.length === 1000 ? '<p class="simple-help">Showing the latest 1,000 matching changes.</p>' : ''}
    </section>`}
    ${view === 'overview' ? '' : `<details class="simple-tools"><summary>More options</summary>${reportAllowed ? '<button class="btn" data-export>Download spreadsheet (CSV)</button>' : ''}<p class="simple-help">Stock value uses the average cost before GST. Goods returned under a credit note need a separate stock change.</p></details>`}
    </div>`);
  bindSearch(root, '#stock-search', '[data-search-card]');
  root.querySelector('[name=period]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period: event.target.value, productId, status }); });
  root.querySelector('[name=productId]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period, productId: event.target.value }); });
  root.querySelector('[name=status]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period, productId, status: event.target.value }); });
  const exportQuery = history ? new URLSearchParams({ type: 'movements', ...Object.fromEntries(movementQuery) }) : 'type=inventory';
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() => downloadCsv('/api/reports/operations/export?' + exportQuery, 'sithee-stock.csv')));
  root.querySelector('[data-add]')?.addEventListener('click', () => productForm());
  root.querySelectorAll('[data-edit]').forEach(button => button.onclick = () => productForm(products.find(product => product.id === Number(button.dataset.edit))));
  function productForm(product = {}) {
    const units = { PCS: 'Pieces', KGS: 'Kilograms', BOX: 'Boxes', LTR: 'Litres', PAC: 'Packets', MTR: 'Metres' };
    formModal({ title: product.id ? 'Edit product' : 'Add a product', submit: 'Save product',
      body: `<div class="form-grid">${field('Product name', 'name', product.name, 'text', 'required minlength="3" maxlength="100"')}${select('How is it counted?', 'unit', [...new Set([...Object.keys(units), ...(product.unit ? [product.unit] : [])])].map(unit => option(unit, units[unit] || unit, product.unit || 'PCS')).join(''), product.tracked ? 'disabled' : '')}${field('Selling price each (before tax)', 'rate', product.rate || 0, 'number', 'min="0" step="0.01" required')}${select('Tax (GST)', 'gst_rate', (ctx.state.meta?.gstRates || [0, 5, 12, 18, 28]).map(rate => option(rate, rate + '%', product.gst_rate ?? 12)).join(''))}${field('Tax code (HSN)', 'hsn', product.hsn, 'text', 'required pattern="[0-9]{4,8}"')}${field('Description (optional)', 'description', product.description)}</div>`,
      onSubmit: async values => { if (product.id) await put('/api/products/' + product.id, { ...values, unit: product.tracked ? product.unit : values.unit }); else await post('/api/inventory/products', values); toast('Product saved'); await refresh(); } });
  }
  root.querySelectorAll('[data-adjust]').forEach(button => button.onclick = () => {
    const product = products.find(product => product.id === Number(button.dataset.adjust));
    formModal({ title: `Update stock · ${product.name}`, submit: 'Save stock change',
      body: `<p class="simple-form-help">${product.tracked ? 'You currently have ' + qty(product.quantity) + ' ' + esc(product.unit) + '.' : 'Enter the stock you have counted on your shelves.'}</p><div class="form-grid">${select('What happened?', 'mode', `${!product.tracked ? option('opening', 'Starting stock count', 'opening') : ''}${option('add', 'More stock came in')}${option('remove', 'Stock went out')}`)}${field('How many? (' + product.unit + ')', 'quantity', '', 'number', 'min="0.001" step="0.001" required')}${field('Cost each, before tax', 'unitCost', product.average_cost || 0, 'number', 'min="0" step="0.01" required')}${field('Reason for this change', 'reason', '', 'text', 'required minlength="5" maxlength="300"')}</div><p class="simple-form-help">When stock goes out, its current average cost is used automatically.</p>`,
      onSubmit: async values => { await post(`/api/inventory/${product.id}/adjust`, values); toast('Stock updated'); await refresh(); } });
  });
  root.querySelectorAll('[data-level]').forEach(button => button.onclick = () => {
    const product = products.find(product => product.id === Number(button.dataset.level));
    formModal({ title: `Low-stock warning · ${product.name}`, submit: 'Save warning level', body: field('Warn me when stock reaches (' + product.unit + ')', 'reorderLevel', product.reorder_level, 'number', 'min="0" step="0.001" required'),
      onSubmit: async values => { await put(`/api/inventory/${product.id}/settings`, values); toast('Low-stock warning saved'); await refresh(); } });
  });
}
