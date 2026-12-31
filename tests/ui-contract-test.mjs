import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';

// Import the real browser modules without a bundler or DOM dependency.
const urls = new Map();
async function moduleUrl(file) {
  const url = new URL(file, import.meta.url).href;
  if (!urls.has(url)) urls.set(url, (async () => {
    let source = await readFile(new URL(url), 'utf8');
    for (const match of [...source.matchAll(/from\s+(['"])(\.[^'"]+)\1/g)]) {
      source = source.replace(match[0], `from ${JSON.stringify(await moduleUrl(new URL(match[2], url)))}`);
    }
    return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  })());
  return urls.get(url);
}
const load = async file => import(await moduleUrl(file));
const { accountsMarkup } = await load('../public/js/views/accounts-markup.js');
const { accountsOverview } = await load('../public/js/views/accounts-overview.js');
const { billingShortcut } = await load('../public/js/billing-shortcuts.js');
const { startVersionMonitor } = await load('../public/js/app-version.js');
const billsView = await load('../public/js/views/bills.js');

test('Accounts retains Overview, Receivables, payments and the linked collection workflow', () => {
  const tabs = [...accountsMarkup.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g)].map(match => match[1]);
  assert.deepEqual(tabs, ['Overview', 'Receivables', 'Payables', 'Payments', 'Expenses']);
  assert.match(accountsMarkup, /id="tab-overview" aria-selected="true"/);
  assert.match(accountsMarkup, /id="filter-toggle" aria-expanded="false" aria-controls="filter-box"/);
  assert.match(accountsMarkup, /id="filter-box" hidden/);
  const customers = {
    documents: [{ id: 'B-1', invoiceNo: 'SN-1', partyName: 'Sample buyer', outstanding: 600, dueDate: '2026-12-20', receipts: [] }],
    parties: [{ id: 1, name: 'Sample buyer', balance: 600, documents: 1 }],
    totals: { overdue: 600, paid: 400 }, ageing: { '1–30 days': 600 }
  };
  const html = accountsOverview({ today: '2026-12-31', customers, payments: [] }, 'customer');
  for (const label of ['Money to collect', 'Collections queue', 'Unpaid balances by age', 'Largest outstanding accounts', 'Recent customer receipts', 'Sample buyer', 'SN-1']) assert.ok(html.includes(label), label);
  assert.match(html, /href="#\/accounts\?type=customer&amp;tab=bills&amp;bill=B-1"/);
  assert.match(html, /href="#\/accounts\?type=customer&amp;tab=directory&amp;account=1"/);
});

test('Sales Register renders status navigation and required/generated document badges, with working search', async t => {
  const old = { window: globalThis.window, document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  const win = new EventTarget(), doc = new EventTarget();
  doc.hidden = false; doc.activeElement = null;
  Object.assign(globalThis, { window: win, document: doc, location: { hash: '#/bills' } });
  t.after(() => { win.dispatchEvent(new Event('hashchange')); Object.assign(globalThis, old); });
  const fixtures = [
    { id: 'B-1', invoiceNo: 'SN-1', customerName: 'Registered buyer', status: 'posted', invoiceDate: '2026-12-31', total: 112000, irn: 'generated', irnStatus: 'ACT', hasSignedQr: true, ewbNo: '331234567890', ewbStatus: 'ACT' },
    { id: 'B-2', invoiceNo: 'SN-2', customerName: 'Pending buyer', status: 'approved', invoiceDate: '2026-12-31', total: 112000, assessment: { einvRequired: true, ewbRequired: true }, canGenerateIrn: true },
    { id: 'B-3', invoiceNo: 'SN-3', customerName: 'Retail buyer', status: 'posted', invoiceDate: '2026-12-31', total: 154392, ewbNo: '331234567891', ewbStatus: 'ACT', assessment: { einvRequired: false, ewbRequired: true } }
  ];
  let requested;
  globalThis.fetch = async url => { requested = url; return new Response(JSON.stringify({ bills: fixtures })); };
  const rows = fixtures.map(bill => ({ dataset: { search: bill.id }, textContent: `${bill.invoiceNo} ${bill.customerName}` }));
  const tbody = { rows, contains: () => false }, results = { isConnected: true, querySelector: () => tbody };
  const search = { value: '' }, count = {}, noMatches = {};
  const elements = { '#bill-search': search, '#bill-results': results, '#result-count': count, '#bill-no-matches': noMatches };
  const root = { innerHTML: '', querySelectorAll: () => [], querySelector: selector => elements[selector] };
  await billsView.render(root, { query: { status: 'approved' }, state: { user: { role: 'l1' } } });
  assert.equal(requested, '/api/bills?status=approved');
  for (const label of ['All records', 'Awaiting review', 'Approved', 'In preparation', 'Posted', 'IRN active', 'E-way active', 'IRN pending', 'E-way pending']) assert.ok(root.innerHTML.includes(label), label);
  assert.match(root.innerHTML, /href="#\/bills\?status=approved" aria-current="page"/);
  assert.match(root.innerHTML, /<details class="filter-disclosure">/);
  assert.match(root.innerHTML, /class="sales-register-filter-value">Approved</);
  assert.match(root.innerHTML, /<summary class="btn filter-button">/);
  const issuedRow = root.innerHTML.match(/<tr data-id="B-1"[\s\S]*?<\/tr>/)[0];
  const pendingRow = root.innerHTML.match(/<tr data-id="B-2"[\s\S]*?<\/tr>/)[0];
  assert.match(issuedRow, /aria-label="More actions for SN-1"/);
  const [registeredPrimary, registeredActions] = issuedRow.split('<dialog class="sales-register-actions-dialog"');
  assert.match(registeredPrimary, /View bill/);
  assert.doesNotMatch(registeredPrimary, /Download|Print/);
  assert.match(registeredActions, /Download e-invoice/);
  assert.match(issuedRow, /Download e-way bill/);
  assert.doesNotMatch(pendingRow, /Download e-/);
  assert.match(pendingRow, /href="#\/bills\/B-2\?tab=documents">Generate e-invoice/);
  const retailRow = root.innerHTML.match(/<tr data-id="B-3"[\s\S]*?<\/tr>/)[0];
  assert.match(retailRow, /Download invoice PDF/);
  assert.doesNotMatch(retailRow, /Download e-invoice|IRN pending/);
  search.value = 'pending buyer'; search.oninput();
  assert.equal(count.textContent, '1 bill'); assert.equal(rows[0].hidden, true); assert.equal(rows[1].hidden, false);
  search.value = 'unknown'; search.oninput(); assert.equal(noMatches.hidden, false);
});

test('Bill preparation shows inline approval and posting actions for the appropriate bill states', async t => {
  const previous = { location: globalThis.location, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, previous));
  const paymentPlan = { method: 'upi', total: 95, needsReview: false };
  const fixture = { createdRole: 'l2', registered: false, customerName: 'Retail buyer', invoiceDate: '2026-12-31', total: 95, sourceTotal: 95 };
  globalThis.location = { hash: '#/preparation' };
  globalThis.fetch = async () => new Response(JSON.stringify({ bills: [
    { ...fixture, id: 'unpaid', status: 'preparing' },
    { ...fixture, id: 'ready', status: 'preparing', paymentPlan },
    { ...fixture, id: 'approved', status: 'approved', paymentPlan, assessment: {}, canPost: true },
    { ...fixture, id: 'eway', status: 'approved', paymentPlan, assessment: { ewbRequired: true }, canGenerateEwb: true, canPost: false },
    { ...fixture, id: 'posted', status: 'posted' }
  ] }));
  const view = await load('../public/js/views/preparation.js');
  const root = { innerHTML: '', querySelector: selector => selector === 'tbody' ? null : {} };
  await view.render(root, { state: { user: { role: 'l2' } } });
  const row = id => root.innerHTML.match(new RegExp('<tr[^>]+data-id="' + id + '"[\\s\\S]*?</tr>'))[0];
  assert.match(row('unpaid'), /Continue billing/);
  assert.doesNotMatch(row('unpaid'), /data-prep-action/);
  assert.match(row('ready'), /<button[^>]+data-prep-action="approve">Approve<\/button>/);
  assert.match(row('approved'), /data-prep-action="post"\s*>Post sale/);
  assert.match(row('eway'), /data-prep-action="eway"/);
  assert.match(row('eway'), /data-prep-action="post" disabled/);
  assert.match(row('posted'), /View invoice/);
});

function shortcutFixture() {
  const state = { billing: true, overlay: false, modal: false, preview: false, editing: false, disabled: false, calls: [], prevented: 0 };
  const desk = { querySelector: selector => {
    if (selector.startsWith('dialog[')) return state.overlay;
    if (selector === '#billing-print-area') return { open: state.preview };
    return { click: () => state.calls.push(selector) };
  } };
  const doc = {
    body: { classList: { contains: () => state.billing } },
    querySelector: () => state.overlay,
    getElementById: id => id === 'view' ? { querySelector: () => desk } : id === 'modal-root' ? { children: { length: state.modal ? 1 : 0 } } :
      { get disabled() { return state.disabled; }, closest: () => false, focus: () => state.calls.push('search') }
  };
  const event = patch => ({ key: 'p', ctrlKey: true, target: { closest: () => state.editing }, preventDefault: () => state.prevented++, ...patch });
  return { state, doc, event };
}
test('billing Ctrl/Cmd+P uses the application preview and respects open payment/document dialogs', () => {
  const { state, doc, event } = shortcutFixture();
  billingShortcut(event(), doc); assert.deepEqual(state.calls, ['#billing-print']);
  state.preview = true; billingShortcut(event({ ctrlKey: false, metaKey: true }), doc);
  assert.deepEqual(state.calls, ['#billing-print', '#billing-preview-print']);
  for (const guard of ['overlay', 'modal']) { state[guard] = true; billingShortcut(event(), doc); state[guard] = false; }
  billingShortcut(event({ repeat: true }), doc); billingShortcut(event({ isComposing: true }), doc);
  assert.equal(state.calls.length, 2);
  state.billing = false; billingShortcut(event(), doc); assert.equal(state.calls.length, 2);
});
test('slash focuses product search without interrupting typed input or open dialogs', () => {
  const { state, doc, event } = shortcutFixture();
  billingShortcut(event({ key: '/', ctrlKey: false }), doc); assert.deepEqual(state.calls, ['search']);
  for (const guard of ['editing', 'overlay', 'modal', 'disabled']) {
    state[guard] = true; billingShortcut(event({ key: '/', ctrlKey: false }), doc); state[guard] = false;
  }
  assert.deepEqual(state.calls, ['search']);
});

test('version changes offer explicit reload, keep unfinished work and distinguish source drift', async t => {
  const elements = Object.fromEntries(['app-version', 'version-update', 'version-update-message', 'version-reload', 'version-later'].map(id => [id, { hidden: true, dataset: {} }]));
  const doc = new EventTarget(), win = new EventTarget();
  doc.getElementById = id => elements[id];
  let reloads = 0, checks = 0;
  win.location = { reload: () => reloads++ }; win.setInterval = () => 1; win.clearInterval = () => {};
  let current = { version: '2.0.0', previewMode: 'branch', commit: '1234567890', sourceHash: 'abcdef', instanceId: 'first', startedAt: 'today', restartRequired: false };
  const monitor = startVersionMonitor(doc, win, async (url, options) => {
    assert.equal(url, '/api/version'); assert.equal(options.cache, 'no-store'); checks++;
    return { ok: true, json: async () => ({ ...current }) };
  });
  t.after(() => monitor.stop());
  await setImmediate();
  assert.equal(elements['app-version'].textContent, 'Local preview · 1234567');
  assert.equal(elements['version-update'].hidden, true);
  // Simulate a server restart while an unsaved bill remains in the document.
  doc.unsavedBill = 'unchanged';
  current = { ...current, previewMode: 'main', commit: '9876543210', instanceId: 'second' };
  await monitor.check();
  assert.equal(elements['app-version'].textContent, 'Local preview · 1234567');
  assert.match(elements['app-version'].title, /Server commit: 9876543210/);
  assert.equal(elements['version-update'].hidden, false); assert.equal(reloads, 0); assert.equal(doc.unsavedBill, 'unchanged');
  elements['version-later'].onclick(); await monitor.check(); assert.equal(elements['version-update'].hidden, true);
  current.restartRequired = true; await monitor.check();
  assert.equal(elements['version-update'].hidden, false); assert.equal(elements['version-reload'].hidden, true);
  assert.match(elements['version-update-message'].textContent, /Restart with npm run preview/);
  current.restartRequired = false; current.instanceId = 'third'; await monitor.check();
  assert.equal(elements['version-reload'].hidden, false); assert.equal(reloads, 0);
  elements['version-reload'].onclick(); assert.equal(reloads, 1);
  monitor.stop(); const before = checks; await monitor.check(); assert.equal(checks, before);
});
