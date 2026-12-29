import { get, put, downloadCsv } from '../api.js';
import { accountOverview, dueInWeek } from '../operations-overview.js';
import { fmtDate } from '../ui.js';
import {
  bindSearch, canWrite, creditDialog, esc, exported, field, formModal, kpi, money2, option,
  paymentDialog, renderWorkspace, select, signedMoney, simpleEmpty, simpleHeader, tabs, toast,
  todayISO, workspaceToolbar
} from '../operations-ui.js';

const sections = [['overview', 'Overview'], ['bills', 'Bills'], ['directory', 'All accounts']];
const balances = [
  ['all', 'Any balance', () => true],
  ['outstanding', 'Outstanding', party => party.balance > 0],
  ['overdue', 'Has overdue bills', party => party.overdue > 0],
  ['credit', 'Has account credit', party => party.balance < 0],
  ['settled', 'Zero balance', party => party.balance === 0]
];

function accountUrl(type, view = 'overview', params = {}) {
  return '#/accounts?' + new URLSearchParams({ type, ...(view !== 'overview' && { tab: view }), ...params });
}

function balanceFacts(facts) {
  return `<dl class="ops-record-totals">${facts.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

function accountRow({ name, meta, facts, status = '', href, label }) {
  return `<article class="ops-record" data-account-row>
    <div class="ops-record-info">
      <div class="ops-record-name"><h3>${esc(name)}</h3>${status}</div><p>${esc(meta)}</p>
    </div>
    ${balanceFacts(facts)}
    <div class="ops-record-actions"><a class="btn" href="${esc(href)}" aria-label="${esc(label + ' ' + name)}">${label}</a></div>
  </article>`;
}

function accountList(title, searchLabel, filter, rows, empty) {
  return `<section class="simple-section ops-records">
    <div class="simple-section-head"><h2>${title}</h2><div class="ops-record-filters">
      <label class="field"><span>${searchLabel}</span><input class="input" id="account-search" type="search" placeholder="${searchLabel === 'Find a name' ? 'Type a name' : 'Type a name or number'}"></label>
      ${filter}
    </div></div>
    ${rows || simpleEmpty(empty)}
  </section>`;
}

function billStatus(bill) {
  const label = bill.outstanding < 0 ? 'Credit balance' : bill.outstanding === 0 ? 'Paid' : bill.overdue ? 'Overdue' : 'Open';
  const tone = bill.outstanding <= 0 ? 'ok' : bill.overdue ? 'warn' : '';
  return `<span class="pill ${tone}">${label}</span>`;
}

function moneyHistory(entries) {
  if (!entries.length) return simpleEmpty('No entries in these dates', 'Choose a wider date range.');
  return `<ul class="simple-history">${entries.map(entry => `<li>
    <div class="simple-history-line"><h3>${esc(entry.description === 'Receipt' ? 'Money received' : entry.description)}</h3><b>${entry.charge ? '+' : '−'}${money2(entry.charge || entry.settlement)}</b></div>
    <p>${esc(fmtDate(entry.date))} · ${esc(entry.reference)} · ${esc(entry.documentId)}</p><p>Balance afterwards ${signedMoney(entry.balance)}</p>
  </li>`).join('')}</ul>`;
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const { id, bill: billId, from, to } = ctx.query;
  const type = ctx.query.type === 'supplier' ? 'supplier' : 'customer', customer = type === 'customer';
  const view = billId ? 'bills' : id || ctx.query.tab === 'directory' ? 'directory'
    : ctx.query.tab === 'bills' || ctx.query.due ? 'bills' : 'overview';
  const params = new URLSearchParams({ type, ...(id && { id }), ...(from && { from }), ...(to && { to }) });
  const data = await get(id && !billId ? '/api/accounts/statement?' + params : '/api/accounts?type=' + type);
  if (location.hash !== requestedHash) return;

  const statement = id && !billId ? data : null;
  const documents = data.documents;
  const bill = billId ? documents.find(item => String(item.id) === billId) : null;
  const today = todayISO();
  const writable = canWrite(ctx), refresh = () => render(root, ctx);
  const balance = balances.find(([key]) => key === ctx.query.balance) || balances[0];
  const open = documents.filter(item => item.outstanding > 0).sort((a, b) =>
    (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.outstanding - a.outstanding);
  const dueGroups = [
    ['open', 'All open', open],
    ['late', 'Overdue', open.filter(item => item.dueDate && item.dueDate < today)],
    ['soon', 'Due in 7 days', open.filter(item => dueInWeek(item.dueDate, today))],
    ['undated', 'No due date', open.filter(item => !item.dueDate)],
    ['all', 'All bills', documents]
  ];
  const dueGroup = dueGroups.find(([key]) => key === ctx.query.due) || dueGroups[0];
  const accountListUrl = accountUrl(type, 'directory', balance[0] === 'all' ? {} : { balance: balance[0] });
  const billsUrl = accountUrl(type, 'bills', dueGroup[0] === 'open' ? {} : { due: dueGroup[0] });
  const accountLink = partyId => accountListUrl + '&' + new URLSearchParams({ id: partyId });
  const billLink = item => (statement ? accountUrl(type, 'bills') : billsUrl) + '&' + new URLSearchParams({
    bill: item.id, ...(statement && { account: id, ...(from && { from }), ...(to && { to }), ...(balance[0] !== 'all' && { balance: balance[0] }) })
  });
  const backToStatement = ctx.query.account && accountLink(ctx.query.account) + '&' + new URLSearchParams({
    ...(from && { from }), ...(to && { to })
  });
  const dateLabel = item => item.dueDate ? fmtDate(item.dueDate) : 'No due date';
  const amountLabel = item => item.outstanding < 0 ? 'Credit' : 'Outstanding';
  const billRows = rows => rows.map(item => accountRow({
    name: item.invoiceNo || item.id,
    meta: item.partyName + ' · ' + fmtDate(item.date),
    facts: [[amountLabel(item), money2(Math.abs(item.outstanding))], ['Due date', esc(dateLabel(item))]],
    status: billStatus(item), href: billLink(item), label: 'Review bill'
  })).join('');

  function overview() {
    const basedOn = customer ? 'Customer accounts' : 'Supplier accounts';
    const moneyToSettle = data.parties.reduce((sum, party) => sum + Math.max(0, party.balance), 0);
    const credit = data.parties.reduce((sum, party) => sum + Math.max(0, -party.balance), 0);
    const insights = accountOverview(data, today);
    const ageLabels = { Current: 'Due today or later', 'No due date': 'No due date' };
    const ageKeys = ['Current', '1–30 days', '31–60 days', '61–90 days', '90+ days', 'No due date'];
    const unpaidTotal = open.reduce((total, item) => total + item.outstanding, 0);
    const ageColors = ['--accent', '--gold-ink', '--warn', '--danger', '--accent-2', '--ink-3'];
    let arc = 0;
    const ageSlices = ageKeys.map((age, index) => {
      const amount = data.ageing[age] || 0, start = arc;
      arc += unpaidTotal > 0 ? amount / unpaidTotal * 100 : 0;
      return { label: ageLabels[age] || age + ' overdue', amount, color: `var(${ageColors[index]})`, start, end: Math.min(100, arc) };
    });
    return `<div class="kpi-grid ops-metrics accounts-metrics no-print">
      ${kpi(customer ? 'Money to collect' : 'Money to pay', money2(moneyToSettle), `${insights.activeAccounts} accounts · ${insights.openCount} open bills`)}
      ${kpi('Past due', money2(data.totals.overdue), `${insights.groups[0].count} overdue bills`)}
      ${kpi(customer ? 'Money received' : 'Payments recorded', money2(data.totals.paid), `All dates · ${insights.settledCount} fully paid bills`)}
      ${kpi('Account credit', money2(credit), basedOn)}
    </div>
    <nav class="accounts-due-summary" aria-label="Payment priorities">${insights.groups.map(group => `<a href="${esc(accountUrl(type, 'bills', { due: group.key }))}">
      <span>${group.label}<small>${group.count} ${group.count === 1 ? 'bill' : 'bills'}</small></span><strong>${money2(group.amount)}</strong>
    </a>`).join('')}</nav>
    <div class="ops-panels accounts-panels">
      <section class="ops-panel accounts-queue" aria-labelledby="account-queue-heading">
        <header class="ops-panel-head"><h2 id="account-queue-heading">${customer ? 'Collections queue' : 'Supplier payment queue'}</h2>
          <a class="ops-panel-link" href="${esc(billsUrl)}">View open bills</a></header>
        <p class="accounts-panel-note">Earliest due dates first · ${open.length} open bills</p>
        ${open.length ? `<ul class="ops-panel-list">${open.slice(0, 5).map(item => `<li class="purchase-queue-row">
          <div class="purchase-row-info"><h3><a href="${esc(billLink(item))}">${esc(item.invoiceNo || item.id)}</a></h3>
            <p>${esc(item.partyName)} · <span${item.overdue ? ' class="purchase-overdue"' : ''}>${esc(item.dueDate ? (item.overdue ? 'Overdue since ' : 'Due ') + dateLabel(item) : dateLabel(item))}</span></p>
          </div><strong>${money2(item.outstanding)}</strong></li>`).join('')}</ul>` : '<p class="ops-panel-empty">No open bills.</p>'}
        ${open.length > 5 ? `<p class="accounts-panel-note">Showing 5 of ${open.length} open bills. View all for the full list.</p>` : ''}
      </section>
      <section class="ops-panel">
        <header class="ops-panel-head"><h2>Unpaid balances by age</h2><a class="ops-panel-link" href="${esc(accountListUrl)}">Browse accounts</a></header>
        ${unpaidTotal > 0 ? `<div class="accounts-age-chart">
          <div class="accounts-age-ring" role="img" aria-label="Unpaid balance by age: ${esc(money2(unpaidTotal))}. Breakdown listed alongside." style="background:conic-gradient(${ageSlices.map(slice => `${slice.color} ${slice.start}% ${slice.end}%`).join(',')})">
            <div aria-hidden="true"><strong>${open.length}</strong><span>open bills</span></div>
          </div>
          <ul class="accounts-age-legend">${ageSlices.map(slice => `<li><span><i aria-hidden="true" style="background:${slice.color}"></i>${esc(slice.label)}</span><strong>${money2(slice.amount)}</strong></li>`).join('')}</ul>
        </div><p class="accounts-panel-note">Open bill amounts before account credits are offset.</p>`
          : '<p class="ops-panel-empty">No unpaid balances.</p>'}
      </section>
      <section class="ops-panel">
        <header class="ops-panel-head"><h2>Largest outstanding accounts</h2><a class="ops-panel-link" href="${esc(accountUrl(type, 'directory', { balance: 'outstanding' }))}">View accounts</a></header>
        ${insights.largest.length ? `<ol class="accounts-ranked">${insights.largest.map((party, index) => `<li>
          <span class="accounts-rank" aria-hidden="true">${index + 1}</span>
          <div><a href="${esc(accountLink(party.id))}">${esc(party.name)}</a>
            <small>${party.documents} bills${party.overdue > 0 ? ' · ' + money2(party.overdue) + ' overdue' : ''}</small></div>
          <strong>${money2(party.balance)}</strong>
        </li>`).join('')}</ol>` : '<p class="ops-panel-empty">No outstanding accounts.</p>'}
      </section>
      <section class="ops-panel">
        <header class="ops-panel-head"><h2>${customer ? 'Recent customer receipts' : 'Recent supplier payments'}</h2><span class="accounts-panel-meta">Latest 5 · all dates</span></header>
        ${insights.payments.length ? `<ul class="ops-panel-list">${insights.payments.map(payment => `<li class="purchase-queue-row">
          <div class="purchase-row-info"><h3><a href="${esc(billLink(payment.bill))}">${esc(payment.bill.partyName)}</a></h3>
            <p>${esc(fmtDate(payment.date))} · ${esc(payment.bill.invoiceNo || payment.bill.id)}</p><p>${esc(payment.reference)}</p></div>
          <strong>${money2(payment.amount)}</strong></li>`).join('')}</ul>` : '<p class="ops-panel-empty">No payments recorded yet.</p>'}
      </section>
    </div>`;
  }

  function directory() {
    const filter = select('Balance', 'balance', balances.map(([key, label]) => option(key, label, balance[0])).join(''));
    return accountList(customer ? 'Our customers' : 'Our suppliers', 'Find a name', filter,
      data.parties.filter(balance[2]).map(party => accountRow({
        name: party.name, meta: party.documents + (party.documents === 1 ? ' bill' : ' bills'),
        facts: [[party.balance < 0 ? 'Credit' : 'Balance', money2(Math.abs(party.balance))], ['Overdue', money2(party.overdue)]],
        href: accountLink(party.id), label: 'Open account'
      })).join(''), 'No accounts match this balance filter');
  }

  function statementPage() {
    return `<section class="simple-section">
      <div class="simple-section-head"><div><h2>${esc(statement.party.name)}</h2><p class="simple-help">${customer ? 'Customer' : 'Supplier'} statement</p></div>
        <a class="btn no-print" href="${esc(accountListUrl)}">Back to all accounts</a></div>
      <details class="simple-tools no-print" ${from || to ? 'open' : ''}><summary>Choose statement dates</summary>
        <form class="simple-filter-bar" id="statement-period">${field('From', 'from', from, 'date')}${field('To', 'to', to, 'date')}
          <button class="btn btn-primary" type="submit">Apply dates</button><a class="btn" href="${esc(accountLink(id))}">All dates</a></form>
      </details>
      <div class="simple-facts"><div><span>Balance before this period</span><b>${signedMoney(statement.opening)}</b></div>
        <div><span>Balance at end of this period</span><b>${signedMoney(statement.closing)}</b></div></div>
      <p class="simple-help">${esc(statement.from ? fmtDate(statement.from) : 'Beginning')} to ${esc(statement.to ? fmtDate(statement.to) : 'today')}. A negative balance represents a credit.</p>
      <details class="simple-more" data-history><summary>See payment and credit history</summary>${moneyHistory(statement.entries)}</details>
    </section>
    <section class="simple-section ops-records no-print"><div class="simple-section-head"><h2>Account bills</h2></div>
      ${billRows(documents) || simpleEmpty('No bills yet', 'Posted sales and received purchases appear here.')}
    </section>`;
  }

  function billPage() {
    const encodedId = encodeURIComponent(billId);
    const backUrl = backToStatement || billsUrl;
    const backLabel = backToStatement ? 'Back to statement' : 'Back to bills';
    if (!bill) return `<section class="simple-section">${simpleEmpty('Bill unavailable')}<a href="${esc(backUrl)}">${backLabel}</a></section>`;
    const original = customer ? '#/bills/' + encodedId : '#/purchases?id=' + encodedId;
    return `<section class="simple-section">
      <div class="simple-section-head">
        <div><div class="ops-record-name"><h2>${esc(bill.invoiceNo || bill.id)}</h2>${billStatus(bill)}</div>
          <p class="simple-help">${esc(bill.partyName)} · ${esc(fmtDate(bill.date))}</p></div>
        <a class="btn btn-sm" href="${esc(backUrl)}">${backLabel}</a>
      </div>
      <div class="simple-facts">
        <div><span>Bill total</span><b>${money2(bill.total)}</b></div>
        <div><span>Paid</span><b>${money2(bill.paid)}</b></div>
        <div><span>Credit notes</span><b>${money2(bill.creditTotal)}</b></div>
        <div><span>${amountLabel(bill)}</span><b>${money2(Math.abs(bill.outstanding))}</b></div>
        <div><span>Due date</span><b>${esc(dateLabel(bill))}</b></div>
      </div>
      <div class="btn-row record-detail-actions">
        ${writable && bill.outstanding > 0 ? `<button type="button" class="btn btn-primary" data-pay>${customer ? 'Money received' : 'Record payment'}</button>` : ''}
        ${writable && customer ? '<button type="button" class="btn" data-due>Set payment due date</button>' : ''}
        ${writable && !customer ? '<button type="button" class="btn" data-credit>Add supplier credit note</button>' : ''}
        <a class="btn" href="${esc(original)}">View original bill</a>
        <a class="btn" href="${esc(accountLink(bill.partyId))}">Open account statement</a>
        ${customer ? `<a class="btn" href="#/invoice/${encodedId}" target="_blank" rel="noopener">Print invoice</a>` : ''}
      </div>
    </section>`;
  }

  const listFilter = select('Show', 'due', dueGroups.map(([key, label]) => option(key, label, dueGroup[0])).join(''));
  const actions = statement ? '<button class="btn" data-print>Print statement</button><button class="btn" data-export>Download statement (CSV)</button>'
    : view === 'directory' ? '<button class="btn" data-export>Download all balances (CSV)</button>' : '';
  renderWorkspace(root, `<div class="simple-page ops-workspace" data-workspace="accounts">
    ${simpleHeader('Accounts', 'Track customer balances, supplier payments and account statements.', actions)}
    ${workspaceToolbar(tabs(sections.map(([key, label]) => ({ key, label, href: accountUrl(type, key) })), view),
      select('Account type', 'accountType', option('customer', 'Customers', type) + option('supplier', 'Suppliers', type)))}
    ${billId ? billPage() : statement ? statementPage() : view === 'overview' ? overview() : view === 'directory' ? directory()
      : accountList('Bills and balances', 'Find a name or bill', listFilter, billRows(dueGroup[2]), 'No bills in this group')}
  </div>`);

  bindSearch(root, '#account-search', '[data-account-row]');
  root.querySelector('[name=accountType]').onchange = event => { location.hash = accountUrl(event.target.value, view); };
  root.querySelector('[name=balance]')?.addEventListener('change', event => {
    location.hash = accountUrl(type, 'directory', event.target.value === 'all' ? {} : { balance: event.target.value });
  });
  root.querySelector('[name=due]')?.addEventListener('change', event => {
    location.hash = accountUrl(type, 'bills', event.target.value === 'open' ? {} : { due: event.target.value });
  });
  root.querySelector('[data-export]')?.addEventListener('click', () => exported(() =>
    downloadCsv('/api/accounts/export?' + params, `sithee-${type}-${id ? 'statement' : 'balances'}.csv`)));
  root.querySelector('[data-print]')?.addEventListener('click', () => {
    root.querySelector('[data-history]').open = true;
    window.print();
  });
  root.querySelector('#statement-period')?.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    if (values.from && values.to && values.from > values.to) return toast('Choose an end date after the start date.', 'err');
    location.hash = accountLink(id) + '&' + new URLSearchParams(values);
  });
  root.querySelector('[data-pay]')?.addEventListener('click', () => paymentDialog(type, bill, refresh));
  root.querySelector('[data-credit]')?.addEventListener('click', () => creditDialog(bill, refresh));
  root.querySelector('[data-due]')?.addEventListener('click', () => formModal({
    title: 'When should this bill be paid?', submit: 'Save due date',
    body: `<p class="simple-form-help">${esc(bill.invoiceNo || bill.id)} · ${esc(bill.partyName)}</p>
      ${field('Payment due date', 'dueDate', bill.dueDate || todayISO(), 'date', 'required')}`,
    onSubmit: async values => {
      await put('/api/accounts/due-date/' + encodeURIComponent(bill.id), values);
      toast('Payment due date saved');
      await refresh();
    }
  }));
}
