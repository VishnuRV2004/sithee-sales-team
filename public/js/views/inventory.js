import { get, post, put, downloadCsv } from '../api.js';
import { esc, toast, money2, qty, field, select, option, tabs, kpi, canWrite, formModal, bindSearch, exported, simpleHeader, simpleSteps, simpleEmpty } from '../operations-ui.js';

export async function render(root, ctx) {
  const { products } = await get('/api/inventory');
  const writable = canWrite(ctx), history = ctx.query.tab === 'movements';
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const tracked = products.filter(product => product.tracked);
  const movements = history ? (await get('/api/inventory/movements' + (ctx.query.productId ? '?productId=' + encodeURIComponent(ctx.query.productId) : ''))).movements : [];
  root.innerHTML = `<div class="simple-page">
    ${simpleHeader('Inventory', 'See what is in stock. Update it when goods come in or go out.', writable ? '<button class="btn btn-primary" data-add>Add product</button>' : '')}
    ${simpleSteps(['Find a product', 'Add or remove stock', 'Save the change'])}
    ${tabs([{ key: 'stock', label: 'What is in stock?', href: '#/inventory' }, { key: 'history', label: 'Stock history', href: '#/inventory?tab=movements' }], history ? 'history' : 'stock')}
    ${!history ? `<div class="kpi-grid">${kpi('Products on your list', products.length)}${kpi('Running low', tracked.filter(product => product.low_stock).length, 'Products that may need buying')}${kpi('Stock counted', tracked.length, 'Products with stock tracking')}</div>` : ''}
    <section class="simple-section">
      <div class="simple-section-head"><h2>${history ? 'What changed?' : 'Your products'}</h2><label class="field"><span>Find a product${history ? ' or bill' : ''}</span><input class="input" id="stock-search" type="search" placeholder="Type a name"></label></div>
      ${history ? `<div class="simple-filter-bar">${select('Show history for', 'productId', option('', 'All products', ctx.query.productId) + products.map(product => option(product.id, product.name, ctx.query.productId)).join(''))}</div>
        <ul class="simple-history">${movements.map(movement => `<li data-search-card><div class="simple-history-line"><h3>${esc(movement.product_name)}</h3><b>${movement.quantity > 0 ? '+' : '−'}${qty(Math.abs(movement.quantity))} ${esc(movement.unit)}</b></div><p>${esc(movement.created_at.slice(0, 10))} · ${esc({ opening: 'Starting stock', purchase: 'Goods received', sale: 'Goods sold', adjustment: 'Stock correction' }[movement.kind] || movement.kind)} · ${esc(movement.reference)}</p><p>Stock afterwards: ${qty(movement.balance)} ${esc(movement.unit)}</p><details class="simple-more"><summary>More details</summary><p>${esc(movement.reason)} · recorded by ${esc(movement.actor)}</p><p>Cost each: ${money2(movement.unit_cost)}</p></details></li>`).join('')}</ul>${!movements.length ? simpleEmpty('No stock changes yet', 'Stock changes appear here after you count, buy or sell a product.') : '<p class="simple-help">Showing the latest 1,000 matching changes.</p>'}` : `<div class="simple-card-grid">${products.map(product => `<article class="simple-record" data-search-card>
          <div class="simple-record-head"><h3>${esc(product.name)}</h3><span class="pill ${product.low_stock ? 'warn' : product.tracked ? 'ok' : ''}">${product.tracked ? product.low_stock ? 'Running low' : 'Stock counted' : 'Not counted yet'}</span></div>
          <div class="simple-number">${product.tracked ? qty(product.quantity) : '—'} <small>${esc(product.unit)} in stock</small></div>
          <p class="simple-meta">Selling price: ${money2(product.rate)} before tax</p>
          ${writable ? `<div class="btn-row"><button class="btn btn-primary" data-adjust="${product.id}">${product.tracked ? 'Add or remove stock' : 'Set starting stock'}</button></div>` : ''}
          <details class="simple-more"><summary>More details</summary><div class="simple-facts"><div><span>Average cost each</span><b>${product.tracked ? money2(product.average_cost) : 'Not counted'}</b></div><div><span>Stock value</span><b>${money2(product.stock_value)}</b></div><div><span>Low-stock warning at</span><b>${qty(product.reorder_level)} ${esc(product.unit)}</b></div><div><span>Tax code (HSN)</span><b>${esc(product.hsn)}</b></div></div><div class="btn-row">${writable ? `<button class="btn" data-edit="${product.id}">Edit product</button><button class="btn" data-level="${product.id}">Set low-stock warning</button>` : ''}<a class="btn" href="#/inventory?tab=movements&productId=${product.id}">See stock history</a></div></details>
        </article>`).join('') || simpleEmpty('Add your first product', 'Use Add product to start your stock list.')}</div>`}
    </section>
    <details class="simple-tools"><summary>More options</summary>${ctx.state.user.role !== 'l2' ? '<button class="btn" data-export>Download spreadsheet (CSV)</button>' : ''}<p class="simple-help">Stock value uses the average cost before GST. Goods returned under a credit note need a separate stock change.</p></details>
    </div>`;
  bindSearch(root, '#stock-search', '[data-search-card]');
  root.querySelector('[name=productId]')?.addEventListener('change', event => { location.hash = '#/inventory?tab=movements' + (event.target.value ? '&productId=' + event.target.value : ''); });
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() => downloadCsv(`/api/reports/operations/export?type=${history ? 'movements' : 'inventory'}${history && ctx.query.productId ? '&productId=' + encodeURIComponent(ctx.query.productId) : ''}`, 'sithee-stock.csv')));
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
