import { get, downloadCsv } from '../api.js';
import {
  activityPeriodSelect, bindListSearch, esc, exported, field, icon, kpi, listSearchField, money2, option, qty, renderWorkspace,
  select, signedMoney, simpleEmpty, simpleHeader, tabs, toast, todayISO, workspaceToolbar
} from '../operations-ui.js';
import { activityPeriod, activityPeriods, previousActivityRange } from '../operations-overview.js';
import { filterLabel, fmtDate } from '../ui.js';
import { inventoryUrl, movementLabels, stockStatus } from './inventory-dashboard.js';
import { auditTrail, bindAuditSearch } from './audit.js';

const reportTabs = [
  { key: 'overview', label: 'Overview', exportType: 'summary' },
  { key: 'sales', label: 'Sales', exportType: 'sales' },
  { key: 'purchases', label: 'Purchases', exportType: 'purchases' },
  { key: 'inventory', label: 'Stock', exportType: 'inventory' },
  { key: 'gst', label: 'GST', exportType: 'sales-register' },
  { key: 'audit', label: 'Audit trail' }
];

function reportUrl(tab, dates, month) {
  const params = new URLSearchParams(dates);
  if (tab !== 'overview') params.set('tab', tab);
  if (month) params.set('month', month);
  return '#/reports' + (params.size ? '?' + params : '');
}

const count = (number, name) => qty(number) + ' ' + name + (number === 1 ? '' : 's');
const quantity = (amount, unit) => qty(amount) + ' ' + esc(unit);

