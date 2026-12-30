import { accountOverview } from '../operations-overview.js';
import { esc, kpi, money2, option, select } from '../operations-ui.js';
import { fmtDate } from '../ui.js';

const ageing = [
  ['Current', 'Due today or later', '--accent'],
  ['1–30 days', '1–30 days overdue', '--gold-ink'],
  ['31–60 days', '31–60 days overdue', '--warn'],
  ['61–90 days', '61–90 days overdue', '--danger'],
  ['90+ days', '90+ days overdue', '--accent-2'],
  ['No due date', 'No due date', '--ink-3']
];

export const accountsUrl = (type, tab, params = {}) =>
  '#/accounts?' + new URLSearchParams({ type, tab, ...params });

function panel(title, rows, empty, href, label) {
  return `<section class="ops-panel">
    <header class="ops-panel-head"><h2>${title}</h2>${href ? `<a class="ops-panel-link" href="${esc(href)}">${label}</a>` : ''}</header>
    ${rows || `<p class="ops-panel-empty">${empty}</p>`}
  </section>`;
}

function queueRows(rows) {
  return rows.length ? `<ul class="ops-panel-list">${rows.map(({ name, detail, href, amount }) => `
    <li class="purchase-queue-row">
      <div class="purchase-row-info"><h3><a href="${esc(href)}">${esc(name)}</a></h3><p>${esc(detail)}</p></div>
      <strong>${money2(amount)}</strong>
    </li>`).join('')}</ul>` : '';
}

function ageChart(data, openCount) {
  const slices = ageing.map(([key, label, tone]) => ({ label, amount: data[key] || 0, color: `var(${tone})` }));
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  if (total <= 0) return '';
  let start = 0;
  const stops = slices.filter(slice => slice.amount > 0).map(slice => {
    const end = Math.min(100, start + slice.amount / total * 100);
    const stop = `${slice.color} ${start}% ${end}%`;
    start = end;
    return stop;
  });
  const gradient = stops.length === 1 ? slices.find(slice => slice.amount > 0).color : `conic-gradient(${stops.join(',')})`;
  return `<div class="accounts-age-chart">
    <div class="accounts-age-ring" aria-hidden="true" style="background:${gradient}">
      <div><strong>${openCount}</strong><span>open bills</span></div>
    </div>
    <ul class="accounts-age-legend">${slices.map(({ label, amount, color }) =>
      `<li><span><i aria-hidden="true" style="background:${color}"></i>${label}</span><strong>${money2(amount)}</strong></li>`).join('')}</ul>
  </div>`;
}

export function accountsOverview(workspace, type) {
  const { today, payments } = workspace;
  const customer = type === 'customer';
  const data = customer ? workspace.customers : workspace.suppliers;
  const insights = accountOverview(data, today);
  const open = data.documents.filter(bill => bill.outstanding > 0)
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.outstanding - a.outstanding);
  const credit = data.parties.reduce((sum, party) => sum + Math.max(0, -party.balance), 0);
  const balance = data.parties.reduce((sum, party) => sum + Math.max(0, party.balance), 0);
  const accounts = accountsUrl(type, 'directory');
  const statement = id => accountsUrl(type, 'directory', { account: id });
  const names = new Map(data.parties.map(party => [party.id, party.name]));
  const recent = payments.filter(payment => payment.partyType === type && payment.kind === 'payment' && payment.state === 'confirmed')
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 5);
  const billRows = queueRows(open.slice(0, 5).map(bill => ({
    name: bill.invoiceNo || bill.id,
    detail: bill.partyName + ' · ' + (bill.dueDate ? 'Due ' + fmtDate(bill.dueDate) : 'No due date'),
    href: accountsUrl(type, 'bills', { bill: bill.id }),
    amount: bill.outstanding
  })));
  const ranked = insights.largest.length ? `<ol class="accounts-ranked">${insights.largest.map((party, index) => `
    <li><span class="accounts-rank" aria-hidden="true">${index + 1}</span>
      <div><a href="${esc(statement(party.id))}">${esc(party.name)}</a>
        <small>${party.documents} ${party.documents === 1 ? 'bill' : 'bills'}</small></div>
      <strong>${money2(party.balance)}</strong></li>`).join('')}</ol>` : '';
  const paymentRows = queueRows(recent.map(payment => ({
    name: names.get(payment.partyId) || 'Account',
    detail: `${fmtDate(payment.date)} · ${payment.reference || payment.method}`,
    href: statement(payment.partyId),
    amount: payment.amount
  })));

  return `<div class="accounts-overview-type">${select('Account type', 'overview-account-type',
    option('customer', 'Customers', type) + option('supplier', 'Suppliers', type))}</div>
  <div class="kpi-grid ops-metrics accounts-metrics">
    ${kpi(customer ? 'Money to collect' : 'Money to pay', money2(balance), `${insights.activeAccounts} accounts · ${insights.openCount} open bills`)}
    ${kpi('Past due', money2(data.totals.overdue), `${insights.groups[0].count} overdue bills`)}
    ${kpi(customer ? 'Money received' : 'Payments recorded', money2(data.totals.paid), 'All dates')}
    ${kpi('Account credit', money2(credit), customer ? 'Customer accounts' : 'Supplier accounts')}
  </div>
  <nav class="accounts-due-summary" aria-label="Payment priorities">${insights.groups.map(group =>
    `<a href="${esc(accountsUrl(type, 'bills', { due: group.key }))}"><span>${group.label}
      <small>${group.count} ${group.count === 1 ? 'bill' : 'bills'}</small></span>
      <strong>${money2(group.amount)}</strong></a>`).join('')}</nav>
  <div class="ops-panels accounts-panels">
    ${panel(customer ? 'Collections queue' : 'Supplier payment queue', billRows, 'No open bills.',
      accountsUrl(type, 'bills'), 'View open bills')}
    ${panel('Unpaid balances by age', ageChart(data.ageing, insights.openCount), 'No unpaid balances.', accounts, 'Browse accounts')}
    ${panel('Largest outstanding accounts', ranked, 'No outstanding accounts.', accounts, 'View accounts')}
    ${panel(customer ? 'Recent customer receipts' : 'Recent supplier payments', paymentRows,
      'No confirmed payments.', accountsUrl(type, 'payments'), 'View payments')}
  </div>`;
}
