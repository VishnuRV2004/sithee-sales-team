import { get, post, put, downloadCsv } from '../api.js';
import { filterDisclosure, openModal, fmtDate } from '../ui.js';
import { esc, icon, toast, money2, qty, field, select, option, tabs, todayISO, canWrite, formModal, bindListSearch, bindSearch, exported, simpleEmpty, activityPeriodSelect, workspaceToolbar, renderWorkspace } from '../operations-ui.js';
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

function productCell(product) {
  return `<td><button type="button" class="inventory-product-name" data-product="${esc(product.id)}" aria-haspopup="dialog" title="View product details">${esc(product.name)}</button>
    <p class="inventory-product-code">${product.item_code ? `Item code: ${esc(product.item_code)} · ` : ''}HSN: ${esc(product.hsn)}${product.barcode ? ` · Barcode: ${esc(product.barcode)}` : ''}</p></td>`;
}

function catalogRecord(product, writable) {
  return `<tr data-search-card>
    ${productCell(product)}
    <td>${esc(product.unit)}</td>
    <td class="inventory-stock-number">${esc(product.gst_rate)}%</td>
    <td class="inventory-stock-number">${money2(product.inclusive_rate ?? product.rate)}
      <small class="inventory-price-basis">${product.inclusive_rate == null ? 'Before GST' : 'Incl. GST'}</small></td>
    ${writable ? `<td><button class="btn" type="button" data-edit-product="${esc(product.id)}" aria-label="Edit ${esc(product.name)}">Edit</button></td>` : ''}
  </tr>`;
}

function stockAction(product, writable, period, focused = false) {
  const needsStock = !product.tracked || product.quantity <= 0 || product.low_stock;
  if (writable) {
    const label = !product.tracked ? 'Set starting stock' : needsStock ? 'Add stock' : 'Update stock';
    return `<button type="button" class="btn btn-primary" data-adjust="${esc(product.id)}">${label}</button>`;
  }
  if (!focused && !needsStock) return '';
  const destination = inventoryUrl('stock', { period, productId: product.id });
  return `<a class="btn" href="?stock-sign-in=1${esc(destination)}&amp;focus=stock-action" target="_blank" rel="noopener">Add stock in Main records</a>`;
}

function stockRecord(product, writable, period, focusProduct, purchaseLink) {
  const [status, tone] = stockStatus(product);
  const focused = product.id === focusProduct?.id;
  return `<tr data-search-card>
    ${productCell(product)}
    <td class="inventory-stock-status"><span class="pill ${tone}">${status}</span></td>
    <td class="inventory-stock-number">${product.tracked ? qty(product.quantity) : '—'} ${esc(product.unit)}</td>
    <td class="inventory-stock-number">${money2(product.rate)}</td>
    <td><div class="inventory-stock-actions">${stockAction(product, writable, period, focused)}${focused ? purchaseLink : ''}</div></td>
  </tr>`;
}

