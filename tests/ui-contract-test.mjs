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
const { prefixSearch } = await load('../public/js/list-search.js');
const { startVersionMonitor } = await load('../public/js/app-version.js');
const billsView = await load('../public/js/views/bills.js');
const billingView = await load('../public/js/views/billing.js');
const accountsView = await load('../public/js/views/accounts.js');
const { accountsMarkupFor } = accountsView;

test('list searches match starts of words, multiple prefixes and punctuated bill numbers', () => {
  assert.equal(prefixSearch('MUR hot')('Demo Murugan Hotel'), true);
  assert.equal(prefixSearch('rugan')('Demo Murugan Hotel'), false);
  assert.equal(prefixSearch('sn2627-00')('SN2627-0022', 'Retail buyer'), true);
  assert.equal(prefixSearch('sithee 90')('Sithee Cup Noodles 90g'), true);
  assert.equal(prefixSearch('கா')('கார நூடுல்ஸ்'), true);
  assert.equal(prefixSearch('  ')('Any record'), true);
});

for (const role of ['l1', 'l2']) test(`${role} saves a draft, clears the desk, and resumes it only through History`, async t => {
  // Exercise the real view and delegated History handlers without writing live bills.
  const nodes = new Map();
  class Element extends EventTarget {
    value = ''; innerHTML = ''; textContent = ''; hidden = false; disabled = false; open = false;
    style = { setProperty() {} }; classList = { toggle() {} }; dataset = {};
    querySelector(selector) { if (selector === '[data-value-split]') return null; if (!nodes.has(selector)) nodes.set(selector, new Element()); return nodes.get(selector); }
    querySelectorAll(selector) { return selector === 'dialog[open]' ? [...nodes.values()].filter(node => node.open) : []; }
    setAttribute() {} removeAttribute() {} insertAdjacentHTML(_position, html) { this.innerHTML += html; }
    showModal() { this.open = true; } close() { this.open = false; }
    focus() {} select() {} remove() {} append() {} appendChild() {} closest() { return { offsetTop: 0 }; }
  }
  const root = new Element(), location = { hash: '#/new-bill' };
  const original = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
  Object.assign(globalThis, {
    location, window: { history: { replaceState(_state, _title, url) { location.hash = url; } } },
    document: { createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ width: 80 }) }), createElement: () => new Element(), getElementById: () => new Element(), body: new Element() }
  });
  t.after(() => Object.assign(globalThis, original));
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const customer = { id: 1, name: 'Draft customer', state_code: '33', gstin: '', is_registered: 0 };
  const product = { id: 1, name: 'Draft sample product', hsn: '19023090', unit: 'PCS', rate: 100, gst_rate: 12 };
  const meta = { customers: [customer], products: [product], states: { 33: 'Tamil Nadu' }, company: { stateCode: '33' }, thresholds: {}, gstMode: 'sandbox' };
  const records = new Map(), writes = [];
  let rejectSave = false, releaseSave;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === (role === 'l2' ? '/api/meta?scope=billing' : '/api/meta')) return Response.json(meta);
    if (url === '/api/bills?deleted=all') return Response.json({ bills: [...records.values()] });
    if (options.method === 'POST' || options.method === 'PUT') {
      writes.push({ url, body: JSON.parse(options.body) });
      if (releaseSave) await new Promise(resolve => { releaseSave = resolve; });
      if (rejectSave) return Response.json({ error: 'Draft save failed' }, { status: 500 });
      const body = JSON.parse(options.body), id = url === '/api/bills' ? 'DRAFT-1' : url.split('/').at(-1);
      const bill = { ...body, id, createdRole: role, createdBy: role === 'l1' ? 'main' : 'prep', status: 'preparing', customerName: customer.name, customerId: customer.id,
        placeOfSupply: '33', total: 112, subtotal: 100, taxable: 100, cgst: 6, sgst: 6, igst: 0, roundOff: 0,
        updatedAt: '2027-01-01T10:00:00Z', assessment: { ewbRequired: false, einvRequired: false }, canDelete: true };
      records.set(id, bill); return Response.json({ bill });
    }
    const bill = records.get(url.split('/').at(-1));
    assert.ok(bill, url); return Response.json({ bill, history: [] });
  });
  const ctx = { state: { user: { role } }, query: {}, refreshMeta: async () => {} };
  const element = selector => root.querySelector(selector);
  const addProduct = () => {
    element('#billing-customer').value = '1'; element('#billing-customer').onchange();
    element('#billing-product-search').value = 'Draft'; element('#billing-product-search').oninput();
    element('#billing-product-search').onkeydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  };
  const assertFresh = () => {
    assert.equal(location.hash, '#/new-bill');
    assert.equal(element('#billing-identity').innerHTML, '');
    assert.equal(element('#billing-customer').value, '');
    assert.equal(element('#billing-line-count').textContent, '(0)');
    assert.equal(element('#billing-notes').value, '');
    assert.equal(element('#billing-payment-status').textContent, 'Not selected');
  };
  await billingView.render(root, ctx);
  addProduct(); element('#billing-notes').value = 'Keep this saved note'; element('#billing-notes').oninput();
  releaseSave = true;
  const saving = element('#billing-save').onclick();
  await setImmediate();
  await element('#billing-save').onclick();
  assert.equal(writes.length, 1, 'A second click while saving must not create a duplicate');
  assert.equal(element('#billing-line-count').textContent, '(1)', 'Keep the bill until the save succeeds');
  const release = releaseSave; releaseSave = null; release(); await saving;
  assertFresh();
  assert.match(element('#billing-message').textContent, /Draft saved.*DRAFT-1/);
  assert.equal(records.get('DRAFT-1').notes, 'Keep this saved note');
  assert.equal(records.get('DRAFT-1').items.length, 1);
  await billingView.render(root, ctx); assertFresh();
  await element('#billing-recent').onclick();
  assert.match(element('[data-rows]').innerHTML, /data-action="edit" data-id="DRAFT-1">Resume<\/button>/);
  assertFresh();
  const button = { dataset: { action: 'edit', id: 'DRAFT-1' }, closest() { return this; } };
  await element('[data-rows]').onclick({ target: button });
  assert.equal(location.hash, '#/new-bill?id=DRAFT-1');
  assert.equal(element('#billing-line-count').textContent, '(1)');
  assert.equal(element('#billing-notes').value, 'Keep this saved note');
  await element('#billing-save').onclick(); assertFresh();
  assert.equal(writes.length, 1, 'Saving an unchanged resumed draft clears the desk without another write');
  await element('#billing-recent').onclick();
  await element('[data-rows]').onclick({ target: button });
  element('#billing-notes').value = 'Updated saved draft'; element('#billing-notes').oninput();
  await element('#billing-save').onclick(); assertFresh();
  assert.equal(writes.at(-1).url, '/api/bills/DRAFT-1', 'Resumed drafts update the same saved record');
  assert.equal(records.size, 1);
  addProduct(); rejectSave = true;
  await element('#billing-save').onclick();
  assert.equal(element('#billing-line-count').textContent, '(1)', 'A failed save must keep the entered bill');
  assert.match(element('#billing-message').textContent, /Draft save failed/);
  assert.equal(element('#billing-save').disabled, false);
});

