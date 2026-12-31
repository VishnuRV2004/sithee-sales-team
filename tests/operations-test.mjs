import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import gst from '../src/util.js';

const overviewModule = await readFile(new URL('../public/js/operations-overview.js', import.meta.url), 'utf8');
const { accountOverview, activityPeriod, dueInWeek, previousActivityRange, purchaseMatches, purchaseOverview } = await import('data:text/javascript;base64,' + Buffer.from(overviewModule).toString('base64'));

test('account priorities use unpaid amounts and correct due-date boundaries without offsetting account credit', () => {
  const data = { parties: [{ id: 'a', name: 'A', balance: 90 }, { id: 'b', name: 'B', balance: -20 }], documents: [
    { id: 'old', outstanding: 10.10, dueDate: '2026-12-28' },
    { id: 'today', outstanding: 20.20, dueDate: '2026-12-29' },
    { id: 'week', outstanding: 30.30, dueDate: '2027-01-05' },
    { id: 'future', outstanding: 40, dueDate: '2027-01-06' },
    { id: 'none', outstanding: 5, dueDate: '' },
    { id: 'paid', outstanding: 0, dueDate: '2026-12-01' },
    { id: 'credit', outstanding: -20, dueDate: '2026-12-01' }
  ] };
  const original = structuredClone(data);
  const result = accountOverview(data, '2026-12-29');
  assert.deepEqual(result.groups, [
    { key: 'late', label: 'Overdue', count: 1, amount: 10.10 },
    { key: 'soon', label: 'Due in 7 days', count: 2, amount: 50.50 },
    { key: 'undated', label: 'No due date', count: 1, amount: 5 }
  ]);
  assert.equal(result.openCount, 5);
  assert.equal(result.settledCount, 1);
  assert.equal(result.activeAccounts, 1);
  assert.deepEqual(result.largest.map(party => party.id), ['a']);
  assert.deepEqual(data, original);
});

test('account overview lists recent confirmed customer receipts or supplier payments and handles empty accounts', () => {
  const customer = { id: 'sale', outstanding: 0, receipts: [
    { id: 'billing:sale:0', receipt_date: '2026-12-28', amount: 10, reference: 'Billing UPI' },
    { id: 5, receipt_date: '2026-12-29', amount: 20, reference: 'Bank-5' }
  ] };
  const supplier = { id: 'purchase', outstanding: 10, payments: [
    { id: 10, payment_date: '2026-12-29', amount: 50, reference: 'Bank-10' }
  ] };
  const result = accountOverview({ parties: [], documents: [customer, supplier] }, '2026-12-29');
  assert.deepEqual(result.payments.map(payment => payment.amount), [50, 20, 10]);
  assert.equal(result.payments[0].bill.id, 'purchase');
  const empty = accountOverview({ parties: [], documents: [] }, '2026-12-29');
  assert.deepEqual(empty.payments, []);
  assert.deepEqual(empty.largest, []);
  assert.ok(empty.groups.every(group => group.amount === 0 && group.count === 0));
});

test('purchase overview separates current balances from dated activity', () => {
  const today = '2026-11-11';
  const fixture = [
    { id: 'older', status: 'received', supplier_id: 1, supplier_name: 'One', purchase_date: '2026-10-01',
      due_date: '2026-10-15', total: 145.35, outstanding: 125.35, payments: [{ payment_date: '2026-11-10', amount: 20 }] },
    { id: 'today', status: 'received', supplier_id: 1, supplier_name: 'One', purchase_date: '2026-11-10',
      due_date: today, total: 71.65, outstanding: 41.65, payments: [{ payment_date: today, amount: 30 }] },
    { id: 'soon', status: 'received', supplier_id: 2, supplier_name: 'Two', purchase_date: today,
      due_date: '2026-11-18', total: 12.50, outstanding: 12.50, payments: [] },
    { id: 'no-date', status: 'received', supplier_id: 2, supplier_name: 'Two', purchase_date: '2026-10-01',
      due_date: '', total: 1.50, outstanding: 1.50, payments: [] },
    { id: 'paid', status: 'received', supplier_id: 2, supplier_name: 'Two', purchase_date: '2026-10-23',
      due_date: '2026-10-30', total: 40, outstanding: 0, payments: [{ payment_date: '2026-10-30', amount: 40 }] },
    { id: 'incoming', status: 'draft', purchase_date: today, invoice_no: 'B-100' },
    { id: 'missing', status: 'draft', purchase_date: '2026-11-10', invoice_no: '' },
    { id: 'closed', status: 'cancelled', purchase_date: today, invoice_no: 'B-200', total: 434 }
  ];
  const result = purchaseOverview(fixture, today, 'week');
  assert.equal(result.from, '2026-11-09');
  assert.equal(result.purchaseTotal, 84.15);
  assert.equal(result.paymentTotal, 50);
  assert.equal(result.outstanding, 181);
  assert.equal(result.overdueAmount, 125.35);
  assert.equal(result.missingBillCount, 1);
  assert.deepEqual(result.aging.map(group => group.amount), [54.15, 125.35, 0, 0, 1.50]);
  assert.deepEqual(result.unpaid.map(purchase => purchase.id), ['older', 'today', 'soon', 'no-date']);
  assert.deepEqual(result.dueSoon.map(purchase => purchase.id), ['today', 'soon']);
  assert.deepEqual(result.supplierBalances.map(supplier => supplier.amount), [167, 14]);
  assert.deepEqual(fixture.filter(p => purchaseMatches(p, 'ready', today)).map(p => p.id), ['incoming']);
  assert.deepEqual(fixture.filter(p => purchaseMatches(p, 'missing-bill', today)).map(p => p.id), ['missing']);
  const shortPeriod = purchaseOverview(fixture, today, 'today');
  assert.equal(shortPeriod.paymentTotal, 30);
  assert.equal(shortPeriod.outstanding, result.outstanding);
});

