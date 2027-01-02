import { esc, icon, kpi, listSearchField, money2, qty } from '../operations-ui.js';
import { fmtDate, fmtShortDate } from '../ui.js';

export const movementLabels = {
  opening: 'Starting stock', purchase: 'Goods received', sale: 'Goods sold', adjustment: 'Stock correction'
};

export function inventoryUrl(view, { period, status, productId } = {}) {
  const params = new URLSearchParams();
  if (view !== 'overview') params.set('tab', view);
  if (period && period !== (view === 'movements' ? 'all' : 'month')) params.set('period', period);
  if (status) params.set('status', status);
  if (productId) params.set('productId', productId);
  return '#/inventory' + (params.size ? '?' + params.toString() : '');
}

export function stockStatus(product) {
  if (!product.tracked) return ['Not counted yet', ''];
  if (product.quantity <= 0) return ['Out of stock', 'danger'];
  if (product.low_stock) return ['Running low', 'warn'];
  return ['Stock counted', 'ok'];
}

const monthLabel = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });
const unitCount = (amount, unit) => qty(amount) + ' ' + esc(unit);
const movementQuantity = movement => (movement.quantity > 0 ? '+' : '−') + unitCount(Math.abs(movement.quantity), movement.unit);

function movementChart(counts, period) {
  const buckets = new Map();
  for (const { day, inbound, outbound } of counts) {
    let label = fmtShortDate(day);
    if (period === 'all') label = day.slice(0, 4);
    if (period === 'year') label = monthLabel.format(new Date(day));
    if (period === 'month') {
      const weekStart = Math.floor((Number(day.slice(-2)) - 1) / 7) * 7 + 1;
      const monthEnd = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
      label = `${weekStart}–${Math.min(weekStart + 6, monthEnd)} ${monthLabel.format(new Date(day))}`;
    }
    const bucket = buckets.get(label) || { inbound: 0, outbound: 0 };
    bucket.inbound += inbound;
    bucket.outbound += outbound;
    buckets.set(label, bucket);
  }
  const largest = Math.max(1, ...Array.from(buckets.values(), bucket => Math.max(bucket.inbound, bucket.outbound)));
  if (!buckets.size) return '<p class="ops-panel-empty">No stock movements in this period.</p>';
  return `<div class="stock-chart">
    <p class="stock-chart-legend"><span class="stock-chart-in">Stock in</span><span class="stock-chart-out">Stock out</span></p>
    <ul class="stock-chart-list">${Array.from(buckets, ([label, values]) => `<li>
      <span>${esc(label)}</span>
      <div class="stock-chart-bars">
        <div class="stock-chart-in"><span aria-hidden="true" style="width:${values.inbound / largest * 100}%"></span><b><span class="sr-only">Stock in </span>${qty(values.inbound)}</b></div>
        <div class="stock-chart-out"><span aria-hidden="true" style="width:${values.outbound / largest * 100}%"></span><b><span class="sr-only">Stock out </span>${qty(values.outbound)}</b></div>
      </div>
    </li>`).join('')}</ul>
  </div>`;
}

function panel(title, href, link, body, search) {
  return `<section class="ops-panel"${search ? ' data-search-section' : ''}>
    <header class="ops-panel-head"><h2>${title}</h2><a class="ops-panel-link" href="${esc(href)}">${link} ${icon('chevron')}</a></header>
    ${search ? `<div class="record-search-bar">${listSearchField(search)}</div>` : ''}
    ${body}
  </section>`;
}

export function draftQuantities(drafts) {
  const incoming = new Map();
  for (const draft of drafts || []) {
    for (const item of draft.items) {
      const id = Number(item.productId);
      incoming.set(id, (incoming.get(id) || 0) + Math.round(item.qty * 1000));
    }
  }
  return incoming;
}

export function reorderShortage(product, draftUnits) {
  return (Math.round((product.reorder_level - product.quantity) * 1000) - draftUnits) / 1000;
}