test('Main records moves Save draft to the summary and removes only its entry footer', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ customers: [], products: [], company: {}, gstMode: 'sandbox' }));
  const rendered = {};
  for (const role of ['l1', 'l2']) {
    const captured = new Error('Markup captured');
    const root = { set innerHTML(html) { rendered[role] = html; throw captured; } };
    await assert.rejects(billingView.render(root, { state: { user: { role } }, query: {} }), error => error === captured);
  }
  assert.match(rendered.l1, /class="billing-desk billing-desk-main"/);
  assert.doesNotMatch(rendered.l1, /<footer class="billing-action-bar"|id="billing-print"/);
  assert.equal((rendered.l1.match(/id="billing-save"/g) || []).length, 1);
  const mainSummary = rendered.l1.match(/<aside class="billing-summary"[\s\S]*?<\/aside>/)[0];
  assert.match(mainSummary, /<div class="billing-section-head">[\s\S]*?<button class="btn btn-sm" id="billing-save" data-work>Save draft<\/button><\/div>/);
  assert.match(rendered.l1, /id="billing-preview-print"/);
  assert.match(rendered.l1, /id="billing-payment-open"/);
  assert.match(rendered.l2, /class="billing-desk"/);
  assert.doesNotMatch(rendered.l2.match(/<header[\s\S]*?<\/header>/)[0], /id="billing-save"/);
  const prepFooter = rendered.l2.match(/<footer class="billing-action-bar"[\s\S]*?<\/footer>/)[0];
  assert.deepEqual([...prepFooter.matchAll(/id="([^"]+)"/g)].map(match => match[1]), ['billing-print', 'billing-print-original', 'billing-regenerate', 'billing-discard', 'billing-save']);
  assert.equal((rendered.l2.match(/id="billing-save"/g) || []).length, 1);
});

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

