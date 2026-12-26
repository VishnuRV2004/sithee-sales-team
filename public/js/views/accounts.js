import { get, put, downloadCsv } from '../api.js';
import { esc, toast, money2, field, tabs, kpi, canWrite, formModal, bindSearch, exported, paymentDialog, creditDialog, todayISO, simpleHeader, simpleSteps, simpleEmpty, signedMoney } from '../operations-ui.js';

export async function render(root, ctx) {
  const type = ctx.query.type === 'supplier' ? 'supplier' : 'customer', customer = type === 'customer';
  const data = await get('/api/accounts?type=' + type), writable = canWrite(ctx);
  const refresh = () => render(root, ctx), id = ctx.query.id, base = '#/accounts?type=' + type;
  const params = new URLSearchParams({ type, ...(id ? { id } : {}), ...(ctx.query.from ? { from: ctx.query.from } : {}), ...(ctx.query.to ? { to: ctx.query.to } : {}) });
  const statement = id ? await get('/api/accounts/statement?' + params) : null;
  const documents = statement ? statement.documents : data.documents;
  const parties = statement ? [statement.party] : data.parties;
  const due = parties.reduce((sum, party) => sum + Math.max(0, party.balance), 0);
  const credit = parties.reduce((sum, party) => sum + Math.max(0, -party.balance), 0);
  const paid = parties.reduce((sum, party) => sum + party.paid, 0);
  const overdue = parties.reduce((sum, party) => sum + party.overdue, 0);
  root.innerHTML = `<div class="simple-page">
    ${simpleHeader('Accounts', 'See who needs to pay, and keep a record of payments.', id ? '<button class="btn" data-print>Print statement</button>' : '')}
    ${simpleSteps([customer ? 'Choose a customer' : 'Choose a supplier', 'Open their bills', customer ? 'Record money received' : 'Record a payment'])}
    ${tabs([{ key: 'customer', label: 'Customers owe us', href: '#/accounts?type=customer' }, { key: 'supplier', label: 'We owe suppliers', href: '#/accounts?type=supplier' }], type)}
    <div class="kpi-grid no-print">${kpi(customer ? 'Money to collect' : 'Money to pay', money2(due), statement ? statement.party.name : 'Current unpaid balances')}${kpi('Past the due date', money2(overdue))}${kpi(customer ? 'Money received' : 'Payments recorded', money2(paid))}</div>
    ${credit ? `<p class="simple-help">${customer ? 'Customer credit balances' : 'Credit held with suppliers'}: ${money2(credit)}</p>` : ''}
    ${statement ? `<section class="simple-section">
      <div class="simple-section-head"><div><h2>${esc(statement.party.name)}</h2><p class="simple-help">Sithee Noodles · ${customer ? 'Customer' : 'Supplier'} account</p></div><a class="btn no-print" href="${base}">Back to all accounts</a></div>
      <details class="simple-tools no-print" ${ctx.query.from || ctx.query.to ? 'open' : ''}><summary>Choose statement dates</summary><form class="simple-filter-bar" id="statement-period">${field('From', 'from', ctx.query.from, 'date')}${field('To', 'to', ctx.query.to, 'date')}<button class="btn btn-primary" type="submit">Show these dates</button><a class="btn" href="${base}&id=${encodeURIComponent(id)}">All dates</a></form></details>
      <div class="simple-facts"><div><span>Balance before this period</span><b>${signedMoney(statement.opening)}</b></div><div><span>Balance at end of this period</span><b>${signedMoney(statement.closing)}</b></div></div>
      <p class="simple-help">Statement dates: ${esc(statement.from || 'Beginning')} to ${esc(statement.to || 'today')}. A minus balance means a credit on the account.</p>
      <details class="simple-more" data-history><summary>See money history</summary>${history(statement.entries)}</details>
    </section>` : `<section class="simple-section"><div class="simple-section-head"><h2>${customer ? 'Your customers' : 'Your suppliers'}</h2><label class="field"><span>Find a name</span><input class="input" id="account-search" type="search" placeholder="Type a name"></label></div>
      <div class="simple-card-grid">${data.parties.map(party => `<article class="simple-record" data-party-card><h3>${esc(party.name)}</h3><p class="simple-meta">${party.balance < 0 ? 'Credit on this account' : customer ? 'Still to collect' : 'Still to pay'}</p><div class="simple-number">${money2(Math.abs(party.balance))}</div><p class="simple-meta">${party.documents} bill${party.documents === 1 ? '' : 's'}${party.overdue ? ' · ' + money2(party.overdue) + ' is late' : ''}</p><div class="btn-row"><a class="btn ${party.balance > 0 ? 'btn-primary' : ''}" href="${base}&id=${encodeURIComponent(party.id)}">Open account</a></div></article>`).join('') || simpleEmpty(customer ? 'No customer accounts yet' : 'No supplier accounts yet', 'Accounts appear here when customers or suppliers are added.')}</div></section>`}
    ${statement ? `<section class="simple-section no-print"><div class="simple-section-head"><div><h2>Current bills</h2><p class="simple-help">${customer ? 'Choose Money received after the customer has paid.' : 'Choose Record payment after you have paid the supplier.'}</p></div></div>${invoiceCards(documents)}</section>` : `<details class="simple-section no-print"><summary>See all bill balances</summary><p class="simple-help">Open an account above for just that person’s bills.</p>${invoiceCards(documents)}</details>`}
    <details class="simple-section no-print"><summary>More details and downloads</summary><button class="btn" data-export>Download ${id ? 'statement' : 'account balances'} (CSV)</button>${!id ? `<h3 class="mt-3">How late are unpaid bills?</h3><div class="simple-facts">${Object.entries(data.ageing).map(([age, amount]) => `<div><span>${esc(age === 'Current' ? 'Not late yet' : age)}</span><b>${money2(amount)}</b></div>`).join('') || '<p class="simple-help">No unpaid bills.</p>'}</div>` : ''}<p class="simple-help">${customer ? 'Customer credit notes are added from the bill record. ' : ''}Credit notes change money balances. Returned goods need a separate stock update in Inventory.</p></details>
    </div>`;

  function history(entries) {
    return entries.length ? `<ul class="simple-history">${entries.map(entry => `<li><div class="simple-history-line"><h3>${esc(entry.description === 'Receipt' ? 'Money received' : entry.description)}</h3><b>${entry.charge ? '+' : '−'}${money2(entry.charge || entry.settlement)}</b></div><p>${esc(entry.date)} · ${esc(entry.reference)} · ${esc(entry.documentId)}</p><p>Balance afterwards: ${signedMoney(entry.balance)}</p></li>`).join('')}</ul>` : simpleEmpty('No entries in these dates', 'Choose a wider date range to see earlier bills and payments.');
  }
  function invoiceCards(bills) {
    return `<div class="simple-card-grid">${bills.map(bill => `<article class="simple-record">
      <div class="simple-record-head"><div><h3>${esc(bill.invoiceNo || bill.id)}</h3><p class="simple-meta">${esc(bill.partyName)} · ${esc(bill.date)}</p></div><span class="pill ${bill.overdue ? 'warn' : bill.outstanding <= 0 ? 'ok' : ''}">${bill.outstanding < 0 ? 'Credit balance' : bill.outstanding === 0 ? 'Paid' : bill.overdue ? 'Payment late' : 'Payment due'}</span></div>
      <p class="simple-meta">${bill.outstanding < 0 ? 'Credit on this bill' : customer ? 'Still to collect' : 'Still to pay'}</p><div class="simple-number">${money2(Math.abs(bill.outstanding))}</div><p class="simple-meta">Due date: ${esc(bill.dueDate || 'Not set')}${bill.daysOverdue ? ' · ' + bill.daysOverdue + ' days late' : ''}</p>
      <div class="btn-row">${writable && bill.outstanding > 0 ? `<button class="btn btn-primary" data-pay="${bill.id}">${customer ? 'Money received' : 'Record payment'}</button>` : ''}<a class="btn" href="${customer ? '#/bills/' + bill.id : '#/purchases?id=' + bill.id}">View bill</a></div>
      <details class="simple-more"><summary>More details</summary><div class="simple-facts"><div><span>Bill total</span><b>${money2(bill.total)}</b></div><div><span>Payments recorded</span><b>${money2(bill.paid)}</b></div><div><span>Credit notes</span><b>${money2(bill.creditTotal)}</b></div></div><div class="btn-row">${writable && customer ? `<button class="btn" data-due="${bill.id}">Set payment due date</button>` : ''}${writable && !customer ? `<button class="btn" data-credit="${bill.id}">Supplier credit note</button>` : ''}${customer ? `<a class="btn" href="#/invoice/${bill.id}" target="_blank" rel="noopener">Print invoice</a>` : ''}</div></details>
    </article>`).join('') || simpleEmpty('No bills yet', 'Posted sales and received purchases appear here.')}</div>`;
  }
  bindSearch(root, '#account-search', '[data-party-card]');
  root.querySelector('[data-export]').onclick = () => exported(() => downloadCsv('/api/accounts/export?' + params, `sithee-${type}-${id ? 'statement' : 'balances'}.csv`));
  root.querySelector('[data-print]')?.addEventListener('click', () => { const details = root.querySelector('[data-history]'); if (details) details.open = true; window.print(); });
  root.querySelector('#statement-period')?.addEventListener('submit', event => {
    event.preventDefault(); const values = Object.fromEntries(new FormData(event.target));
    if (values.from && values.to && values.from > values.to) return toast('Choose an end date after the start date.', 'err');
    location.hash = base + '&id=' + encodeURIComponent(id) + '&' + new URLSearchParams(values);
  });
  root.querySelectorAll('[data-pay]').forEach(button => button.onclick = () => paymentDialog(type, documents.find(bill => bill.id === button.dataset.pay), refresh));
  root.querySelectorAll('[data-credit]').forEach(button => button.onclick = () => creditDialog(documents.find(bill => bill.id === button.dataset.credit), refresh));
  root.querySelectorAll('[data-due]').forEach(button => button.onclick = () => {
    const bill = documents.find(bill => bill.id === button.dataset.due);
    formModal({ title: 'When should this bill be paid?', submit: 'Save due date', body: `<p class="simple-form-help">${esc(bill.invoiceNo || bill.id)} · ${esc(bill.partyName)}</p>${field('Payment due date', 'dueDate', bill.dueDate || todayISO(), 'date', 'required')}`,
      onSubmit: async values => { await put('/api/accounts/due-date/' + bill.id, values); toast('Payment due date saved'); await refresh(); } });
  });
}