test('overview date shortcuts handle boundary days and exclude received deliveries', () => {
  const today = '2026-01-03';
  assert.deepEqual(activityPeriod(today, 'year'), { period: 'year', from: '2026-01-01', to: today });
  assert.equal(activityPeriod('2026-12-29', 'year').from, '2026-01-01');
  assert.deepEqual(previousActivityRange('2026-01-01', today), { from: '2025-12-29', to: '2025-12-31' });
  assert.deepEqual(previousActivityRange(today, today), { from: '2026-01-02', to: '2026-01-02' });
  assert.equal(previousActivityRange('', today), null);
  assert.equal(previousActivityRange(today, '2026-01-02'), null);
  assert.ok(dueInWeek(today, today) && dueInWeek('2026-01-10', today));
  assert.ok(!dueInWeek('', today) && !dueInWeek('2026-01-11', today));
  const draft = { status: 'draft', purchase_date: '2025-12-27' };
  assert.ok(purchaseMatches(draft, 'waiting-week', today));
  assert.equal(purchaseMatches({ ...draft, purchase_date: '2025-12-28' }, 'waiting-week', today), false);
  assert.equal(purchaseMatches({ ...draft, status: 'received' }, 'waiting-week', today), false);
});

test('product code migration preserves existing products and can run again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sithee-barcode-migration-'));
  const dbPath = join(dir, 'legacy.db');
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT, hsn TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'PCS', rate REAL NOT NULL, gst_rate REAL NOT NULL, active INTEGER NOT NULL DEFAULT 1);
      INSERT INTO products VALUES(1,'Existing product','Keep this description','1902','PCS',25,12,1)`);
    legacy.close();
    for (let attempt = 0; attempt < 2; attempt++) {
      const migration = spawn(process.execPath, ['-e', "require('./src/db').db.close()"], { cwd: new URL('../', import.meta.url), windowsHide: true,
        env: { ...process.env, SITHEE_DB: dbPath }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      migration.stderr.on('data', chunk => { output += chunk; });
      const [code] = await once(migration, 'exit');
      assert.equal(code, 0, output);
    }
    const saved = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = saved.prepare('SELECT * FROM products WHERE id=1').get();
      assert.equal(row.name, 'Existing product');
      assert.equal(row.description, 'Keep this description');
      assert.equal(row.rate, 25);
      assert.equal(row.barcode, null);
      assert.equal(row.item_code, null);
      assert.equal(saved.prepare('SELECT COUNT(*) AS count FROM products').get().count, 1);
    } finally { saved.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('operations: purchases, stock, sales, accounts, reports and persistence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sithee-operations-'));
  const dbPath = join(dir, 'test.db');
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  let server, cookie = '', output = '';
  const request = async (path, method = 'GET', body, expected = 200) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    assert.equal(r.status, expected, typeof data === 'string' ? data : JSON.stringify(data));
    return data;
  };
  const start = async () => {
    server = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), windowsHide: true,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', SITHEE_DB: dbPath }, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', c => { output += c; }); server.stderr.on('data', c => { output += c; });
    for (let i = 0; i < 150; i++) { try { await request('/api/health'); return; } catch { if (server.exitCode !== null) throw new Error(output); await new Promise(r => setTimeout(r, 50)); } }
    throw new Error(output);
  };
  const stop = async () => { if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; } };
  const login = user => request('/api/auth/login', 'POST', { username: user, password: user + '123' });
  const stock = async id => (await request('/api/inventory')).products.find(p => p.id === id);
  const approve = async bill => { await request(`/api/bills/${bill.id}/submit`, 'POST'); await request(`/api/bills/${bill.id}/approve`, 'POST', {}); };
  let product, other, barcodeProduct, supplier, purchase, sale, customer, today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  try {
    await start();
    await t.test('permissions protect every financial mutation', async () => {
      await request('/api/inventory', 'GET', undefined, 401);
      await request('/api/inventory/activity', 'GET', undefined, 401);
      await login('prep');
      await request('/api/inventory');
      await request('/api/inventory/activity');
      for (const path of ['/api/purchases', '/api/accounts?type=supplier', '/api/reports/operations']) await request(path, 'GET', undefined, 403);
      await request('/api/accounts'); await request('/api/accounts/workspace');
      for (const path of ['/api/inventory/products', '/api/suppliers', '/api/accounts/expenses']) await request(path, 'POST', {}, 403);
      await login('owner'); await request('/api/accounts'); await request('/api/purchases');
      await request('/api/purchases', 'POST', {}, 403);
      for (const path of ['/api/accounts/payments', '/api/accounts/payments/unknown/clear', '/api/accounts/payments/unknown/reverse', '/api/accounts/expenses', '/api/accounts/expenses/unknown/cancel', '/api/accounts/credits']) await request(path, 'POST', {}, 403);
      await request('/api/accounts/bills/customer/unknown/due-date', 'PUT', {}, 403);
      await request('/api/accounts/workspace');
      await login('main');
    });
    await t.test('product, supplier and numeric validation', async () => {
      await request('/api/inventory/products', 'POST', { name: 'Invalid', hsn: '1902', unit: 'PCS', rate: -1, gst_rate: 12 }, 400);
      product = (await request('/api/inventory/products', 'POST', { name: 'Operations test noodles', hsn: '19023090', unit: 'PCS', rate: 50, gst_rate: 12 }, 201)).product;
      other = (await request('/api/inventory/products', 'POST', { name: 'Operations test empty product', hsn: '19023090', unit: 'PCS', rate: 25, gst_rate: 12 }, 201)).product;
      supplier = (await request('/api/suppliers', 'POST', { name: 'Operations supplier', state_code: '33' }, 201)).supplier;
      await request('/api/suppliers', 'POST', { name: supplier.name, state_code: '33' }, 409);
      await request('/api/suppliers', 'POST', { name: 'Invalid GST supplier', gstin: 'bad' }, 400);
      for (const quantity of [null, -1, 'Infinity', 0]) await request(`/api/inventory/${product.id}/adjust`, 'POST', { quantity, unitCost: 10, reason: 'Opening count', mode: 'opening' }, 400);
      await request(`/api/inventory/${product.id}/adjust`, 'POST', { quantity: 5, unitCost: 10, reason: 'Opening physical count', mode: 'opening' }, 201);
      await request(`/api/inventory/${product.id}/adjust`, 'POST', { quantity: 5, unitCost: 10, reason: 'Duplicate opening count', mode: 'opening' }, 409);
      assert.equal((await stock(product.id)).quantity, 5);
      await request(`/api/products/${product.id}`, 'PUT', { ...product, rate: -1 }, 400);
      await request(`/api/products/${product.id}`, 'PUT', { ...product, unit: 'BOX' }, 409);
      await request(`/api/products/${product.id}`, 'PUT', { ...product, description: 'Product edit checked' });
      await request(`/api/inventory/${other.id}/settings`, 'PUT', { reorderLevel: 2 });
      assert.equal((await stock(other.id)).low_stock, true);
    });
    await t.test('product creation includes optional opening stock and warning in one save', async () => {
      const base = { name: 'New catalog product', description: 'Created with an opening count', hsn: '19023090', unit: 'PCS', rate: 0, gst_rate: 0 };
      const created = (await request('/api/inventory/products', 'POST', { ...base, openingStock: 12.125, unitCost: 8, reorderLevel: 15 }, 201)).product;
      const saved = await stock(created.id);
      assert.equal(saved.quantity, 12.125);
      assert.equal(saved.average_cost, 8);
      assert.equal(saved.stock_value, 97);
      assert.equal(saved.reorder_level, 15);
      assert.equal(saved.low_stock, true);
      assert.equal(saved.description, base.description);
      assert.equal(saved.rate, 0);
      assert.equal(saved.gst_rate, 0);
      const entries = (await request('/api/inventory/movements?productId=' + created.id)).movements;
      assert.equal(entries.length, 1);
      assert.equal(entries[0].kind, 'opening');
      assert.equal(entries[0].balance, 12.125);
      for (const [index, openingStock] of ['', 0].entries()) {
        const uncounted = (await request('/api/inventory/products', 'POST', { ...base, name: `Uncounted catalog product ${index}`, openingStock }, 201)).product;
        assert.equal((await stock(uncounted.id)).tracked, 0);
        assert.equal((await request('/api/inventory/movements?productId=' + uncounted.id)).movements.length, 0);
      }
      const before = (await request('/api/inventory')).products.length;
      for (const invalid of [
        { openingStock: -1 }, { openingStock: 'bad' }, { openingStock: 1000001 }, { openingStock: 0.0001 },
        { openingStock: 1 }, { openingStock: 1, unitCost: -1 }, { openingStock: 1, unitCost: 2, reorderLevel: -1 },
        { openingStock: 1, unitCost: 2, reorderLevel: 0.0001 }, { openingStock: 0, reorderLevel: 5 }
      ]) await request('/api/inventory/products', 'POST', { ...base, name: 'Invalid opening product', ...invalid }, 400);
      await request('/api/inventory/products', 'POST', { ...base, openingStock: 1, unitCost: 2 }, 409);
      assert.equal((await request('/api/inventory')).products.length, before);
      assert.equal((await stock(created.id)).quantity, 12.125);
    });
    await t.test('optional barcodes and item codes remain distinct, unique and editable', async () => {
      const base = { name: 'Barcode product', hsn: '1902', unit: 'PCS', rate: 20, gst_rate: 12 };
      barcodeProduct = (await request('/api/inventory/products', 'POST', { ...base, barcode: ' 0012345678905 ', item_code: ' 000NDL-01 ' }, 201)).product;
      assert.equal(barcodeProduct.barcode, '0012345678905');
      assert.equal(barcodeProduct.item_code, '000NDL-01');
      assert.equal((await stock(barcodeProduct.id)).barcode, '0012345678905');
      const blank = (await request('/api/inventory/products', 'POST', { ...base, name: 'Blank barcode product', barcode: '  ' }, 201)).product;
      assert.equal(blank.barcode, null);
      assert.equal(blank.item_code, null);
      await request('/api/inventory/products', 'POST', { ...base, name: 'Duplicate barcode product', barcode: '0012345678905' }, 409);
      await request(`/api/products/${blank.id}`, 'PUT', { ...blank, barcode: '0012345678905' }, 409);
      await request('/api/inventory/products', 'POST', { ...base, name: 'Duplicate item code', item_code: '000ndl-01' }, 409);
      await request(`/api/products/${blank.id}`, 'PUT', { ...blank, item_code: '000ndl-01' }, 409);
      for (const barcode of ['x'.repeat(65), 'bad\nbarcode']) {
        await request('/api/inventory/products', 'POST', { ...base, name: 'Invalid barcode product', barcode }, 400);
        await request(`/api/products/${blank.id}`, 'PUT', { ...blank, barcode }, 400);
        await request('/api/inventory/products', 'POST', { ...base, name: 'Invalid item code', item_code: barcode }, 400);
        await request(`/api/products/${blank.id}`, 'PUT', { ...blank, item_code: barcode }, 400);
      }
      const edited = (await request(`/api/products/${barcodeProduct.id}`, 'PUT', { ...barcodeProduct, barcode: 'SITHEE-001', item_code: 'NDL-002' })).product;
      assert.equal(edited.barcode, 'SITHEE-001');
      assert.equal(edited.item_code, 'NDL-002');
      const { barcode, item_code, ...legacyEdit } = edited;
      const legacySaved = (await request(`/api/products/${edited.id}`, 'PUT', legacyEdit)).product;
      assert.equal(legacySaved.barcode, 'SITHEE-001');
      assert.equal(legacySaved.item_code, 'NDL-002');
      assert.equal((await request(`/api/products/${blank.id}`, 'PUT', { ...blank, barcode: '0012345678905' })).product.barcode, '0012345678905');
      assert.equal((await request(`/api/products/${blank.id}`, 'PUT', { ...blank, barcode: '0012345678905', item_code: '000ndl-01' })).product.item_code, '000ndl-01');
      const cleared = (await request(`/api/products/${blank.id}`, 'PUT', { ...blank, barcode: '', item_code: '' })).product;
      assert.equal(cleared.barcode, null);
      assert.equal(cleared.item_code, null);
      assert.equal((await request('/api/products')).products.find(p => p.id === barcodeProduct.id).barcode, 'SITHEE-001');
    });
    await t.test('stock changes accept blank or short reasons and retain movement descriptions', async () => {
      const created = (await request('/api/inventory/products', 'POST', { name: 'Optional reason product', hsn: '1902', unit: 'PCS', rate: 20, gst_rate: 12 }, 201)).product;
      await request(`/api/inventory/${created.id}/adjust`, 'POST', { mode: 'opening', quantity: 10, unitCost: 8 }, 201);
      await request(`/api/inventory/${created.id}/adjust`, 'POST', { mode: 'add', quantity: 5, unitCost: 8, reason: '' }, 201);
      await request(`/api/inventory/${created.id}/adjust`, 'POST', { mode: 'remove', quantity: 3, reason: '  ' }, 201);
      await request(`/api/inventory/${created.id}/adjust`, 'POST', { mode: 'remove', quantity: 1, reason: 'QA' }, 201);
      await request(`/api/inventory/${created.id}/adjust`, 'POST', { mode: 'remove', quantity: 1, reason: 'x'.repeat(301) }, 400);
      assert.equal((await stock(created.id)).quantity, 11);
      const movements = (await request('/api/inventory/movements?productId=' + created.id)).movements;
      assert.deepEqual(movements.map(m => m.reason), ['QA', 'Stock removed', 'Stock added', 'Opening stock']);
    });
    await t.test('failed opening stock rolls back the product and its audit event', async () => {
      const fixtureDb = new DatabaseSync(dbPath);
      try {
        fixtureDb.exec(`CREATE TRIGGER reject_preview_opening BEFORE INSERT ON inventory_accounts
          WHEN (SELECT name FROM products WHERE id=NEW.product_id)='Rollback opening product'
          BEGIN SELECT RAISE(ABORT, 'Opening stock write failed'); END`);
        const before = fixtureDb.prepare('SELECT COUNT(*) AS count FROM audit').get().count;
        await request('/api/inventory/products', 'POST', { name: 'Rollback opening product', hsn: '1902', unit: 'PCS', rate: 10, gst_rate: 12, openingStock: 5, unitCost: 8 }, 500);
        assert.equal(fixtureDb.prepare('SELECT id FROM products WHERE name=?').get('Rollback opening product'), undefined);
        assert.equal(fixtureDb.prepare('SELECT COUNT(*) AS count FROM audit').get().count, before);
      } finally {
        fixtureDb.exec('DROP TRIGGER IF EXISTS reject_preview_opening');
        fixtureDb.close();
      }
    });
    await t.test('drafts do not affect stock; receipt is atomic and unique', async () => {
      const input = { supplierId: supplier.id, invoiceNo: 'SUP-100', purchaseDate: today, dueDate: today, items: [{ productId: product.id, qty: 10, rate: 20 }] };
      await request('/api/purchases', 'POST', { ...input, purchaseDate: '2026-02-30' }, 400);
      await request('/api/purchases', 'POST', { ...input, items: [input.items[0], input.items[0]] }, 400);
      purchase = (await request('/api/purchases', 'POST', input, 201)).purchase;
      assert.equal(purchase.total, 224); assert.equal(purchase.cgst, 12); assert.equal(purchase.igst, 0);
      assert.equal(purchase.items[0].productId, product.id);
      assert.equal((await stock(product.id)).quantity, 5);
      await request(`/api/purchases/${purchase.id}/receive`, 'POST', {}, 201);
      assert.equal((await stock(product.id)).quantity, 15);
      assert.ok(Math.abs((await stock(product.id)).average_cost - 250 / 15) < 0.000001);
      await request(`/api/purchases/${purchase.id}/receive`, 'POST', {}, 409);
      await request(`/api/purchases/${purchase.id}`, 'PUT', input, 409);
      await request(`/api/purchases/${purchase.id}/cancel`, 'POST', {}, 409);
      const countBeforeDuplicate = (await request('/api/purchases')).purchases.length;
      const conflict = await request('/api/purchases', 'POST', { ...input, invoiceNo: '  sup-100  ' }, 409);
      assert.match(conflict.error, /bill number is already in use/i);
      assert.equal((await request('/api/purchases')).purchases.length, countBeforeDuplicate);

      const draft = (await request('/api/purchases', 'POST', { ...input, invoiceNo: 'SUP-101' }, 201)).purchase;
      await request('/api/purchases', 'POST', { ...input, invoiceNo: 'sup-101' }, 409);
      await request(`/api/purchases/${draft.id}`, 'PUT', { ...input, invoiceNo: '  sup-101  ' });
      await request(`/api/purchases/${draft.id}`, 'PUT', { ...input, invoiceNo: 'SUP-100' }, 409);
      assert.equal((await request(`/api/purchases/${draft.id}`)).purchase.invoice_no, 'sup-101');
      await request(`/api/purchases/${draft.id}/cancel`, 'POST', {}, 201);
      const replacement = (await request('/api/purchases', 'POST', { ...input, invoiceNo: 'SUP-101' }, 201)).purchase;
      await request(`/api/purchases/${replacement.id}/cancel`, 'POST', {}, 201);

      const secondSupplier = (await request('/api/suppliers', 'POST', { name: 'Second operations supplier', state_code: '33' }, 201)).supplier;
      const sameNumber = (await request('/api/purchases', 'POST', { ...input, supplierId: secondSupplier.id }, 201)).purchase;
      await request(`/api/purchases/${sameNumber.id}/cancel`, 'POST', {}, 201);

      const legacyDraft = (await request('/api/purchases', 'POST', { ...input, invoiceNo: '' }, 201)).purchase;
      const fixtureDb = new DatabaseSync(dbPath);
      try {
        fixtureDb.prepare('UPDATE purchases SET invoice_no=? WHERE id=?').run('sup-100', legacyDraft.id);
      } finally { fixtureDb.close(); }
      await request(`/api/purchases/${legacyDraft.id}/receive`, 'POST', {}, 409);
      await request(`/api/purchases/${legacyDraft.id}/cancel`, 'POST', {}, 201);
      assert.equal((await stock(product.id)).quantity, 15);
    });
    await t.test('supplier payments, credits, duplicates and account statement reconcile', async () => {
      await request(`/api/purchases/${purchase.id}/payments`, 'POST', { amount: 100, paymentDate: today, reference: 'BANK-100' }, 201);
      await request(`/api/purchases/${purchase.id}/payments`, 'POST', { amount: 100, paymentDate: today, reference: 'BANK-100' }, 409);
      await request(`/api/purchases/${purchase.id}/credits`, 'POST', { amount: 24, creditDate: today, reference: 'SCN-100', reason: 'Supplier price correction' }, 201);
      await request(`/api/purchases/${purchase.id}/payments`, 'POST', { amount: 101, paymentDate: today, reference: 'OVERPAY' }, 400);
      const p = (await request(`/api/purchases/${purchase.id}/payments`, 'POST', { amount: 100, paymentDate: today, reference: 'BANK-101' }, 201)).purchase;
      assert.equal(p.outstanding, 0); assert.equal(p.paid, 200); assert.equal(p.creditTotal, 24);
      const statement = await request(`/api/accounts/statement?type=supplier&id=${supplier.id}`);
      assert.equal(statement.closing, 0); assert.equal(statement.entries.length, 4);
      assert.equal((await stock(product.id)).quantity, 15);
    });
    await t.test('interstate purchases use the state code from the supplier GSTIN', async () => {
      const { states } = await request('/api/meta');
      const expected = { '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu' };
      for (const [code, name] of Object.entries(expected)) assert.equal(states[code], name);
      const gstin = gst.makeGstin('29', 'AAECS1234F');
      const s = (await request('/api/suppliers', 'POST', { name: 'Interstate supplier', gstin, state_code: '33' }, 201)).supplier;
      assert.equal(s.state_code, '29');
      const p = (await request('/api/purchases', 'POST', { supplierId: s.id, invoiceNo: 'KA-100', purchaseDate: today, items: [{ productId: other.id, qty: 2, rate: 30 }] }, 201)).purchase;
      assert.equal(p.cgst, 0); assert.equal(p.sgst, 0); assert.equal(p.igst, 7.2); assert.equal(p.total, 67);
      await request(`/api/purchases/${p.id}/receive`, 'POST', {}, 201);
      assert.equal((await stock(other.id)).quantity, 2);
    });
    await t.test('GST-inclusive purchase prices survive draft edits and retain the before-tax stock cost', async () => {
      const p = { supplierId: supplier.id, purchaseDate: today, items: [{ productId: product.id, qty: 3, rate: 112, inclusiveRate: 112 }] };
      const draft = (await request('/api/purchases', 'POST', p, 201)).purchase;
      const edited = (await request(`/api/purchases/${draft.id}`, 'PUT', { ...p, invoiceNo: 'INCLUSIVE-DRAFT' })).purchase;
      assert.equal(edited.items[0].inclusiveRate, 112);
      assert.equal(edited.items[0].rate, 112 / (1 + edited.items[0].gstRate / 100));
      assert.equal(edited.total, 336);
      await request(`/api/purchases/${draft.id}/cancel`, 'POST', {}, 201);
    });
    await t.test('posted sales deduct identified products exactly once', async () => {
      customer = (await request('/api/customers', 'POST', { name: 'Operations customer', state_code: '33', billing_address: 'Test address', city: 'Erode', pin: '638001' }, 201)).customer;
      const line = (p, qty) => ({ productId: p.id, description: p.name, hsn: p.hsn, unit: p.unit, qty, rate: p.rate, gstRate: p.gst_rate });
      sale = (await request('/api/bills', 'POST', { customerId: customer.id, invoiceDate: today, items: [line(product, 4)] }, 201)).bill;
      assert.equal(sale.items[0].productId, product.id);
      await approve(sale); await request(`/api/bills/${sale.id}/post`, 'POST');
      assert.equal((await stock(product.id)).quantity, 11);
      await request(`/api/bills/${sale.id}/post`, 'POST', {}, 400);
      assert.equal((await stock(product.id)).quantity, 11);
      const movements = (await request('/api/inventory/movements?productId=' + product.id)).movements;
      assert.equal(movements.filter(m => m.kind === 'sale').length, 1);
      const precise = (await request('/api/bills', 'POST', { customerId: customer.id, items: [line(product, 0.0001)] }, 201)).bill;
      await approve(precise);
      await request(`/api/bills/${precise.id}/post`, 'POST', {}, 400);
      assert.equal((await stock(product.id)).quantity, 11);
    });
    await t.test('sales beyond stock post and leave a negative balance that later receipts settle', async () => {
      const buyer = (await request('/api/customers', 'POST', { name: 'Oversold customer', state_code: '33', billing_address: 'Test address', city: 'Erode', pin: '638001' }, 201)).customer;
      const item = { productId: other.id, description: other.name, hsn: other.hsn, unit: other.unit, qty: 5, rate: other.rate, gstRate: other.gst_rate };
      const oversold = (await request('/api/bills', 'POST', { customerId: buyer.id, items: [item] }, 201)).bill;
      await approve(oversold); await request(`/api/bills/${oversold.id}/post`, 'POST');
      assert.equal((await request(`/api/bills/${oversold.id}`)).bill.status, 'posted');
      const short = await stock(other.id);
      assert.equal(short.quantity, -3); assert.equal(short.low_stock, true); assert.equal(short.average_cost, 30);

      // Counting mistakes are still caught: only a sale may take stock below zero.
      await request(`/api/inventory/${other.id}/adjust`, 'POST', { mode: 'remove', quantity: 1 }, 409);

      await request(`/api/inventory/${other.id}/adjust`, 'POST', { mode: 'add', quantity: 1, unitCost: 40 }, 201);
      assert.equal((await stock(other.id)).quantity, -2);
      await request(`/api/inventory/${other.id}/adjust`, 'POST', { mode: 'add', quantity: 10, unitCost: 50 }, 201);
      const settled = await stock(other.id);
      assert.equal(settled.quantity, 8); assert.equal(settled.average_cost, 50);
    });
    await t.test('receipts, due dates and customer credit notes update credit accounts', async () => {
      const r = await request(`/api/accounts/receipts/${sale.id}`, 'POST', { amount: 100, receiptDate: today, reference: 'CUSTOMER-BANK-1' }, 201);
      assert.equal(r.invoice.outstanding, 124);
      await request(`/api/accounts/receipts/${sale.id}`, 'POST', { amount: 100, receiptDate: today, reference: 'CUSTOMER-BANK-1' }, 409);
      await request(`/api/accounts/receipts/${sale.id}`, 'POST', { amount: 125, receiptDate: today, reference: 'OVER-RECEIPT' }, 400);
      const { creditNote } = await request(`/api/bills/${sale.id}/credit-note`, 'POST', { amount: 24, reason: 'Customer agreed credit' }, 201);
      await request(`/api/accounts/due-date/${sale.id}`, 'PUT', { dueDate: today });
      const [from, to] = [today, creditNote.createdAt.slice(0, 10)].sort();
      const statement = await request(`/api/accounts/statement?type=customer&id=${customer.id}&from=${from}&to=${to}`);
      assert.equal(statement.opening, 0); assert.equal(statement.closing, 100); assert.equal(statement.entries.length, 3);
      assert.equal(statement.documents[0].outstanding, 100); assert.equal(statement.documents[0].dueDate, today);
      assert.equal((await request('/api/reports/outstanding')).invoices.find(b => b.id === sale.id).outstanding, 100);
      assert.equal((await stock(product.id)).quantity, 11);
      const next = new Date(to); next.setUTCDate(next.getUTCDate() + 1);
      const filtered = await request(`/api/accounts/statement?type=customer&id=${customer.id}&from=${next.toISOString().slice(0, 10)}`);
      assert.equal(filtered.opening, 100); assert.equal(filtered.closing, 100); assert.equal(filtered.entries.length, 0);
    });
    await t.test('reports, exports and audit reconcile the new transactions', async () => {
      const report = await request(`/api/reports/operations?from=${today}&to=${today}`);
      assert.equal(report.summary.purchaseTotal, 291);
      assert.equal(report.summary.receipts, 100); assert.equal(report.summary.payments, 200);
      assert.ok(report.salesProducts.some(p => p.name === product.name && p.quantity === 4));
      const filteredStock = await request('/api/reports/operations?productId=' + product.id);
      assert.ok(filteredStock.movements.every(m => m.product_id === product.id));
      const stockActivity = await request(`/api/inventory/activity?from=${today}&to=${today}`);
      assert.deepEqual(stockActivity.counts, [{
        day: today,
        inbound: report.movements.filter(move => move.quantity > 0).length,
        outbound: report.movements.filter(move => move.quantity < 0).length
      }]);
      assert.deepEqual(stockActivity.recent, report.movements.slice(0, 5));
      const noActivity = await request('/api/inventory/activity?from=2000-01-01&to=2000-01-01');
      assert.deepEqual(noActivity.counts, []);
      assert.deepEqual(noActivity.recent, []);
      await request('/api/reports/operations?from=2026-12-31&to=2026-01-01', 'GET', undefined, 400);
      for (const type of ['summary', 'inventory', 'movements', 'purchases', 'sales']) assert.match(await request('/api/reports/operations/export?type=' + type), /,/);
      assert.match(await request(`/api/accounts/export?type=customer&id=${customer.id}`), /CUSTOMER-BANK-1/);
      const audit = (await request('/api/audit?limit=200')).audit;
      assert.ok(audit.some(a => a.action === 'Customer receipt recorded'));
      assert.ok(audit.some(a => a.action === 'Purchase received'));
    });
    await t.test('balances and inventory survive a restart', async () => {
      await stop(); await start();
      assert.equal((await stock(product.id)).quantity, 11);
      assert.equal((await stock(barcodeProduct.id)).barcode, 'SITHEE-001');
      assert.equal((await stock(barcodeProduct.id)).item_code, 'NDL-002');
      assert.equal((await request(`/api/accounts/statement?type=customer&id=${customer.id}`)).closing, 100);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements WHERE product_id=? AND kind=?').get(product.id, 'sale').count, 1);
      db.close();
    });
    await t.test('GST-inclusive product prices persist and saved bills keep their price snapshot', async () => {
      const base = { name: 'GST-inclusive catalog product', hsn: '19023090', unit: 'PCS', rate: 99.99, gst_rate: 18, priceIncludesGst: true };
      const { product: item } = await request('/api/inventory/products', 'POST', base, 201);
      assert.equal((await stock(item.id)).inclusive_rate, 99.99);
      assert.equal(item.rate, 99.99 / 1.18);
      const line = { productId: item.id, description: item.name, hsn: item.hsn, unit: item.unit,
        qty: 120, gstRate: item.gst_rate, rate: item.rate, inclusiveRate: item.inclusive_rate };
      const { bill } = await request('/api/bills', 'POST', { customerId: customer.id, items: [line] }, 201);
      assert.equal(bill.items[0].amount, 11998.80);
      assert.equal(bill.total, 11999);
      await request('/api/bills', 'POST', { customerId: customer.id, items: [{ ...line, inclusiveRate: -1 }] }, 400);
      const { product: updated } = await request('/api/products/' + item.id, 'PUT', { ...base, rate: 110 });
      assert.equal(updated.inclusive_rate, 110);
      const { bill: reloaded } = await request('/api/bills/' + bill.id);
      assert.equal(reloaded.items[0].inclusiveRate, 99.99);
      assert.equal(reloaded.total, bill.total);
      const { product: exclusive } = await request('/api/products/' + item.id, 'PUT', { ...base, rate: 100, priceIncludesGst: false });
      assert.equal(exclusive.inclusive_rate, null);
      assert.equal(exclusive.rate, 100);
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