test('Bill preparation accounts expose customer collections and payment history without supplier or expense tabs', async () => {
  const markup = accountsMarkupFor('l2');
  const tabs = [...markup.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g)].map(match => match[1]);
  assert.deepEqual(tabs, ['Overview', 'Receivables', 'Payments']);
  assert.equal(accountsMarkupFor('l1'), accountsMarkup);
  assert.equal(accountsMarkupFor('l3'), accountsMarkup);
  const app = await readFile(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const prepNav = app.match(/l2: \[([\s\S]*?)\n  \]/)[1];
  assert.match(prepNav, /label: "Accounts", icon: "bank", href: "#\/accounts"/);
  assert.match(app, /view: "accounts", title: "Accounts", roles: \["l1", "l2", "l3", "admin"\]/);
});

test('customer Accounts tabs and collection buttons retain their shared event handlers', async t => {
  const old = { document: globalThis.document, window: globalThis.window, location: globalThis.location, fetch: globalThis.fetch };
  const elements = new Map(), tabs = ['overview', 'customer', 'payments'].map(tab => ({ id: 'tab-'+tab, dataset: { tab } }));
  const win = new EventTarget(), doc = new EventTarget();
  function node(properties = {}) {
    return Object.assign({ innerHTML: '', value: '', checked: true, open: false, dataset: {}, attributes: {}, handlers: new Map(),
      classList: { toggle() {}, add() {}, remove() {} }, setAttribute(k,v) { this.attributes[k]=v; },
      getAttribute(k) { return this.attributes[k]; }, getBoundingClientRect: () => ({ width: 0 }),
      addEventListener(k,fn) { this.handlers.set(k,fn); }, contains: () => false, matches: () => false,
      closest(selector) { return selector==='label' ? node({querySelector:()=>node()}) : selector==='[data-tab]' && this.dataset.tab ? this : selector==='[data-act]' && this.dataset.act ? this : null; },
      focus() { doc.activeElement=this; }, remove() {}, prepend() {}, replaceChildren() {}, showModal() { this.open=true; }, close() { this.open=false; }
    }, properties);
  }
  tabs.forEach((tab,i) => { Object.assign(tab,node(tab)); elements.set('#'+tab.id,tab); });
  const find = selector => {
    if(selector==='[data-tab][tabindex="0"]') return tabs.find(tab=>tab.tabIndex===0);
    if(!elements.has(selector)) elements.set(selector,node());
    return elements.get(selector);
  };
  const container = node({ querySelector: find, querySelectorAll: selector => selector==='[data-tab]' ? tabs : [] });
  find('#modal').querySelector=find;
  Object.assign(doc, { hidden: false, activeElement: node(), createElement: tag => tag==='div'?container:node(), getElementById: id=>find('#'+id), querySelector: find });
  globalThis.document=doc; globalThis.window=win; globalThis.location={hash:'#/accounts'};
  const customers = { parties: [{ id:'1',name:'Retail buyer',phone:'',address:'',balance:100,documents:1 }],
    documents: [{ id:'B-1',partyId:'1',invoiceNo:'SN-1',date:'2026-12-31',total:100,paid:0,creditTotal:0,outstanding:100,pending:0,available:100,daysOverdue:0,items:[] }],
    totals:{paid:0,overdue:0},ageing:{} };
  globalThis.fetch=async()=>Response.json({today:'2026-12-31',customers,suppliers:{parties:[],documents:[]},payments:[],expenses:[]});
  const root={replaceChildren(el){el.isConnected=true;}};
  t.after(()=>{win.dispatchEvent(new Event('hashchange'));accountsView.closeDialogs();Object.assign(globalThis,old);});
  await accountsView.render(root,{state:{user:{role:'l2'}},query:{}});
  const click=container.handlers.get('click');
  assert.equal(typeof click,'function');
  try { click({target:tabs[1]}); } catch(error) { error.stack=error.stack.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'browser-module'); throw error; }
  assert.equal(tabs[1].attributes['aria-selected'],true);
  assert.match(find('#list').innerHTML,/Retail buyer/);
  try { click({target:node({dataset:{act:'receive'}})}); } catch(error) { error.stack=error.stack.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'browser-module'); throw error; }
  assert.equal(find('#modal').open,true);
  assert.match(find('#modal').innerHTML,/Receive money/);
  assert.match(find('#modal').innerHTML,/Save &amp; print/);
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
    { id: 'B-3', invoiceNo: 'SN-3', customerName: 'Retail buyer', status: 'posted', invoiceDate: '2026-12-31', total: 154392, ewbNo: '331234567891', ewbStatus: 'ACT', assessment: { einvRequired: false, ewbRequired: true } },
    { id: 'MAIN-DRAFT', customerName: 'Main draft buyer', createdRole: 'l1', status: 'preparing', invoiceDate: '2027-01-01', total: 112 },
    { id: 'PREP-DRAFT', draftInvoiceNo: 'Prep/QA-1', customerName: 'Preparation draft buyer', createdRole: 'l2', status: 'preparing', invoiceDate: '2027-01-01', total: 112 },
    { id: 'PREP-FINISHED', customerName: 'Preparation sale', createdRole: 'l2', status: 'posted', invoiceDate: '2027-01-01', total: 112, canReopen: true }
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
  for (const [role, ownDraft, otherDraft] of [['l1', 'MAIN-DRAFT', 'PREP-DRAFT'], ['l2', 'PREP-DRAFT', 'MAIN-DRAFT']]) {
    await billsView.render(root, { query: {}, state: { user: { role } } });
    const row = id => root.innerHTML.match(new RegExp('<tr data-id="' + id + '"[\\s\\S]*?</tr>'))[0];
    assert.match(row(ownDraft), new RegExp('href="#/new-bill\\?id=' + ownDraft + '">Resume</a>'));
    assert.doesNotMatch(row(otherDraft), />Resume<\/a>/);
    assert.match(row('PREP-DRAFT'), /Prep\/QA-1/);
    assert.doesNotMatch(row('B-3'), /Edit finished bill/);
    assert.equal(row('PREP-FINISHED').includes('Edit finished bill'), role === 'l2');
  }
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
    { ...fixture, id: 'posted', status: 'posted', canReopen: true },
    { ...fixture, id: 'locked', status: 'posted', canReopen: false }
  ] }));
  const view = await load('../public/js/views/preparation.js');
  const root = { innerHTML: '', querySelector: selector => selector === 'tbody' ? null : {} };
  await view.render(root, { state: { user: { role: 'l2' } } });
  const row = id => root.innerHTML.match(new RegExp('<tr[^>]+data-id="' + id + '"[\\s\\S]*?</tr>'))[0];
  assert.match(row('unpaid'), /href="#\/new-bill\?id=unpaid">Resume<\/a>/);
  assert.doesNotMatch(row('unpaid'), /data-prep-action/);
  assert.match(row('ready'), /<button[^>]+data-prep-action="approve">Approve<\/button>/);
  assert.match(row('ready'), /href="#\/new-bill\?id=ready">Resume<\/a>/);
  assert.match(row('approved'), /data-prep-action="post"\s*>Post sale/);
  assert.match(row('eway'), /data-prep-action="eway"/);
  assert.match(row('eway'), /data-prep-action="post" disabled/);
  assert.match(row('posted'), /View invoice/);
  assert.match(row('posted'), /data-prep-action="reopen">Edit finished bill/);
  assert.doesNotMatch(row('locked'), /Edit finished bill/);
  await view.render(root, { state: { user: { role: 'l1' } } });
  assert.doesNotMatch(root.innerHTML, /Edit finished bill/);
});

function shortcutFixture() {
  const state = { billing: true, overlay: false, modal: false, preview: false, entryPrint: true, editing: false, disabled: false, calls: [], prevented: 0 };
  const desk = { querySelector: selector => {
    if (selector.startsWith('dialog[')) return state.overlay;
    if (selector === '#billing-print-area') return { open: state.preview };
    if (selector === '#billing-print' && !state.entryPrint) return null;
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

test('Main records has no entry Print shortcut target, while its open preview still prints', () => {
  const { state, doc, event } = shortcutFixture();
  state.entryPrint = false;
  assert.doesNotThrow(() => billingShortcut(event(), doc));
  assert.deepEqual(state.calls, []);
  assert.equal(state.prevented, 1);
  state.preview = true;
  billingShortcut(event(), doc);
  assert.deepEqual(state.calls, ['#billing-preview-print']);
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
