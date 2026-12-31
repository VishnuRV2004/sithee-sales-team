import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

test('Bill preparation shares unregistered customer accounts with Main records', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sithee-prep-accounts-'));
  process.env.SITHEE_DB = join(folder, 'test.db');
  const require = createRequire(import.meta.url);
  const db = require('../src/db');
  require('../src/seed').seedIfEmpty();
  const bills = require('../src/bills'), purchases = require('../src/purchases');
  const { isoDate, isoNow, makeGstin } = require('../src/util');
  const router = require('../src/routes').buildRouter();
  const main = { username: 'main', role: 'l1' }, prep = { username: 'prep', role: 'l2' };
  const owner = { username: 'owner', role: 'l3' }, today = isoDate();
  async function request(method, path, body = {}, user = prep) {
    const url = new URL(path, 'http://localhost');
    const match = router.match(method, url.pathname);
    assert.ok(match, path);
    let csv;
    const res = { writeHead() {}, end(value) { csv = value; } };
    const result = await match.route.handler({}, res, { user, params: match.params, query: Object.fromEntries(url.searchParams), body });
    return result?.body ? JSON.parse(JSON.stringify(result.body)) : csv;
  }
  const denied = (method, path, body = {}, status = 404, user = prep) =>
    assert.rejects(request(method, path, body, user), e => e.status === status);
  function customer(name, gstin = '', registered = 0) {
    return Number(db.run('INSERT INTO customers(name,gstin,is_registered,state_code,created_at) VALUES(?,?,?,?,?)',
      name, gstin, registered, '33', isoNow()).lastInsertRowid);
  }
  function sale(customerId, total, user = main) {
    const draft = bills.createBill({ customerId, invoiceDate: today, paymentTerms: '30 days', paymentPlan: { method: 'credit' },
      items: [{ description: 'Account test goods', hsn: '19023090', unit: 'PCS', qty: 1, rate: total / 1.12, gstRate: 12 }] }, user);
    return bills.addToSales(draft.id, {}, user);
  }
  const balance = async (id, user = prep) => (await request('GET', '/api/accounts', {}, user)).documents.find(d => d.id === id);
  function payment(partyId, billId, amount, extra = {}) {
    return { requestId: randomUUID(), type: 'customer', partyId: String(partyId), amount, date: today,
      method: 'Cash', reference: '', allocations: [{ billId, amount }], ...extra };
  }
  try {
    const buyer = customer('ACCOUNT-TEST Retail customer'), other = customer('ACCOUNT-TEST Second retailer');
    const noBills = customer('ACCOUNT-TEST New retailer');
    const registered = customer('ACCOUNT-TEST Registered customer', makeGstin('33', 'AAECS1234F'), 1);
    const flagOnly = customer('ACCOUNT-TEST Registered flag only', '', 1);
    const gstOnly = customer('ACCOUNT-TEST GSTIN without flag', makeGstin('33', 'AABCS1429P'), 0);
    const first = sale(buyer, 1000), second = sale(other, 500, prep);
    // Historical snapshot mismatches must not expose a GST bill under an unregistered master.
    const hidden = sale(buyer, 100), flagged = sale(buyer, 200), gst = sale(buyer, 300), snapshot = sale(buyer, 400);
    db.run('UPDATE bills SET customer_id=?,customer_name=?,customer_gstin=? WHERE id=?', registered, 'ACCOUNT-TEST Registered customer', makeGstin('33', 'AAECS1234F'), hidden.id);
    db.run('UPDATE bills SET customer_id=?,customer_name=? WHERE id=?', flagOnly, 'ACCOUNT-TEST Registered flag only', flagged.id);
    db.run('UPDATE bills SET customer_id=?,customer_name=? WHERE id=?', gstOnly, 'ACCOUNT-TEST GSTIN without flag', gst.id);
    db.run('UPDATE bills SET customer_gstin=? WHERE id=?', makeGstin('33', 'AAECS1234F'), snapshot.id);
    const supplier = purchases.saveSupplier({ name: 'ACCOUNT-TEST Supplier', state_code: '33' }, main);
    const product = db.get('SELECT id FROM products WHERE active=1 LIMIT 1');
    const purchase = purchases.save({ supplierId: supplier.id, invoiceNo: 'ACCOUNT-SUP-1', purchaseDate: today,
      items: [{ productId: product.id, qty: 2, rate: 10 }] }, main);
    purchases.receive(purchase.id, main);

    await t.test('workspace contains only unregistered masters and eligible posted bills from both workspaces', async () => {
      const data = await request('GET', '/api/accounts/workspace');
      assert.equal(data.customerOnly, true);
      for (const id of [buyer, other, noBills]) assert.ok(data.customers.parties.some(p => p.id === String(id)));
      for (const id of [registered, flagOnly, gstOnly]) assert.ok(!data.customers.parties.some(p => p.id === String(id)));
      for (const bill of [first, second]) assert.ok(data.customers.documents.some(d => d.id === bill.id));
      for (const bill of [hidden, flagged, gst, snapshot]) assert.ok(!data.customers.documents.some(d => d.id === bill.id));
      assert.deepEqual(data.suppliers.parties, []); assert.deepEqual(data.suppliers.documents, []);
      assert.deepEqual(data.expenses, []); assert.ok(!('customersActual' in data));
      const full = await request('GET', '/api/accounts/workspace', {}, main);
      assert.ok(full.customers.documents.some(d => d.id === hidden.id));
      assert.ok(full.suppliers.documents.some(d => d.id === purchase.id));
      const legacy = await request('GET', '/api/credit-accounts');
      assert.ok(!legacy.data.parties.some(p => p.id === String(registered)));
    });

    await t.test('statements and CSV exports enforce the same customer-only boundary', async () => {
      const statement = await request('GET', `/api/accounts/statement?id=${buyer}`);
      assert.ok(statement.documents.some(d => d.id === first.id));
      assert.ok(!statement.documents.some(d => d.id === snapshot.id));
      await denied('GET', `/api/accounts/statement?id=${registered}`);
      await denied('GET', `/api/accounts/export?id=${registered}`);
      for (const path of ['/api/accounts?type=supplier', '/api/accounts/statement?type=supplier&id='+supplier.id, '/api/accounts/export?type=supplier']) await denied('GET', path, {}, 403);
      const csv = await request('GET', '/api/accounts/export');
      assert.ok(String(csv).includes('ACCOUNT-TEST Retail customer'));
      for (const name of ['ACCOUNT-TEST Registered customer', 'ACCOUNT-TEST Registered flag only', 'ACCOUNT-TEST GSTIN without flag', 'ACCOUNT-TEST Supplier']) assert.ok(!String(csv).includes(name));
    });

    await t.test('a partial receipt updates the exact shared bill once, with an optional reference', async () => {
      const input = payment(buyer, first.id, 150);
      const response = await request('POST', '/api/accounts/payments', input);
      assert.equal(response.payment.actor, 'prep');
      assert.equal((await request('POST', '/api/accounts/payments', input)).payment.id, response.payment.id);
      for (const user of [main, prep]) {
        assert.equal((await balance(first.id, user)).outstanding, 850);
        assert.equal((await balance(first.id, user)).paid, 150);
      }
      const data = await request('GET', '/api/accounts/workspace');
      assert.equal(data.payments.filter(p => p.id === response.payment.id).length, 1);
      assert.equal((await request('GET', `/api/accounts/statement?id=${buyer}`)).closing, 850);
      await denied('POST', '/api/accounts/payments', payment(other, first.id, 1), 400);
      await denied('POST', '/api/accounts/payments', payment(buyer, first.id, 851), 409);
    });

    await t.test('split settlement preserves methods, closing date and receipt allocations', async () => {
      const { payment: receipt } = await request('POST', '/api/accounts/payments', payment(buyer, first.id, 850, {
        method: 'Split', parts: [{ method: 'Cash', amount: 200 }, { method: 'UPI', amount: 650 }]
      }));
      assert.deepEqual(receipt.parts.map(p => p.method), ['Cash', 'UPI']);
      assert.deepEqual(receipt.allocations, [{ billId: first.id, amount: 850 }]);
      for (const user of [main, prep]) {
        const d = await balance(first.id, user);
        assert.equal(d.outstanding, 0); assert.equal(d.closedDate, today);
      }
    });

    await t.test('pending cheques, clearance and reversal keep the shared balance consistent', async () => {
      const { payment: cheque } = await request('POST', '/api/accounts/payments', payment(other, second.id, 300, { method: 'Cheque' }));
      assert.equal((await balance(second.id)).outstanding, 500);
      assert.equal((await balance(second.id)).available, 200);
      await request('POST', `/api/accounts/payments/${cheque.id}/clear`, { date: today });
      assert.equal((await balance(second.id)).outstanding, 200);
      await request('POST', `/api/accounts/payments/${cheque.id}/reverse`, { reason: 'Cheque returned' });
      assert.equal((await balance(second.id, main)).outstanding, 500);
      await request('PUT', `/api/accounts/bills/customer/${second.id}/due-date`, { dueDate: today, reason: 'Agreed payment date' });
      assert.equal((await balance(second.id, main)).dueDate, today);
      await request('POST', '/api/accounts/credits', { type: 'customer', partyId: String(other), billId: second.id,
        amount: 10, date: today, reference: 'PREP-CN-1', reason: 'Goods returned' });
      assert.equal((await balance(second.id)).outstanding, 490);
    });

    await t.test('registered customers and historical GST snapshots reject every bill mutation', async () => {
      for (const [bill, partyId] of [[hidden, registered], [flagged, flagOnly], [gst, gstOnly], [snapshot, buyer]]) {
        await denied('POST', '/api/accounts/payments', payment(partyId, bill.id, 1));
        await denied('POST', `/api/accounts/receipts/${bill.id}`, { amount: 1 });
        await denied('POST', `/api/bills/${bill.id}/receipt`, { amount: 1 });
        await denied('PUT', `/api/accounts/due-date/${bill.id}`, { dueDate: today });
        await denied('PUT', `/api/accounts/bills/customer/${bill.id}/due-date`, { dueDate: today, reason: 'Test date' });
        await denied('POST', '/api/accounts/credits', { type: 'customer', partyId: String(partyId), billId: bill.id,
          amount: 1, date: today, reference: 'DENIED-1', reason: 'Test adjustment' });
      }
    });

    await t.test('payment IDs cannot bypass customer scope, including idempotent replays', async () => {
      const input = payment(registered, hidden.id, 1, { method: 'Cheque' });
      const { payment: registeredCheque } = await request('POST', '/api/accounts/payments', input, main);
      await denied('POST', '/api/accounts/payments', input);
      await denied('POST', `/api/accounts/payments/${registeredCheque.id}/clear`, { date: today });
      await denied('POST', `/api/accounts/payments/${registeredCheque.id}/reverse`, { reason: 'Test reversal' });
      const inputSupplier = { requestId: randomUUID(), type: 'supplier', partyId: String(supplier.id), amount: 1,
        date: today, method: 'Cheque', allocations: [{ billId: purchase.id, amount: 1 }] };
      const { payment: supplierCheque } = await request('POST', '/api/accounts/payments', inputSupplier, main);
      await denied('POST', '/api/accounts/payments', inputSupplier, 403);
      await denied('POST', `/api/accounts/payments/${supplierCheque.id}/clear`, { date: today }, 403);
      await denied('POST', `/api/accounts/payments/${supplierCheque.id}/reverse`, { reason: 'Test reversal' }, 403);
      const data = await request('GET', '/api/accounts/workspace');
      assert.ok(!data.payments.some(p => [supplierCheque.id, registeredCheque.id].includes(p.id)));
      assert.ok(data.payments.every(p => p.partyType === 'customer'));
      assert.equal(db.get('SELECT state FROM account_payments WHERE id=?', registeredCheque.id).state, 'pending');
      assert.equal(db.get('SELECT state FROM account_payments WHERE id=?', supplierCheque.id).state, 'pending');
    });

    await t.test('supplier, expenses and owner restrictions remain in place', async () => {
      await denied('POST', '/api/accounts/expenses', {}, 403);
      await denied('POST', '/api/accounts/expenses/unknown/cancel', {}, 403);
      await denied('PUT', `/api/accounts/bills/supplier/${purchase.id}/due-date`, { dueDate: today, reason: 'Test date' }, 403);
      await denied('POST', '/api/accounts/credits', { type: 'supplier', billId: purchase.id }, 403);
      await denied('POST', '/api/accounts/payments', payment(other, second.id, 1), 403, owner);
      const full = await request('GET', '/api/accounts/workspace', {}, owner);
      assert.ok(full.customers.parties.some(p => p.id === String(registered)));
    });

    await t.test('a customer becoming GST-registered also removes access to their saved payment history', async () => {
      const original = (await request('GET', '/api/accounts/workspace')).payments.find(p => p.partyId === String(other) && p.canReverse);
      assert.ok(original);
      db.run('UPDATE customers SET is_registered=1,gstin=? WHERE id=?', makeGstin('33', 'AAECS1234F'), other);
      const scoped = await request('GET', '/api/accounts/workspace');
      assert.ok(!scoped.customers.parties.some(p => p.id === String(other)));
      assert.ok(!scoped.payments.some(p => p.partyId === String(other)));
      await denied('POST', `/api/accounts/payments/${original.id}/reverse`, { reason: 'Stale account page' });
      assert.ok((await request('GET', '/api/accounts/workspace', {}, main)).payments.some(p => p.id === original.id));
    });
  } finally {
    db.db.close();
    await rm(folder, { recursive: true, force: true });
  }
});
