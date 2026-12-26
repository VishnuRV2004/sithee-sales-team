import { esc, kpi, money2 } from '../operations-ui.js';
import { icon } from '../ui.js';

const billsUrl = filter => '#/purchases?tab=bills&period=all&status=' + filter;
const viewLimit = 5;
const count = (number, label) => number + ' ' + label + (number === 1 ? '' : 's');
const displayDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const date = value => displayDate.format(new Date(value));

export function purchaseDashboard(summary, suppliers, writable) {
  const names = new Map(suppliers.map(supplier => [supplier.id, supplier.name]));
  const action = (key, id, label) => `<button type="button" class="btn btn-sm purchase-row-action" data-${key}="${esc(id)}">${label}</button>`;
  const displayRow = (purchase, status, amount, nextAction, overdue = false) => {
    const name = esc(purchase.supplier_name), id = esc(purchase.id);
    const reference = purchase.invoice_no ? esc(purchase.invoice_no) : id + ' · Bill number missing';
    return `<li class="purchase-queue-row">
      <div class="purchase-row-info">
        <h3><button type="button" class="link purchase-row-name" data-open="${id}" aria-label="View purchase ${id} for ${name}">${name}</button></h3>
        <p>${reference} <span aria-hidden="true">·</span> <span${overdue ? ' class="purchase-overdue"' : ''}>${status}</span></p>
      </div>
      <div class="purchase-row-end"><strong>${money2(amount)}</strong>${writable ? nextAction : ''}</div>
    </li>`;
  };
  const incoming = summary.incoming.slice(0, viewLimit).map(purchase =>
    displayRow(purchase, date(purchase.purchase_date), purchase.total, purchase.invoice_no
      ? action('receive', purchase.id, 'Goods have arrived')
      : action('edit', purchase.id, 'Enter bill number'))).join('');
  const unpaid = summary.unpaid.slice(0, viewLimit).map(purchase => {
    const overdue = purchase.due_date && purchase.due_date < summary.to;
    const status = purchase.due_date ? (overdue ? 'Overdue ' : 'Due ') + date(purchase.due_date) : 'No due date';
    return displayRow(purchase, status, purchase.outstanding, action('pay', purchase.id, 'Record payment'), overdue);
  }).join('');
  const detailRow = (label, notes, amount) => `<li class="purchase-detail-row"><span>${label}</span><small>${notes}</small><strong>${money2(amount)}</strong></li>`;
  const balances = summary.supplierBalances.slice(0, viewLimit).map(supplier => detailRow(
    `<a href="#/accounts?type=supplier&amp;id=${encodeURIComponent(supplier.id)}">${esc(names.get(supplier.id) || supplier.name)}</a>`,
    count(supplier.count, 'bill'), supplier.amount
  )).join('');
  const aging = summary.aging.map(group => detailRow(group.name, count(group.count, 'bill'), group.amount)).join('');
  const section = (title, link, linkText, rows, empty) => `<section class="purchase-panel">
    <header class="purchase-panel-head"><h2>${title}</h2><a class="purchase-panel-link" href="${link}">${linkText} ${icon('chevron')}</a></header>
    ${rows ? `<ul class="purchase-list">${rows}</ul>` : `<p class="purchase-panel-empty">${empty}</p>`}
  </section>`;
  const attention = [
    ['missing-bill', 'Missing bill number', summary.missingBillCount, 'warn'],
    ['ready', 'Ready to receive', summary.incoming.length - summary.missingBillCount, 'accent'],
    ['overdue', 'Overdue payments', summary.late.length, 'danger'],
    ['due-soon', 'Due in 7 days', summary.dueSoon.length, 'warn']
  ];

  return `<div class="kpi-grid purchase-metrics">
    ${kpi('Purchase bills', money2(summary.purchaseTotal), count(summary.purchaseCount, 'received bill'))}
    ${kpi('Payments made', money2(summary.paymentTotal), count(summary.paymentCount, 'payment'))}
    ${kpi('Outstanding', money2(summary.outstanding), money2(summary.overdueAmount) + ' overdue · All dates')}
  </div>
  <section class="purchase-attention" aria-labelledby="purchase-attention-title">
    <h2 id="purchase-attention-title">Needs attention</h2>
    <div class="purchase-attention-links">${attention.map(([filter, label, total, tone]) =>
      `<a class="purchase-task" href="${billsUrl(filter)}"><span>${label}</span><b class="pill ${total ? tone : ''}">${total}</b></a>`
    ).join('')}</div>
  </section>
  <div class="purchase-panels">
    ${section('Incoming purchases', billsUrl('draft'), 'All incoming', incoming, 'No purchases waiting for goods')}
    ${section('Unpaid supplier bills', billsUrl('unpaid'), 'All unpaid', unpaid, 'No unpaid supplier bills')}
    ${section('Payable aging', '#/accounts?type=supplier', 'Supplier accounts', aging)}
    ${section('Unpaid by supplier', '#/purchases?tab=suppliers&period=' + summary.period, 'View suppliers', balances, 'No suppliers with unpaid bills')}
  </div>`;
}
