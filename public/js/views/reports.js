import { get, downloadCsv } from '../api.js';
import {
  activityPeriodSelect, bindSearch, esc, exported, field, icon, kpi, money2, option, qty, renderWorkspace,
  select, signedMoney, simpleEmpty, simpleHeader, tabs, toast, todayISO, workspaceToolbar
} from '../operations-ui.js';
import { activityPeriod, activityPeriods, previousActivityRange } from '../operations-overview.js';
import { fmtDate } from '../ui.js';
import { inventoryUrl, movementLabels, stockStatus } from './inventory-dashboard.js';

const reportTabs = [
  { key: 'overview', label: 'Overview', exportType: 'summary' },
  { key: 'sales', label: 'Sales', exportType: 'sales' },
  { key: 'purchases', label: 'Purchases', exportType: 'purchases' },
  { key: 'inventory', label: 'Stock', exportType: 'inventory' },
  { key: 'gst', label: 'GST', exportType: 'sales-register' }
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

function reportRow(name, { meta = '', status = '', facts, actions = '', searchable = false }) {
  return `<article class="ops-record report-row"${searchable ? ' data-report-card' : ''}>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(name)}</h3>${status}</div>
      ${meta ? `<p>${meta}</p>` : ''}
    </div>
    ${reportFacts(facts)}
    ${actions ? `<div class="ops-record-actions">${actions}</div>` : ''}
  </article>`;
}

function rowDetails(label, body) {
  return `<details class="ops-record-more"><summary>${label}</summary>${body}</details>`;
}

function reportSection(title, help, rows, empty, searchLabel) {
  return `<section class="simple-section ops-records report-records">
    <div class="simple-section-head">
      <div><h2>${title}</h2><p>${help}</p></div>
      ${searchLabel ? `<div class="ops-record-filters"><label class="field"><span>${searchLabel}</span>
        <input class="input" type="search" id="report-search" placeholder="Type a name">
      </label></div>` : ''}
    </div>
    ${rows.join('') || simpleEmpty(empty)}
  </section>`;
}

function reportDisclosure(label, body) {
  return `<details class="ops-panel report-disclosure"><summary>${label}</summary>${body}</details>`;
}

function compareActivity(summary, dates, previous, previousDates) {
  const heading = '<h2>Compare activity</h2>';
  let content;
  if (!previousDates) {
    const { from, to } = activityPeriod(todayISO(), 'month');
    content = `<div class="report-disclosure-body"><a class="btn btn-sm" href="${esc(reportUrl('overview', { from, to }))}">Compare this month</a></div>`;
  } else if (!previous) {
    content = '<p class="ops-panel-empty">Previous period totals are unavailable.</p>';
  } else {
    content = `<p class="report-note report-compare-note">Previous period · ${fmtDate(previousDates.from)} to ${fmtDate(previousDates.to)}</p>
      <ul class="ops-panel-list report-compare-list">${[
        ['Sales bills', 'salesTotal', 'sales'], ['Purchases received', 'purchaseTotal', 'purchases']
      ].map(([label, key, tab]) => {
        const difference = (Math.round(summary[key] * 100) - Math.round(previous[key] * 100)) / 100;
        return `<li class="purchase-queue-row"><div class="purchase-row-info">
          <h3><a href="${esc(reportUrl(tab, dates))}">${label}</a></h3>
          <p>${money2(previous[key])} in the previous period</p>
        </div><strong>${difference === 0 ? 'No change' : (difference > 0 ? '+' : '−') + money2(Math.abs(difference))}</strong></li>`;
      }).join('')}</ul>`;
  }
  return `<section class="ops-panel"><header class="ops-panel-head">${heading}</header>${content}</section>`;
}

function overviewReport({ summary, inventory }, dates, previous, previousDates) {
  const lowStock = inventory.filter(product => product.low_stock);
  return `<div class="kpi-grid ops-metrics">
    ${kpi('Sales bills', money2(summary.salesTotal), count(summary.salesCount, 'posted bill') + ' · Including GST')}
    ${kpi('Purchases received', money2(summary.purchaseTotal), count(summary.purchaseCount, 'bill') + ' · Including GST')}
    ${kpi('Stock value now', money2(summary.stockValue), 'Current stock cost before GST')}
  </div>
  <div class="ops-panels">
    <section class="ops-panel">
      <header class="ops-panel-head"><h2>Payments in and out</h2><a class="ops-panel-link" href="#/accounts">Open accounts ${icon('chevron')}</a></header>
      <ul class="ops-panel-list report-summary-list">
        <li><span>Money received from customers</span><strong>${money2(summary.receipts)}</strong></li>
        <li><span>Money paid to suppliers</span><strong>${money2(summary.payments)}</strong></li>
        <li><span>Net receipts less supplier payments</span><strong>${signedMoney(summary.receipts - summary.payments)}</strong></li>
      </ul>
    </section>
    <section class="ops-panel">
      <header class="ops-panel-head"><h2>Low-stock alerts</h2><a class="ops-panel-link" href="${esc(inventoryUrl('stock', { status: 'low' }))}">Open inventory ${icon('chevron')}</a></header>
      ${lowStock.length ? `<ul class="ops-panel-list report-summary-list">${lowStock.map(product =>
        `<li><span>${esc(product.name)}</span><strong>${quantity(product.quantity, product.unit)} left</strong></li>`).join('')}</ul>` :
        '<p class="ops-panel-empty">No products are at or below their warning level.</p>'}
    </section>
    ${compareActivity(summary, dates, previous, previousDates)}
  </div>
  ${reportDisclosure('More money totals', `<div class="report-disclosure-body">
    ${reportFacts([
      ['Current net customer balance', signedMoney(summary.receivables)], ['Current net supplier balance', signedMoney(summary.payables)],
      ['Customer credit notes in these dates', money2(summary.salesCredits)], ['Supplier credit notes in these dates', money2(summary.purchaseCredits)]
    ])}
    <p class="report-note">A negative account balance represents a credit. Sales and purchase totals compare bill activity. Profit requires a separate calculation.</p>
  </div>`)}`;
}

function salesReport(products) {
  return reportSection('Sales by product', 'Posted sales bills in the chosen dates.', products.map(product =>
    reportRow(product.name, {
      searchable: true,
      facts: [['Quantity sold', quantity(product.quantity, product.unit)], ['Sales before tax', money2(product.taxable)]]
    })
  ), 'No sales in these dates', 'Find a product');
}

function purchaseReport({ suppliers, purchases }) {
  const bills = purchases.map(purchase => reportRow(purchase.supplier_name, {
    meta: [purchase.invoice_no, purchase.purchase_date].filter(Boolean).map(esc).join(' · '),
    facts: [
      ['Bill total', money2(purchase.total)], ['Current balance', signedMoney(purchase.outstanding)],
      ['Payments made', money2(purchase.paid)], ['Supplier credit notes', money2(purchase.creditTotal)]
    ],
    actions: `<a class="btn" href="#/purchases?id=${encodeURIComponent(purchase.id)}">View purchase</a>`
  }));
  return reportSection('Purchases by supplier', 'Received goods grouped by supplier bill date.', suppliers.map(supplier =>
    reportRow(supplier.name, {
      searchable: true,
      facts: [['Purchase bills', qty(supplier.count)], ['Total including GST', money2(supplier.total)]],
      actions: rowDetails('More details', `<p>Before tax: ${money2(supplier.taxable)}</p>`)
    })
  ), 'No received purchases in these dates', 'Find a supplier') +
  reportDisclosure('See each purchase bill', bills.join('') || '<p class="ops-panel-empty">No purchase bills in these dates.</p>');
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
      status: `<span class="pill ${tone}">${label}</span>`, searchable: true,
      facts: [
        ['In stock', product.tracked ? quantity(product.quantity, product.unit) : '— ' + esc(product.unit)],
        ['Stock value', product.tracked ? money2(product.stock_value) : 'Not counted yet']
      ],
      actions: rowDetails('More details', reportFacts([
        ['Average cost each before tax', money2(product.average_cost)],
        ['Low-stock warning at', quantity(product.reorder_level, product.unit)]
      ]))
    });
  }), 'No products yet', 'Find a product') + reportDisclosure('See stock changes in the chosen dates',
    `<div class="report-disclosure-body report-disclosure-tools">
      ${history.length === 1000 ? '<p class="report-note">Showing the latest 1,000 matching changes.</p>' : ''}
      <button type="button" class="btn btn-sm" data-movements>Download stock changes (CSV)</button>
    </div>
    ${history.join('') || '<p class="ops-panel-empty">No stock changes in these dates.</p>'}`);
}

