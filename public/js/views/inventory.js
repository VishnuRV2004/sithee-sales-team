import { get, post, put, downloadCsv } from '../api.js';
import { esc, icon, toast, money2, qty, field, select, option, table, tabs, kpi, canWrite, formModal, bindSearch, exported } from '../operations-ui.js';

export async function render(root, ctx) {
  const data = await get('/api/inventory');
  const products = data.products, writable = canWrite(ctx), ledger = ctx.query.tab === 'movements';
  const refresh = async () => { await ctx.refreshMeta(); await render(root, ctx); };
  const tracked = products.filter(p => p.tracked), low = tracked.filter(p => p.low_stock);
  const movementData = ledger ? await get('/api/inventory/movements' + (ctx.query.productId ? '?productId=' + encodeURIComponent(ctx.query.productId) : '')) : null;
  root.innerHTML = `<div class="page-head"><div><div class="page-title">Inventory</div><div class="page-sub">Product stock, purchase receipts and posted sales in one ledger</div></div><div class="btn-row">${ctx.state.user.role !== 'l2' ? '<button class="btn" data-export>Export CSV</button>' : ''}${writable ? `<button class="btn btn-primary" data-add>${icon('plus')} Add product</button>` : ''}</div></div>
    <div class="kpi-grid ops-kpis">${kpi('Tracked products', tracked.length, `${products.length} active products`)}${kpi('Stock value', money2(tracked.reduce((s, p) => s + p.stock_value, 0)), 'Weighted average cost, excluding GST')}${kpi('Low stock', low.length, 'At or below the reorder level')}</div>
    ${tabs([{ key: 'stock', label: 'Stock balances', href: '#/inventory' }, { key: 'movements', label: 'Movement ledger', href: '#/inventory?tab=movements' }], ledger ? 'movements' : 'stock')}
    <div class="card"><div class="card-head"><div><div class="card-title">${ledger ? 'Stock movement ledger' : 'Products and balances'}</div><div class="card-sub">${ledger ? 'Latest 1,000 movements · quantities use each product’s stock unit' : 'Record opening stock or receive a purchase to start tracking a product'}</div></div><label class="ops-search"><span class="sr-only">Search inventory</span><input class="input" id="stock-search" placeholder="Search products or references"></label></div>
    ${ledger ? `<div class="ops-filters"><label class="field"><span>Product</span><select class="select" id="ledger-product">${option('', 'All products', ctx.query.productId)}${products.map(p => option(p.id, p.name, ctx.query.productId)).join('')}</select></label></div>${table(['Date', 'Product', 'Type / reference', 'Movement', 'Balance', 'Cost / unit', 'Reason / actor'], movementData.movements.map(m => `<tr><td>${esc(m.created_at.slice(0, 10))}</td><td><b>${esc(m.product_name)}</b><div class="tiny muted">${esc(m.unit)}</div></td><td>${esc(m.kind)}<div class="tiny mono">${esc(m.reference)}</div></td><td class="num">${m.quantity > 0 ? '+' : ''}${qty(m.quantity)}</td><td class="num">${qty(m.balance)}</td><td class="num">${money2(m.unit_cost)}</td><td>${esc(m.reason)}<div class="tiny muted">${esc(m.actor)}</div></td></tr>`), 'No stock movements recorded')}` : table(['Product', 'HSN / unit', 'On hand', 'Average cost', 'Stock value', 'Reorder level', 'Status', 'Actions'], products.map(p => `<tr><td><b>${esc(p.name)}</b><div class="tiny muted">Selling price ${money2(p.rate)}</div></td><td>${esc(p.hsn)}<div class="tiny muted">${esc(p.unit)}</div></td><td class="num">${p.tracked ? qty(p.quantity) : '—'}</td><td class="num">${p.tracked ? money2(p.average_cost) : '—'}</td><td class="num">${p.tracked ? money2(p.stock_value) : '—'}</td><td class="num">${p.tracked ? qty(p.reorder_level) : '—'}</td><td><span class="pill ${p.low_stock ? 'warn' : p.tracked ? 'ok' : ''}">${p.tracked ? p.low_stock ? 'Low stock' : 'In stock' : 'Not tracking'}</span></td><td><div class="btn-row">${writable ? `<button class="btn btn-sm" data-adjust="${p.id}">Adjust</button><button class="btn btn-sm" data-level="${p.id}">Reorder level</button>` : ''}<a class="btn btn-sm" href="#/inventory?tab=movements&productId=${p.id}">Ledger</a></div></td></tr>`), 'Add your first product')}
    </div><p class="help-note mt-2">Untracked products do not block sales. Tracked products cannot go below zero. Credit notes change accounts; returned stock is recorded separately with an adjustment and reason.</p>`;
  bindSearch(root, '#stock-search', 'tbody tr');
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() => downloadCsv(`/api/reports/operations/export?type=${ledger ? 'movements' : 'inventory'}${ledger && ctx.query.productId ? '&productId=' + encodeURIComponent(ctx.query.productId) : ''}`, `sithee-${ledger ? 'stock-ledger' : 'inventory'}.csv`)));
  root.querySelector('#ledger-product')?.addEventListener('change', e => { location.hash = '#/inventory?tab=movements' + (e.target.value ? '&productId=' + e.target.value : ''); });
  root.querySelector('[data-add]')?.addEventListener('click', () => productForm());
  function productForm(p = {}) {
    formModal({ title: p.id ? 'Edit product' : 'Add product',
      body: `<div class="form-grid">${field('Product name', 'name', p.name, 'text', 'required minlength="3" maxlength="100"')}${field('HSN', 'hsn', p.hsn, 'text', 'required pattern="[0-9]{4,8}"')}${select('Stock unit', 'unit', [...new Set(['PCS', 'KGS', 'BOX', 'LTR', 'PAC', 'MTR', ...(p.unit ? [p.unit] : [])])].map(u => option(u, u, p.unit || 'PCS')).join(''), p.tracked ? 'disabled' : '')}${field('Selling price, excluding GST', 'rate', p.rate || 0, 'number', 'min="0" step="0.01" required')}${select('GST rate', 'gst_rate', (ctx.state.meta?.gstRates || [0, 5, 12, 18, 28]).map(r => option(r, r + '%', p.gst_rate ?? 12)).join(''))}${field('Description', 'description', p.description)}</div>`,
      onSubmit: async values => { if (p.id) await put(`/api/products/${p.id}`, { ...values, unit: p.tracked ? p.unit : values.unit }); else await post('/api/inventory/products', values); toast('Product saved'); await refresh(); } });
  }
  root.querySelectorAll('[data-adjust]').forEach(button => {
    const edit = document.createElement('button'); edit.className = 'btn btn-sm'; edit.textContent = 'Edit';
    edit.onclick = () => productForm(products.find(p => p.id === Number(button.dataset.adjust)));
    button.before(edit);
  });
  root.querySelectorAll('[data-adjust]').forEach(button => button.onclick = () => {
    const p = products.find(p => p.id === Number(button.dataset.adjust));
    formModal({ title: `Stock adjustment · ${p.name}`, submit: 'Record stock movement',
      body: `<p class="help-note">Current stock: ${p.tracked ? qty(p.quantity) : 'Not tracking'} ${esc(p.unit)}</p><div class="form-grid">${select('Movement', 'mode', `${!p.tracked ? option('opening', 'Opening stock', 'opening') : ''}${option('add', 'Add stock')}${option('remove', 'Remove stock')}`)}${field('Quantity (' + p.unit + ')', 'quantity', '', 'number', 'min="0.001" step="0.001" required')}${field('Cost per unit, excluding GST', 'unitCost', p.average_cost || 0, 'number', 'min="0" step="0.01" required')}${field('Reason / supporting reference', 'reason', '', 'text', 'required minlength="5" maxlength="300"')}</div><p class="help-note mt-2">For removals, the current average cost is used automatically.</p>`,
      onSubmit: async values => { await post(`/api/inventory/${p.id}/adjust`, values); toast('Stock updated'); await refresh(); } });
  });
  root.querySelectorAll('[data-level]').forEach(button => button.onclick = () => {
    const p = products.find(p => p.id === Number(button.dataset.level));
    formModal({ title: `Reorder level · ${p.name}`, body: field('Reorder level (' + p.unit + ')', 'reorderLevel', p.reorder_level, 'number', 'min="0" step="0.001" required'),
      onSubmit: async values => { await put(`/api/inventory/${p.id}/settings`, values); toast('Reorder level saved'); await refresh(); } });
  });
}