function reportFacts(facts) {
  return `<dl class="ops-record-totals">${facts.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

function reportRow(name, { meta = '', status = '', facts, actions = '', details = '' }) {
  return `<article class="ops-record report-row" data-list-row>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(name)}</h3>${status}</div>
      ${meta ? `<p>${meta}</p>` : ''}
    </div>
    ${reportFacts(facts)}
    ${actions ? `<div class="ops-record-actions">${actions}</div>` : ''}
    ${details}
  </article>`;
}

function rowDetails(label, body) {
  return `<details class="ops-record-more"><summary>${label}</summary><div class="ops-disclosure-body">${body}</div></details>`;
}

function reportSection(title, help, rows, empty, searchLabel) {
  return `<section class="simple-section ops-records report-records" data-search-section>
    <div class="simple-section-head">
      <div><h2>${title}</h2><p>${help}</p></div>
      ${searchLabel && rows.length ? listSearchField(searchLabel) : ''}
    </div>
    ${rows.join('') || simpleEmpty(empty)}
  </section>`;
}

function reportDisclosure(label, body) {
  return `<details class="ops-panel report-disclosure"><summary>${label}</summary>${body}</details>`;
}

function compareActivity(summary, dates, previous, previousDates) {
  const month = activityPeriod(todayISO(), 'month');
  const series = [
    ['Sales', 'salesTotal', 'sales'], ['Purchases', 'purchaseTotal', 'purchases']
  ];
  const scale = Math.max(1, ...series.flatMap(([, key]) => [summary[key], previous?.[key] ?? 0]));
  return `<section class="ops-panel report-activity">
    <header class="ops-panel-head"><h2>Sales and purchase activity</h2>
      ${previousDates ? '' : `<a class="ops-panel-link" href="${esc(reportUrl('overview', { from: month.from, to: month.to }))}">Compare this month ${icon('chevron')}</a>`}
    </header>
    <div class="report-chart-key"><span>Selected dates</span>${previous
      ? `<span>Previous period · ${fmtDate(previousDates.from)} to ${fmtDate(previousDates.to)}</span>` : ''}</div>
    ${previousDates && !previous ? '<p class="ops-panel-empty">Previous period totals are unavailable.</p>' : ''}
    <div class="report-activity-groups">${series.map(([label, key, tab]) => {
      const values = previous ? [summary[key], previous[key]] : [summary[key]];
      return `<div class="report-activity-group">
        <div class="report-columns" aria-hidden="true">${values.map((value, index) =>
          `<span class="report-column${index ? ' previous' : ''}" style="height:${Math.max(0, value / scale * 100)}%"></span>`
        ).join('')}</div>
        <a href="${esc(reportUrl(tab, dates))}">${label}</a>
        <span class="report-chart-value"><strong>${money2(values[0])}</strong>${previous
          ? `<small>Previous ${money2(values[1])}</small>` : ''}</span>
      </div>`;
    }).join('')}</div>
    <p class="report-panel-foot">Posted sales and received purchase bills, including GST.</p>
  </section>`;
}

function overviewReport({ summary, inventory, salesProducts }, dates, previous, previousDates) {
  const stockAlerts = inventory.filter(product => product.low_stock)
    .sort((a, b) => Number(b.quantity <= 0) - Number(a.quantity <= 0) || a.name.localeCompare(b.name));
  const productTotals = new Map();
  for (const product of salesProducts) {
    const key = JSON.stringify([product.name, product.unit]);
    const total = productTotals.get(key);
    if (total) {
      total.quantity += product.quantity;
      total.taxable += product.taxable;
    } else {
      productTotals.set(key, { ...product });
    }
  }
  const topProducts = [...productTotals.values()].sort((a, b) => b.taxable - a.taxable).slice(0, 5);
  const cashDifference = summary.receipts - summary.payments;
  return `<div class="kpi-grid ops-metrics report-overview-metrics">
    ${kpi('Sales bills', money2(summary.salesTotal), count(summary.salesCount, 'posted bill') + ' · Including GST')}
    ${kpi('Purchases received', money2(summary.purchaseTotal), count(summary.purchaseCount, 'bill') + ' · Including GST')}
    ${kpi('Stock value now', money2(summary.stockValue), 'Current stock cost before GST')}
  </div>
  <div class="ops-panels report-overview-panels">
    ${compareActivity(summary, dates, previous, previousDates)}
    <section class="ops-panel">
      <header class="ops-panel-head"><h2>Payments in and out</h2><a class="ops-panel-link" href="#/accounts">Open accounts ${icon('chevron')}</a></header>
      <dl class="report-cash-facts">
        <div><dt>Customer receipts</dt><dd>${money2(summary.receipts)}</dd></div>
        <div><dt>Supplier payments</dt><dd>${money2(summary.payments)}</dd></div>
      </dl>
      <div class="report-cash-net"><div><strong>Net recorded payments</strong><p>Customer receipts less supplier payments</p></div><b>${signedMoney(cashDifference)}</b></div>
      <p class="report-panel-foot">Based on payment dates.</p>
    </section>
    <section class="ops-panel">
      <header class="ops-panel-head"><h2>Top products by sales</h2><a class="ops-panel-link" href="${esc(reportUrl('sales', dates))}">Sales report ${icon('chevron')}</a></header>
      ${topProducts.length ? `<ul class="ops-panel-list report-insight-list">${topProducts.map(product =>
        `<li class="purchase-queue-row"><div class="purchase-row-info"><h3>${esc(product.name)}</h3><p>${quantity(product.quantity, product.unit)} sold</p></div><strong>${money2(product.taxable)}</strong></li>`).join('')}</ul>
        <p class="report-panel-foot">Sales before GST, grouped by product name and unit.</p>` : '<p class="ops-panel-empty">No posted product sales in these dates.</p>'}
    </section>
    <section class="ops-panel">
      <header class="ops-panel-head"><h2>Stock to check</h2><a class="ops-panel-link" href="${esc(inventoryUrl('stock', { status: 'low' }))}">Stock alerts ${icon('chevron')}</a></header>
      <div class="report-stock-links"><a href="${esc(inventoryUrl('stock', { status: 'out' }))}">Out of stock <strong>${stockAlerts.filter(product => product.quantity <= 0).length}</strong></a>
        <a href="${esc(inventoryUrl('stock', { status: 'untracked' }))}">Not counted yet <strong>${inventory.filter(product => !product.tracked).length}</strong></a></div>
      ${stockAlerts.length ? `<ul class="ops-panel-list report-insight-list">${stockAlerts.slice(0, 4).map(product => {
        const [label, tone] = stockStatus(product);
        return `<li class="purchase-queue-row"><div class="purchase-row-info"><h3><a href="${esc(inventoryUrl('stock', { productId: product.id }))}">${esc(product.name)}</a></h3>
          <p>${quantity(product.quantity, product.unit)} left · Warning level ${qty(product.reorder_level)}</p></div><strong class="pill ${tone}">${label}</strong></li>`;
      }).join('')}</ul>` : '<p class="ops-panel-empty">No products are at or below their warning level.</p>'}
    </section>
  </div>
  ${reportDisclosure('More money totals', `<div class="report-disclosure-body">
    ${reportFacts([
      ['Current net customer balance', signedMoney(summary.receivables)], ['Current net supplier balance', signedMoney(summary.payables)],
      ['Customer credit notes in these dates', money2(summary.salesCredits)], ['Supplier credit notes in these dates', money2(summary.purchaseCredits)]
    ])}
    <p class="report-note">A negative account balance represents a credit.</p>
  </div>`)}`;
}

function salesReport(products) {
  return reportSection('Sales by product', 'Posted sales bills in the chosen dates.', products.map(product =>
    reportRow(product.name, {
      facts: [['Quantity sold', quantity(product.quantity, product.unit)], ['Sales before tax', money2(product.taxable)]]
    })
  ), 'No sales in these dates', 'Find a product');
}

function purchaseReport({ suppliers, purchases }) {
  const bills = purchases.map(purchase => reportRow(purchase.supplier_name, {
    meta: fmtDate(purchase.purchase_date),
    facts: [
      ['Bill number', esc(purchase.invoice_no || 'Not added')],
      ['Bill total', money2(purchase.total)], ['Current balance', signedMoney(purchase.outstanding)],
      ['Payments made', money2(purchase.paid)], ['Supplier credit notes', money2(purchase.creditTotal)]
    ],
    actions: `<a class="btn" href="#/purchases?id=${encodeURIComponent(purchase.id)}">View purchase</a>`
  }));
  return reportSection('Purchases by supplier', 'Received goods grouped by supplier bill date.', suppliers.map(supplier =>
    reportRow(supplier.name, {
      facts: [['Purchase bills', qty(supplier.count)], ['Total including GST', money2(supplier.total)]],
      details: rowDetails('More details', reportFacts([['Before tax', money2(supplier.taxable)]]))
    })
  ), 'No received purchases in these dates', 'Find a supplier') +
  reportDisclosure('See each purchase bill', `<div data-search-section>
    ${bills.length ? `<div class="report-disclosure-body">${listSearchField('Search purchase bills', 'Supplier or bill number')}</div>${bills.join('')}` : '<p class="ops-panel-empty">No purchase bills in these dates.</p>'}
  </div>`);
}

function inventoryReport({ inventory, movements }) {
  const history = movements.map(movement => reportRow(movement.product_name, {
    meta: [movement.movement_date, movementLabels[movement.kind] || movement.kind, movement.reference].map(esc).join(' · '),
    facts: [
      ['Change', (movement.quantity > 0 ? '+' : '−') + quantity(Math.abs(movement.quantity), movement.unit)],
      ['Stock afterwards', quantity(movement.balance, movement.unit)]
    ]
  }));
  return reportSection('What stock do we have now?', 'Quantities and values show current stock.', inventory.map(product => {
    const [label, tone] = stockStatus(product);
    return reportRow(product.name, {
      status: `<span class="pill ${tone}">${label}</span>`,
      facts: [
        ['In stock', product.tracked ? quantity(product.quantity, product.unit) : '— ' + esc(product.unit)],
        ['Stock value', product.tracked ? money2(product.stock_value) : 'Not counted yet']
      ],
      details: rowDetails('More details', reportFacts([
        ['Average cost each before tax', money2(product.average_cost)],
        ['Low-stock warning at', quantity(product.reorder_level, product.unit)]
      ]))
    });
  }), 'No products yet', 'Find a product') + reportDisclosure('See stock changes in the chosen dates',
    `<div data-search-section><div class="report-disclosure-body report-disclosure-tools">
      ${history.length === 1000 ? '<p class="report-note">Showing the latest 1,000 matching changes.</p>' : ''}
      ${history.length ? listSearchField('Search stock changes', 'Product or reference') : ''}
      <button type="button" class="btn btn-sm" data-movements>Download stock changes (CSV)</button>
    </div>
    ${history.join('') || '<p class="ops-panel-empty">No stock changes in these dates.</p>'}</div>`);
}

function gstReport(months) {
  const total = key => months.reduce((sum, month) => sum + Number(month[key] || 0), 0);
  const rows = months.map(month => `<details class="report-tax-month" data-list-row data-search-text="${esc(month.label)}">
    <summary class="report-tax-summary">
      <span><strong>${esc(month.label)}</strong><small>${count(month.invoices, 'posted bill')}</small></span>
      <span><small>Bill total</small><strong>${money2(month.total)}</strong></span>
      <span><small>Tax on the bills</small><strong>${money2(month.cgst + month.sgst + month.igst)}</strong></span>
      <span class="report-tax-toggle">${icon('chevron', 14)} Tax details</span>
    </summary>
    <div class="report-tax-details">${reportFacts([
      ['Value before tax', money2(month.taxable)], ['Credit notes', money2(month.creditNotes)], ['Bill value after credit notes', money2(month.net)],
      ['CGST', money2(month.cgst)], ['SGST', money2(month.sgst)], ['IGST', money2(month.igst)],
      ['Cess', money2(month.cess)], ['Registered customer bills', qty(month.b2b)], ['Retail customer bills', qty(month.b2c)]
    ])}</div>
  </details>`);
  return `<div class="kpi-grid ops-metrics">
    ${kpi('Bill totals', money2(total('total')), 'Including GST')}
    ${kpi('Tax on the bills', money2(total('cgst') + total('sgst') + total('igst')), 'Credit notes shown separately')}
    ${kpi('Credit notes', money2(total('creditNotes')), 'By original invoice month')}
  </div>` + reportSection('Tax by month', 'Credit notes are grouped under the original invoice month.', rows, 'No posted bills in this month', 'Search months');
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const active = reportTabs.find(report => report.key === ctx.query.tab) || reportTabs[0];
  const { key: tab, exportType } = active;
  const from = ctx.query.from || '', to = ctx.query.to || '', month = ctx.query.month || '';
  // Earlier This year links stored January without the day.
  if (/^[0-9]{4}-01$/.test(from)) {
    const repaired = new URLSearchParams(ctx.query);
    repaired.set('from', from + '-01');
    location.replace('#/reports?' + repaired);
    return;
  }

  const dates = { ...(from && { from }), ...(to && { to }) };
  const navigation = tabs(reportTabs.map(report => ({ ...report, href: reportUrl(report.key, dates, month) })), tab);
  if (tab === 'audit') {
    const activity = await auditTrail(ctx);
    if (location.hash !== requestedHash) return;
    renderWorkspace(root, `<div class="simple-page ops-workspace reports-workspace" data-workspace="reports">
      ${simpleHeader('Reports', 'Review sales, purchases, stock, and GST.')}
      ${workspaceToolbar(navigation, '')}
      ${activity}
    </div>`);
    bindAuditSearch(root);
    return;
  }
  const query = new URLSearchParams(dates);
  const gst = tab === 'gst', overview = tab === 'overview';
  const previousDates = overview ? previousActivityRange(from, to) : null;
  const [data, previous] = await Promise.all([
    get(gst ? '/api/reports/gst' : '/api/reports/operations?' + query),
    previousDates ? get('/api/reports/operations?' + new URLSearchParams(previousDates)).catch(() => null) : null
  ]);
  if (location.hash !== requestedHash) return;

  const today = todayISO();
  const period = !query.size ? 'all' : (activityPeriods.find(([key]) => {
    const range = activityPeriod(today, key);
    return key !== 'all' && range.from === from && range.to === to;
  })?.[0] || 'custom');
  const controls = gst
    ? select('Invoice month', 'gst-month', option('', 'All months', month) +
      data.months.map(item => option(item.key, item.label, month)).join(''))
    : `${activityPeriodSelect(period, period === 'custom' ? option('custom', 'Custom range', period) : '')}
      <button type="button" class="btn filter-button" data-custom-dates aria-expanded="${ctx.query.customDates === '1'}" aria-controls="report-period">${filterLabel("Date filters")}</button>`;
  const dateForm = `<form id="report-period" class="report-period-form no-print" ${ctx.query.customDates === '1' ? '' : 'hidden'}>
    ${field('From', 'from', from, 'date')}${field('To', 'to', to, 'date')}
    <button class="btn btn-primary btn-sm" type="submit">Apply dates</button>
  </form>`;
  const dateLabel = query.size ? `${from ? fmtDate(from) : 'Beginning'} to ${to ? fmtDate(to) : 'latest records'}` : 'All dates';
  let content;
  switch (tab) {
    case 'sales': content = salesReport(data.salesProducts); break;
    case 'purchases': content = purchaseReport(data); break;
    case 'inventory': content = inventoryReport(data); break;
    case 'gst': content = gstReport(data.months.filter(item => !month || item.key === month)); break;
    default: content = overviewReport(data, dates, previous?.summary, previousDates);
  }

  renderWorkspace(root, `<div class="simple-page ops-workspace reports-workspace" data-workspace="reports">
    ${simpleHeader('Reports', 'Review sales, purchases, stock, and GST.', overview ? '' :
      `<button type="button" class="btn" data-refresh>Refresh numbers</button>${tab === 'sales' ? '<button type="button" class="btn" data-summary-export>Download overview CSV</button>' : ''}
      <button type="button" class="btn btn-primary" data-export${gst ? ' aria-describedby="report-export-note"' : ''}>Download CSV</button>`)}
    ${workspaceToolbar(navigation, controls)}
    ${gst ? '' : `${dateForm}<p class="report-note report-date-caption">Showing ${esc(dateLabel)}</p>`}
    ${content}
    <p id="report-export-note" class="report-note report-footer">${gst ? 'The full sales register export includes every sales record. The month filter applies to this summary.' : 'Stock and account balances are current. Sales, purchases, payments and credit notes use the chosen activity dates.'}</p>
  </div>`);

  bindListSearch(root);
  root.querySelector('[data-refresh]')?.addEventListener('click', () => render(root, ctx).catch(error => toast(error.message, 'err')));
  root.querySelector('[name=gst-month]')?.addEventListener('change', event => {
    location.hash = reportUrl(tab, dates, event.target.value);
  });
  const rangeForm = root.querySelector('#report-period');
  const dateToggle = root.querySelector('[data-custom-dates]');
  dateToggle?.addEventListener('click', () => {
    rangeForm.hidden = !rangeForm.hidden;
    dateToggle.setAttribute('aria-expanded', String(!rangeForm.hidden));
    if (!rangeForm.hidden) rangeForm.elements.from.focus();
  });
  rangeForm?.addEventListener('submit', event => {
    event.preventDefault();
    const start = rangeForm.elements.from.value, end = rangeForm.elements.to.value;
    if (start && end && start > end) return toast('Choose an end date after the start date.', 'err');
    const target = reportUrl(tab, { ...(start && { from: start }), ...(end && { to: end }) }, month);
    if (location.hash !== target) location.hash = target;
    else dateToggle.click();
  });
  root.querySelector('[name=period]')?.addEventListener('change', event => {
    const range = activityPeriod(today, event.target.value);
    location.hash = reportUrl(tab, range.from ? { from: range.from, to: range.to } : {}, month);
  });
  const exportReport = type => '/api/reports/operations/export?' + new URLSearchParams({ type, ...dates });
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() =>
    downloadCsv(gst ? '/api/reports/export' : exportReport(exportType), 'sithee-' + exportType + '.csv')));
  root.querySelector('[data-summary-export]')?.addEventListener('click', () => exported(() =>
    downloadCsv(exportReport('summary'), 'sithee-summary.csv')));
  root.querySelector('[data-movements]')?.addEventListener('click', () => exported(() =>
    downloadCsv(exportReport('movements'), 'sithee-stock-changes.csv')));
}