function gstReport(months) {
  const total = key => months.reduce((sum, month) => sum + Number(month[key] || 0), 0);
  const rows = months.map(month => reportRow(month.label, {
    meta: count(month.invoices, 'posted bill'),
    facts: [['Bill total', money2(month.total)], ['Tax on the bills', money2(month.cgst + month.sgst + month.igst)]],
    actions: rowDetails('See tax details', reportFacts([
      ['Value before tax', money2(month.taxable)], ['CGST', money2(month.cgst)], ['SGST', money2(month.sgst)],
      ['IGST', money2(month.igst)], ['Cess', money2(month.cess)], ['Credit notes', money2(month.creditNotes)],
      ['Bill value after credit notes', money2(month.net)],
      ['Registered customer bills', qty(month.b2b)], ['Retail customer bills', qty(month.b2c)]
    ]))
  }));
  return `<div class="kpi-grid ops-metrics">
    ${kpi('Bill totals', money2(total('total')), 'Including GST')}
    ${kpi('Tax on the bills', money2(total('cgst') + total('sgst') + total('igst')), 'Credit notes shown separately')}
    ${kpi('Credit notes', money2(total('creditNotes')), 'By original invoice month')}
  </div>` + reportSection('Tax by month', 'Credit notes are grouped under the original invoice month.', rows, 'No posted bills in this month');
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const active = reportTabs.find(report => report.key === ctx.query.tab) || reportTabs[0];
  const { key: tab, exportType } = active;
  const from = ctx.query.from || '', to = ctx.query.to || '', month = ctx.query.month || '';
  const dates = { ...(from && { from }), ...(to && { to }) };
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
  const navigation = tabs(reportTabs.map(report => ({ ...report, href: reportUrl(report.key, dates, month) })), tab);
  const controls = gst
    ? select('Invoice month', 'gst-month', option('', 'All months', month) +
      data.months.map(item => option(item.key, item.label, month)).join(''))
    : `${activityPeriodSelect(period, period === 'custom' ? option('custom', 'Custom range', period) : '')}
      ${overview ? `<a class="btn btn-sm" href="${esc(reportUrl('sales', dates, month) + '&customDates=1')}">Custom report dates</a>`
        : `<button type="button" class="btn btn-sm" data-custom-dates aria-expanded="${ctx.query.customDates === '1'}" aria-controls="report-period">Custom dates</button>`}`;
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
    ${gst ? '' : `${overview ? '' : dateForm}<p class="report-note report-date-caption">Showing ${esc(dateLabel)}</p>`}
    ${content}
    <p id="report-export-note" class="report-note report-footer">${gst ? 'The full sales register export includes every sales record. The month filter applies to this summary.' : 'Stock and account balances are current. Sales, purchases, payments and credit notes use the chosen activity dates.'}</p>
  </div>`);

  bindSearch(root, '#report-search', '[data-report-card]');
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