function movementRecord(movement) {
  return `<tr data-search-card>
    <td><strong>${esc(movement.product_name)}</strong>
      <p class="inventory-product-code">${esc(movementLabels[movement.kind] || movement.kind)}${movement.reference ? ' · ' + esc(movement.reference) : ''}</p>
      <details class="inventory-movement-details"><summary>Movement details</summary>
        <p>Unit cost ${money2(movement.unit_cost)}</p>${movement.reason ? `<p>${esc(movement.reason)}</p>` : ''}
      </details></td>
    <td class="inventory-stock-number"><time datetime="${esc(movement.movement_date)}">${fmtDate(movement.movement_date)}</time></td>
    <td class="inventory-stock-number">${movement.quantity > 0 ? '+' : '−'}${qty(Math.abs(movement.quantity))} ${esc(movement.unit)}</td>
    <td class="inventory-stock-number">${qty(movement.balance)} ${esc(movement.unit)}</td>
  </tr>`;
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const writable = canWrite(ctx);
  const history = ctx.query.tab === 'movements';
  const catalogView = ctx.query.tab === 'products';
  const view = history ? 'movements' : catalogView ? 'products' : ctx.query.tab === 'stock' ? 'stock' : 'overview';
  const { period, from, to } = activityPeriod(todayISO(), ctx.query.period ?? (history ? 'all' : 'month'));
  const range = from ? { from, to } : {};
  const productId = view === 'overview' ? '' : ctx.query.productId || '';
  const status = view === 'stock' && stockFilters.some(([value]) => value === ctx.query.status) ? ctx.query.status : '';
  const filterActive = history ? Boolean(productId) : Boolean(status);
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
      const request = new URLSearchParams({ tab: 'bills', buyProduct: focusProduct.id, buyQuantity: Math.min(1000000, shortage > 0 ? shortage : 1), openPurchase: '1' });
      purchaseLink = `<a class="btn" href="#/purchases?${esc(request.toString())}">Prepare reorder</a>`;
    }
  }
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const navigation = tabs([
    { key: 'overview', label: 'Overview', href: inventoryUrl('overview', { period }) },
    { key: 'products', label: 'Products', href: inventoryUrl('products', { period }) },
    { key: 'stock', label: 'Stock levels', href: inventoryUrl('stock', { period }) },
    { key: 'movements', label: 'Stock history', href: inventoryUrl('movements', { period }) }
  ], view);
  const report = new URLSearchParams({ tab: 'inventory', ...range });
  const reportAllowed = ctx.state.user.role !== 'l2';
  const stockProducts = products.filter(product => (!productId || String(product.id) === productId) && stockMatches(product, status));
  const catalogTable = products.length ? `<div class="inventory-stock-scroll" role="region" aria-label="Product catalog" tabindex="0"><table class="inventory-stock-table inventory-catalog-table">
    <thead><tr><th scope="col">Product</th><th scope="col">Unit</th><th scope="col">GST</th><th scope="col">Selling price</th>${writable ? '<th scope="col"><span class="sr-only">Actions</span></th>' : ''}</tr></thead>
    <tbody>${products.map(product => catalogRecord(product, writable)).join('')}</tbody>
  </table></div>` : simpleEmpty('No products yet', writable ? 'Use Add product to create the first product.' : 'Products will appear here when they are added.');

  renderWorkspace(root, `<div class="simple-page ops-workspace" data-workspace="inventory">
    <h1 class="sr-only inventory-print-title">Inventory</h1>
    ${workspaceToolbar(navigation, (catalogView ? '' : activityPeriodSelect(period)) + (reportAllowed && !catalogView
      ? `<a class="btn btn-sm" href="#/reports?${esc(report.toString())}">Stock report ${icon('arrowRight')}</a>` : '')
      + (writable && catalogView ? '<button type="button" class="btn btn-primary" data-add>Add product</button>' : ''))}
    ${view === 'overview' ? inventoryDashboard(products, data, period, incoming?.purchases) : `<section class="simple-section ops-records">
      <div class="simple-section-head">
        <h2>${history ? 'Stock history' : catalogView ? 'Products' : 'Current stock'}</h2>
        <div class="ops-record-filters inventory-record-filters"${filterActive ? ' data-filter-active' : ''}>
          <label class="field"><span>Find a product</span><input class="input" id="stock-search" type="search" placeholder="${history ? 'Product name' : 'Name, item code or barcode'}"></label>
          ${catalogView ? '' : filterDisclosure(history
            ? select('Show history for', 'productId', option('', 'All products', productId) + products.map(product => option(product.id, product.name, productId)).join(''), 'data-search-options="Search products"')
            : select('Show', 'status', stockFilters.map(([key, label]) => option(key, label, status)).join('')))}
        </div>
      </div>
      ${focusProduct ? `<div class="ops-filter-summary"><span>Product: <strong>${esc(focusProduct.name)}</strong></span><a href="${esc(inventoryUrl('stock', { period }))}">Show all products</a></div>` : ''}
      ${catalogView ? catalogTable : history
        ? data.movements.length ? `<div class="inventory-stock-scroll" role="region" aria-label="Stock history" tabindex="0"><table class="inventory-stock-table inventory-history-table">
            <thead><tr><th scope="col">Product</th><th scope="col">Date</th><th scope="col">Change</th><th scope="col">Stock balance</th></tr></thead>
            <tbody>${data.movements.map(movementRecord).join('')}</tbody>
          </table></div>` : simpleEmpty('No stock changes in this period', 'Choose another period or product.')
        : stockProducts.length ? `<div class="inventory-stock-scroll" role="region" aria-label="Stock levels" tabindex="0"><table class="inventory-stock-table">
            <thead><tr><th scope="col">Product</th><th scope="col">Status</th><th scope="col">In stock</th><th scope="col">Selling price (before GST)</th><th scope="col" class="inventory-action-heading">Actions</th></tr></thead>
            <tbody>${stockProducts.map(product => stockRecord(product, writable, period, focusProduct, purchaseLink)).join('')}</tbody>
          </table></div>`
          : (status ? simpleEmpty('No products match this filter', 'Choose another stock status.') : simpleEmpty('No products yet', writable ? 'Add products from the Products tab.' : 'Products will appear here when they are added.'))}
      ${history && data.movements.length === 1000 ? '<p class="simple-help">Showing the latest 1,000 matching changes.</p>' : ''}
    </section>`}
    ${view === 'overview' || catalogView ? '' : `<details class="simple-tools"><summary>More options</summary><div class="ops-disclosure-body">${reportAllowed ? '<button class="btn" data-export>Download spreadsheet (CSV)</button>' : ''}<p class="simple-help">Stock value uses the average cost before GST. Goods returned under a credit note need a separate stock change.</p></div></details>`}
    </div>`);
  bindSearch(root, '#stock-search', '[data-search-card]');
  bindListSearch(root);
  root.querySelector('[name=period]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period: event.target.value, productId, status }); });
  root.querySelector('[name=productId]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period, productId: event.target.value }); });
  root.querySelector('[name=status]')?.addEventListener('change', event => { location.hash = inventoryUrl(view, { period, productId, status: event.target.value }); });
  const exportQuery = history ? new URLSearchParams({ type: 'movements', ...Object.fromEntries(movementQuery) }) : 'type=inventory';
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() => downloadCsv('/api/reports/operations/export?' + exportQuery, 'sithee-stock.csv')));
  root.querySelector('[data-add]')?.addEventListener('click', () => productForm());
  root.querySelectorAll('[data-product]').forEach(button => button.onclick = () => productDetails(products.find(product => product.id === Number(button.dataset.product))));
  root.querySelectorAll('[data-edit-product]').forEach(button => button.onclick = () => productForm(products.find(product => product.id === Number(button.dataset.editProduct))));
  function productDetails(product) {
    const [status, tone] = stockStatus(product);
    const previousFocus = document.activeElement;
    const values = [
      ['In stock', product.tracked ? `${qty(product.quantity)} ${esc(product.unit)}` : 'Not counted'],
      ['Selling price (before GST)', money2(product.rate)],
      ...(product.inclusive_rate == null ? [] : [['Selling price (includes GST)', money2(product.inclusive_rate)]]),
      ['Unit', esc(product.unit)], ['GST rate', `${esc(product.gst_rate)}%`],
      ['HSN code', esc(product.hsn)], ['Item code', esc(product.item_code || 'Not set')], ['Barcode', esc(product.barcode || 'Not set')],
      ['Average unit cost', product.tracked ? money2(product.average_cost) : 'Not counted'], ['Stock value', money2(product.stock_value)],
      ['Low-stock level', `${qty(product.reorder_level)} ${esc(product.unit)}`]
    ];
    const { root: modal, close } = openModal({ title: product.name, size: 'modal-lg simple-dialog inventory-product-dialog inventory-detail-dialog',
      body: `<span class="pill ${tone}">${status}</span>${product.description ? `<p class="inventory-product-description">${esc(product.description)}</p>` : ''}
        <dl class="inventory-product-facts">${values.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
        <a class="btn" href="${esc(inventoryUrl('movements', { period, productId: product.id }))}">Stock history</a>`,
      footer: `<button type="button" class="btn" data-close>Close</button>${writable ? '<button type="button" class="btn" data-level>Low-stock warning</button><button type="button" class="btn btn-primary" data-edit>Edit product</button>' : ''}${stockAction(product, writable, period, true)}`,
      onClose: () => { if (previousFocus?.isConnected) previousFocus.focus(); }
    });
    modal.querySelector('[data-adjust]')?.addEventListener('click', () => { close(); stockForm(product); });
    modal.querySelector('[data-edit]')?.addEventListener('click', () => { close(); productForm(product); });
    modal.querySelector('[data-level]')?.addEventListener('click', () => { close(); warningForm(product); });
    modal.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...modal.querySelectorAll('button,a[href]')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    modal.querySelector('[data-close]').focus();
  }
  function productForm(product = {}) {
    const units = { PCS: 'Pieces', KGS: 'Kilograms', BOX: 'Boxes', LTR: 'Litres', PAC: 'Packets', MTR: 'Metres' };
    const { form } = formModal({ title: product.id ? 'Edit product' : 'Add product', submit: product.id ? 'Save changes' : 'Create product', size: 'modal-lg inventory-product-dialog',
      body: `<fieldset class="inventory-product-section"><legend>Product details</legend>
        <div class="inventory-product-grid inventory-product-three">
          <div class="inventory-product-wide">${field('Product name *', 'name', product.name, 'text', 'required minlength="3" maxlength="100" placeholder="e.g. Sithee Masala Noodles 70g" autocomplete="off"')}</div>
          ${select('Unit *', 'unit', [...new Set([...Object.keys(units), ...(product.unit ? [product.unit] : [])])].map(unit => option(unit, unit + ' — ' + (units[unit] || unit), product.unit || 'PCS')).join(''), product.tracked ? 'disabled' : '')}
          ${field('Item code (optional)', 'item_code', product.item_code, 'text', 'maxlength="64" placeholder="e.g. NDL-070" autocomplete="off"')}
          ${field('Barcode (optional)', 'barcode', product.barcode, 'text', 'maxlength="64" placeholder="Enter or scan barcode" autocomplete="off"')}
          <label class="field inventory-product-wide"><span>Description (optional)</span><textarea class="textarea" name="description" maxlength="300" rows="2" placeholder="Description">${esc(product.description || '')}</textarea></label>
        </div>${product.tracked ? '<p class="inventory-product-help">The unit is fixed once stock tracking has started.</p>' : ''}
      </fieldset>
      <fieldset class="inventory-product-section"><legend>Pricing &amp; tax</legend>
        <div class="inventory-product-grid inventory-product-three">
          ${field('HSN code *', 'hsn', product.hsn, 'text', 'required pattern="[0-9]{4,8}" inputmode="numeric" maxlength="8" placeholder="e.g. 19023090" title="Enter a 4 to 8 digit HSN code"')}
          ${select('GST rate *', 'gst_rate', (ctx.state.meta?.gstRates || [0, 5, 12, 18, 28]).map(rate => option(rate, rate + '%', product.gst_rate ?? 12)).join(''))}
          <div>
            ${field('Selling unit price (₹) *', 'rate', product.inclusive_rate ?? product.rate ?? '', 'number', 'min="0" max="10000000" step="0.01" required placeholder="0.00" aria-describedby="product-price-breakdown"')}
            <label class="inventory-price-check"><input type="checkbox" name="priceIncludesGst" ${product.inclusive_rate != null ? 'checked' : ''}> Price includes GST</label>
            <p class="inventory-product-help" id="product-price-breakdown" aria-live="polite"></p>
          </div>
        </div>
      </fieldset>
      <fieldset class="inventory-product-section"><legend>Stock</legend>
        <label class="inventory-price-check inventory-stock-check"><input type="checkbox" name="trackStock" checked ${product.tracked ? 'disabled' : 'aria-controls="product-stock-fields"'}> Track stock</label>
        ${product.tracked ? `<p class="inventory-product-help">Current stock: ${qty(product.quantity)} ${esc(product.unit)}. Use Stock levels to update quantities.</p>` : `<div id="product-stock-fields"><div class="inventory-product-grid inventory-product-three">
          ${field(product.id ? 'Current physical quantity' : 'Opening quantity', 'openingStock', '', 'number', 'min="0" max="1000000" step="0.001" placeholder="e.g. 100" required')}
          ${field('Unit cost before GST (₹)', 'unitCost', '', 'number', 'min="0" max="100000000" step="0.01" placeholder="0.00"')}
          ${field('Low-stock warning level', 'reorderLevel', '', 'number', 'min="0" max="1000000" step="0.001" placeholder="e.g. 20"')}
        </div><p class="inventory-product-help">Enter the stock currently on hand. Earlier sales are already included in this count.</p>
        <p class="inventory-product-value" data-opening-value aria-live="polite" hidden></p>
        </div>`}
      </fieldset>`,
      onSubmit: async (values, submittedForm) => {
        const price = { ...values, priceIncludesGst: submittedForm.elements.priceIncludesGst.checked, trackStock: submittedForm.elements.trackStock.checked };
        if (product.id) await put('/api/products/' + product.id, { ...price, unit: product.tracked ? product.unit : values.unit });
        else await post('/api/inventory/products', price);
        toast(product.id ? 'Product updated' : 'Product created');
        await refresh();
      } });
    const { rate, gst_rate: gstRate, priceIncludesGst } = form.elements;
    const breakdown = form.querySelector('#product-price-breakdown');
    const updateBreakdown = () => {
      const price = Number(rate.value), factor = 1 + Number(gstRate.value) / 100;
      breakdown.textContent = rate.value === '' ? '' : priceIncludesGst.checked
        ? `${money2(price / factor)} before GST per unit`
        : `${money2(price * factor)} including GST per unit`;
    };
    rate.addEventListener('input', updateBreakdown);
    gstRate.addEventListener('change', updateBreakdown);
    priceIncludesGst.addEventListener('change', updateBreakdown);
    updateBreakdown();
    if (!product.tracked) {
      const tracking = form.elements.trackStock;
      const fields = form.querySelector('#product-stock-fields');
      const opening = form.elements.openingStock;
      const cost = form.elements.unitCost;
      const warning = form.elements.reorderLevel;
      const updateOpening = () => {
        const tracked = tracking.checked, positive = Number(opening.value) > 0;
        fields.hidden = !tracked;
        opening.disabled = warning.disabled = !tracked;
        opening.required = tracked;
        cost.disabled = !tracked;
        cost.required = tracked && positive;
        const value = form.querySelector('[data-opening-value]');
        value.hidden = !tracked || !positive;
        value.textContent = tracked && positive ? `Starting stock value: ${money2(Number(opening.value) * Number(cost.value || 0))}` : '';
      };
      tracking.addEventListener('change', updateOpening);
      opening.addEventListener('input', updateOpening);
      cost.addEventListener('input', updateOpening);
      updateOpening();
    }
  }
  root.querySelectorAll('[data-adjust]').forEach(button => button.onclick = () => {
    stockForm(products.find(product => product.id === Number(button.dataset.adjust)));
  });
  if (writable && focusProduct && ctx.query.focus === 'stock-action') {
    root.querySelector('[data-adjust]')?.focus({ preventScroll: true });
  }

  function stockForm(product) {
    const stockOptions = (product.tracked ? '' : option('opening', 'Opening stock')) + option('add', 'Add stock')
      + (product.quantity > 0 ? option('remove', 'Remove stock') : '');
    const modal = formModal({ title: `Update stock · ${product.name}`, size: 'stock-adjust-dialog', submit: 'Save stock change',
      body: `<dl class="stock-adjust-balances"><div><dt>Current stock</dt><dd>${product.tracked ? `${qty(product.quantity)} ${esc(product.unit)}` : 'Not counted'}</dd></div><div><dt>Stock after update</dt><dd data-stock-after aria-live="polite">—</dd></div></dl>
        <div class="form-grid">${select('Stock action', 'mode', stockOptions)}${field('Quantity (' + product.unit + ')', 'quantity', '', 'number', 'min="0.001" max="1000000" step="0.001" required')}${field('Unit cost before GST (₹)', 'unitCost', product.average_cost || 0, 'number', 'min="0" step="0.01" required')}${field('Reason (optional)', 'reason', '', 'text', 'maxlength="300"')}</div>
        <p class="simple-form-help" data-stock-cost-help hidden>Stock removals use the current average cost.</p>
        <div class="stock-adjust-purchase"><a class="btn" data-stock-purchase href="#/purchases">Record supplier purchase ${icon('arrowRight')}</a><span>Receive the purchase to add it to stock and record the supplier balance.</span></div>`,
      onSubmit: async values => { await post(`/api/inventory/${product.id}/adjust`, values); toast('Stock updated'); await refresh(); } });
    const { mode, quantity, unitCost } = modal.form.elements;
    const after = modal.root.querySelector('[data-stock-after]');
    const help = modal.root.querySelector('[data-stock-cost-help]');
    const purchase = modal.root.querySelector('[data-stock-purchase]');
    const updatePreview = () => {
      const removing = mode.value === 'remove';
      unitCost.disabled = removing;
      unitCost.closest('label').hidden = removing;
      help.hidden = !removing;
      const amount = quantity.valueAsNumber;
      const balance = mode.value === 'opening' ? amount : product.quantity + (removing ? -amount : amount);
      quantity.setCustomValidity(removing && amount > product.quantity ? 'Enter a quantity within the current stock.' : '');
      after.textContent = quantity.value && quantity.validity.valid ? `${qty(balance)} ${product.unit}` : '—';
      const buyQuantity = !removing && quantity.value && quantity.validity.valid ? amount : 1;
      purchase.href = '#/purchases?' + new URLSearchParams({ tab: 'bills', buyProduct: product.id, buyQuantity, openPurchase: '1' });
    };
    modal.form.addEventListener('input', updatePreview);
    modal.form.addEventListener('change', updatePreview);
    purchase.addEventListener('click', modal.close);
    updatePreview();
  }
  function warningForm(product) {
    formModal({ title: `Low-stock warning · ${product.name}`, submit: 'Save warning level', body: field('Low-stock level (' + product.unit + ')', 'reorderLevel', product.reorder_level, 'number', 'min="0" step="0.001" required'),
      onSubmit: async values => { await put(`/api/inventory/${product.id}/settings`, values); toast('Low-stock warning saved'); await refresh(); } });
  }
}
