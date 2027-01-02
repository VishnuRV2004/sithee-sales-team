import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const dashboardSource = await readFile(new URL('../public/js/views/purchase-dashboard.js', import.meta.url), 'utf8');
const source = dashboardSource.replace(/^import .*;\r?\n/gm, '');
const { purchaseDashboard } = await import('data:text/javascript;base64,' + Buffer.from(`
  const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
  const money2 = n => Number(n).toFixed(2);
  const elapsedDays = (a,b) => (Date.parse(b)-Date.parse(a))/86400000;
  const listSearchField = label => '<input type="search" data-list-search aria-label="' + esc(label) + '">';
  ${source}
`).toString('base64'));

test('purchase dashboard keeps action queues global while activity values use their selected period', () => {
  const draft = { id: 'PUR-1', supplier_name: '<Supplier>', purchase_date: '2026-12-20', invoice_no: '' , total: 100 };
  const unpaid = { ...draft, id: 'PUR-2', invoice_no: 'INV-2', outstanding: 60, due_date: '2026-12-28' };
  const summary = { to: '2026-12-29', period: 'month', incoming: [draft], unpaid: [unpaid], late: [unpaid], dueSoon: [], missingBillCount: 1, waitingWeek: 1, purchaseTotal: 100, purchaseCount: 1, paymentTotal: 40, paymentCount: 1, outstanding: 60, overdueAmount: 60, supplierBalances: [{ id: 7, name: '<Supplier>', amount: 60, count: 1 }], aging: [{ name: '1–30 days overdue', count: 1, amount: 60 }] };
  const html = purchaseDashboard(summary, [{ id: 7, name: '<Supplier>' }], id => '#/purchases?period=month&id=' + id);
  assert.ok(html.includes('&lt;Supplier>'));
  assert.ok(!html.includes('<Supplier>'));
  assert.ok(html.includes('href="#/purchases?period=month&id=PUR-1"'));
  for (const filter of ['missing-bill', 'ready', 'waiting-week', 'overdue', 'due-soon', 'draft', 'unpaid']) assert.ok(html.includes('period=all&status=' + filter), filter);
  assert.ok(html.includes('Overdue since 28 Dec 2026'));
  assert.ok(html.includes('data-account="7"'));
  assert.ok(html.includes('aria-label="Search unpaid bills"'));
});

test('purchase dashboard presents useful empty states and complete aging rows', () => {
  const html = purchaseDashboard({ to: '2026-12-29', period: 'all', incoming: [], unpaid: [], late: [], dueSoon: [], missingBillCount: 0, waitingWeek: 0, purchaseTotal: 0, purchaseCount: 0, paymentTotal: 0, paymentCount: 0, outstanding: 0, overdueAmount: 0, supplierBalances: [], aging: [{ name: 'No due date', count: 0, amount: 0 }] }, [], id => id);
  for (const text of ['All goods have been received.', 'No unpaid bills.', 'All supplier balances are settled.', 'No due date']) assert.ok(html.includes(text));
});

test('closing a replaced modal again cannot unlock the next dialog or call its close callback twice', async () => {
  const uiSource = await readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8');
  const { openModal } = await import('data:text/javascript;base64,' + Buffer.from(uiSource).toString('base64'));
  const originalDocument = globalThis.document;
  const root = { appendChild() {} };
  globalThis.document = {
    body: { style: { overflow: '' } }, getElementById: () => root,
    addEventListener() {}, removeEventListener() {},
    createElement: () => ({ addEventListener() {}, querySelectorAll: () => [], remove() {} })
  };
  try {
    let closes = 0;
    const old = openModal({ title: 'Purchase form', body: '', onClose: () => closes++ });
    old.close();
    const next = openModal({ title: 'Saved purchase', body: '' });
    old.close();
    assert.equal(document.body.style.overflow, 'hidden');
    assert.equal(closes, 1);
    next.close();
    assert.equal(document.body.style.overflow, '');
  } finally { globalThis.document = originalDocument; }
});