export function inventoryDashboard(products, { counts, recent }, period, drafts) {
  const incoming = draftQuantities(drafts);
  const tracked = products.filter(product => product.tracked);
  const low = tracked.filter(product => product.low_stock)
    .sort((a, b) => Number(a.quantity > 0) - Number(b.quantity > 0) || a.name.localeCompare(b.name));
  const empty = tracked.filter(product => product.quantity <= 0).length;
  const value = tracked.reduce((total, product) => total + Math.round(product.stock_value * 100), 0) / 100;
  const inbound = counts.reduce((total, day) => total + day.inbound, 0);
  const outbound = counts.reduce((total, day) => total + day.outbound, 0);
  const historyUrl = inventoryUrl('movements', { period });
  const alerts = [
    ['Low stock', 'low', low.length, 'warn'],
    ['Out of stock', 'out', empty, 'danger'],
    ['Not counted yet', 'untracked', products.length - tracked.length, '']
  ];
  const lowRows = low.slice(0, 5).map(product => {
    const [status, tone] = stockStatus(product);
    const draftUnits = incoming.get(product.id) || 0;
    const shortage = reorderShortage(product, draftUnits);
    const id = encodeURIComponent(product.id);
    const showDrafts = draftUnits
      ? `<a href="#/purchases?tab=bills&amp;status=draft&amp;product=${id}">${unitCount(draftUnits / 1000, product.unit)} on drafts</a>`
      : '';
    return `<li class="stock-dashboard-row" data-list-row>
      <div><h3>${esc(product.name)}</h3><p>Warning at ${unitCount(product.reorder_level, product.unit)}${showDrafts ? ' · ' + showDrafts : ''}${drafts && shortage > 0 ? ' · ' + unitCount(shortage, product.unit) + ' still short' : ''}</p></div>
      <div class="stock-dashboard-end"><strong>${unitCount(product.quantity, product.unit)}</strong><span class="pill ${tone}">${status}</span>
        <a class="ops-panel-link" href="${esc(inventoryUrl('stock', { period, productId: product.id }))}">Open stock record ${icon('chevron')}</a></div>
    </li>`;
  }).join('');
  const recentRows = recent.map(movement => `<li class="stock-dashboard-row" data-list-row>
    <div><h3><a href="${esc(inventoryUrl('movements', { period, productId: movement.product_id }))}">${esc(movement.product_name)}</a></h3>
      <p>${fmtDate(movement.movement_date)} · ${esc(movementLabels[movement.kind] || movement.kind)} · ${esc(movement.reference)}</p></div>
    <div class="stock-dashboard-end"><strong>${movementQuantity(movement)}</strong><small>${unitCount(movement.balance, movement.unit)} after</small></div>
  </li>`).join('');
  const list = (rows, message) => rows ? `<ul class="ops-panel-list">${rows}</ul>` : `<p class="ops-panel-empty">${message}</p>`;
  return `<div class="kpi-grid ops-metrics stock-metrics">
    ${kpi('Products', qty(products.length), qty(tracked.length) + ' with stock tracking')}
    ${kpi('Current stock value', money2(value), 'Average cost before GST')}
    ${kpi('Stock in', qty(inbound), 'Entries in selected period')}
    ${kpi('Stock out', qty(outbound), 'Entries in selected period')}
  </div>
  <section class="ops-attention" aria-labelledby="stock-attention-title">
    <h2 id="stock-attention-title">Needs attention</h2>
    <div class="ops-attention-links">${alerts.map(([label, status, count, tone]) =>
      `<a class="ops-task" href="${esc(inventoryUrl('stock', { period, status }))}"><span>${label}</span><b class="pill ${count ? tone : ''}">${qty(count)}</b></a>`
    ).join('')}</div>
  </section>
  <div class="ops-panels stock-dashboard-panels">
    ${panel('Low-stock alerts', inventoryUrl('stock', { period, status: 'low' }), 'View low stock', list(lowRows, 'No products are at or below their warning level.'), lowRows && 'Search low-stock products')}
    ${panel('Stock movement', historyUrl, 'Stock history', movementChart(counts, period))}
    ${panel('Recent stock changes', historyUrl, 'View all changes', list(recentRows, 'No stock changes in this period.'), recentRows && 'Search recent stock changes')}
  </div>`;
}
