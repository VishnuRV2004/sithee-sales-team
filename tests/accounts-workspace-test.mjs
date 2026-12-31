import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

test('persisted account payments, bill allocations, clearance and expenses', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sithee-accounts-'));
  process.env.SITHEE_DB = join(folder, 'test.db');
  const require = createRequire(import.meta.url);
  const db = require('../src/db');
  const seed = require('../src/seed');
  const accounts = require('../src/accounts');
  const purchases = require('../src/purchases');
  const { isoDate } = require('../src/util');
  const user = { username: 'main', role: 'l1' }, today = isoDate();
  try {
    seed.seedIfEmpty();
    const sale = db.get("SELECT * FROM bills WHERE status='posted' AND customer_id IS NOT NULL LIMIT 1");
    assert(sale);
    db.run('UPDATE bills SET payment_plan=NULL,total=1000,invoice_date=? WHERE id=?', today, sale.id);
    db.run('DELETE FROM customer_receipts WHERE bill_id=?', sale.id);
    db.run('DELETE FROM credit_notes WHERE bill_id=?', sale.id);
    const other = db.get('SELECT id FROM customers WHERE id<>? LIMIT 1', sale.customer_id);
    const invoice = () => accounts.overview('customer').documents.find(d => d.id === sale.id);
    const request = (amount, extra = {}) => ({ requestId: randomUUID(), type: 'customer', partyId: String(sale.customer_id),
      date: today, method: 'Card', amount, reference: '', allocations: [{ billId: sale.id, amount }], ...extra });
    await t.test('billing payments carry the issued bill number without replacing their unique IDs', () => {
      const plan = {
        method: 'split',
        parts: [{ method: 'cash', amount: 30 }, { method: 'upi', amount: 70, reference: 'UTR-123' }],
        needsReview: false
      };
      assert.ok(sale.invoice_no);
      db.run('UPDATE bills SET payment_plan=? WHERE id=?', JSON.stringify(plan), sale.id);
      try {
        const entries = accounts.workspace().payments.filter(p => p.id.startsWith(`legacy:customer:billing:${sale.id}:`));
        assert.equal(entries.length, 2);
        assert.equal(new Set(entries.map(p => p.id)).size, 2);
        assert.deepEqual(entries.map(p => p.billNumber), [sale.invoice_no, sale.invoice_no]);
        assert.equal(entries.find(p => p.method === 'UPI').reference, 'Billing UPI · UTR-123');
        assert.deepEqual(entries.map(p => p.allocations[0].billId), [sale.id, sale.id]);
      } finally {
        db.run('UPDATE bills SET payment_plan=NULL WHERE id=?', sale.id);
      }
    });
    await t.test('optional references work and repeat request cannot create a duplicate', () => {
      const input = request(100);
      const first = accounts.recordPayment(input, user);
      assert.match(first.id, /^RCPT-\d{6}$/);
      assert.equal(first.billNumber, undefined);
      assert.equal(invoice().outstanding, 900);
      assert.equal(accounts.recordPayment(input, user).id, first.id);
      assert.equal(invoice().paid, 100);
      const history = require('../src/bill-history');
      assert.match(history.documentLock({ ...sale, irn: null, ewb_no: null, irn_status: '', ewb_status: '' }), /account payments/);
      assert.throws(() => accounts.recordPayment({ ...input, method: 'UPI' }, user), /different payment/);
    });
    await t.test('cross-account, overpayment and invalid allocation are rejected atomically', () => {
      assert.throws(() => accounts.recordPayment(request(100, { partyId: String(other.id) }), user), /exact account/);
      assert.throws(() => accounts.recordPayment(request(901), user), /available bill balance/);
      assert.throws(() => accounts.recordPayment(request(100, { allocations: [{ billId: sale.id, amount: 99 }] }), user), /match/);
      assert.equal(invoice().outstanding, 900);
    });
    let cheque;
    await t.test('pending cheque reserves credit without settling; legacy endpoint cannot overpay it', () => {
      cheque = accounts.recordPayment(request(900, { method: 'Cheque', state: 'pending' }), user);
      assert.equal(invoice().outstanding, 900);
      assert.equal(invoice().available, 0);
      assert.equal(invoice().closedDate, '');
      assert.throws(() => accounts.receipt(sale.id, { amount: 1, reference: 'OTHER-1' }, user), /available/);
      assert.throws(() => accounts.recordPayment(request(.01), user), /available/);
    });
    await t.test('clearance records actual closing date; reversal reopens the exact bill', () => {
      accounts.clearPayment(cheque.id, { date: today }, user);
      assert.equal(invoice().outstanding, 0);
      assert.equal(invoice().closedDate, today);
      assert.equal(accounts.statement('customer', String(sale.customer_id)).documents.find(d => d.id === sale.id).outstanding, 0);
      accounts.reversePayment(cheque.id, { reason: 'Cheque returned' }, user);
      assert.equal(invoice().outstanding, 900);
      assert.equal(invoice().closedDate, '');
      assert.equal(accounts.workspace().payments.find(p => p.id === cheque.id).state, 'reversed');
      assert.throws(() => accounts.clearPayment(cheque.id, { date: today }, user), /pending/);
    });
    let supplierId, purchase;
    await t.test('supplier payments update Purchases, supplier directory and Accounts equally', () => {
      const s = purchases.saveSupplier({ name: 'Accounts fixture supplier', state_code: '33' }, user);
      supplierId = String(s.id);
      const product = db.get('SELECT id FROM products WHERE active=1 LIMIT 1');
      purchase = purchases.save({ supplierId: s.id, invoiceNo: 'ACC-SUP-001', purchaseDate: today, items: [{ productId: product.id, qty: 10, rate: 100 }] }, user);
      purchases.receive(purchase.id, user);
      const p = accounts.recordPayment({ requestId: randomUUID(), type: 'supplier', partyId: supplierId, date: today, method: 'UPI', reference: '', amount: 200, allocations: [{ billId: purchase.id, amount: 200 }] }, user);
      const current = purchases.serialize(purchases.find(purchase.id));
      assert.equal(current.paid, 200);
      assert.equal(purchases.suppliers().find(s => String(s.id) === supplierId).outstanding, current.outstanding);
      assert.equal(accounts.overview('supplier').documents.find(d => d.id === purchase.id).outstanding, current.outstanding);
      const report = require('../src/operations-reports').report();
      assert.equal(report.summary.payments, 200);
      accounts.reversePayment(p.id, { reason: 'Wrong entry' }, user);
      assert.equal(purchases.serialize(purchases.find(purchase.id)).paid, 0);
    });
    await t.test('one same-party payment allocates across bills, split amounts remain exact', () => {
      const product = db.get('SELECT id FROM products WHERE active=1 LIMIT 1');
      const second = purchases.save({ supplierId, invoiceNo: 'ACC-SUP-002', purchaseDate: today, items: [{ productId: product.id, qty: 10, rate: 100 }] }, user);
      purchases.receive(second.id, user);
      const input = { requestId: randomUUID(), type: 'supplier', partyId: supplierId, date: today, method: 'Split', amount: 150,
        allocations: [{ billId: purchase.id, amount: 100 }, { billId: second.id, amount: 50 }], parts: [{ method: 'Cash', amount: 50 }, { method: 'UPI', amount: 100 }] };
      assert.throws(() => accounts.recordPayment({ ...input, parts: [{ method: 'Cash', amount: 151 }] }, user), /Split/);
      accounts.recordPayment(input, user);
      assert.equal(purchases.serialize(purchases.find(purchase.id)).paid, 100);
      assert.equal(purchases.serialize(purchases.find(second.id)).paid, 50);
      assert.equal(accounts.recordPayment(input, user).amount, 150);
    });
    await t.test('expenses persist separately, optional reference, idempotency and soft cancellation', () => {
      const before = invoice().outstanding;
      const input = { requestId: randomUUID(), date: today, amount: 125.50, category: 'Transport', method: 'UPI', reference: '', payee: 'Local delivery' };
      const e = accounts.saveExpense(input, user);
      assert.equal(accounts.saveExpense(input, user).id, e.id);
      assert.equal(invoice().outstanding, before);
      assert.throws(() => accounts.saveExpense({ ...input, requestId: randomUUID(), amount: -5 }, user));
      assert.throws(() => accounts.cancelExpense(e.id, { reason: '' }, user), /reason/);
      accounts.cancelExpense(e.id, { reason: 'Duplicate' }, user);
      assert.equal(accounts.workspace().expenses.find(row => row.id === e.id).state, 'cancelled');
    });
    await t.test('references prevent duplicate money entries across Accounts and the original purchase workflow', () => {
      purchases.pay(purchase.id, { amount: 1, paymentDate: today, reference: 'UPI · SHARED-LEGACY' }, user);
      const input = { requestId: randomUUID(), type: 'supplier', partyId: supplierId, date: today, method: 'UPI', amount: 1,
        reference: 'shared-legacy', allocations: [{ billId: purchase.id, amount: 1 }] };
      assert.throws(() => accounts.recordPayment(input, user), /already recorded/);
      accounts.recordPayment({ ...input, requestId: randomUUID(), reference: 'SHARED-NEW' }, user);
      assert.throws(() => purchases.pay(purchase.id, { amount: 1, paymentDate: today, reference: 'UPI · shared-new' }, user), /already recorded/);
    });
    await t.test('due dates and credits apply to the exact bill; statements and products remain available', () => {
      accounts.changeDueDate('supplier', purchase.id, { dueDate: today, reason: 'Agreed date' }, user);
      assert.equal(purchases.find(purchase.id).due_date, today);
      const c = accounts.creditBill({ type: 'customer', partyId: String(sale.customer_id), billId: sale.id, amount: 900, date: today, reference: 'ACC-CN-001', reason: 'Goods returned' }, user);
      assert(c.id.startsWith('credit:customer:'));
      assert.equal(invoice().outstanding, 0);
      assert.equal(invoice().closedDate, today);
      assert.ok(invoice().items.length);
      assert.throws(() => accounts.creditBill({ type: 'customer', partyId: String(other.id), billId: sale.id, amount: 1, date: today, reference: 'ACC-CN-002', reason: 'Goods returned' }, user), /account/);
    });
    const frontend = await readFile(new URL('../public/js/views/accounts.js', import.meta.url), 'utf8');
    assert(frontend.includes("get('/api/accounts/workspace')"));
    assert(!frontend.includes('localStorage') && !frontend.includes('seed()'));
    assert(frontend.includes('receiptMarkup(event.id)') && frontend.includes('window.print()'));
  } finally { db.db.close(); await rm(folder, { recursive: true, force: true }); }
});
