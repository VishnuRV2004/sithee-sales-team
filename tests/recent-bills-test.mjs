import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

test('saved and posted bills appear newest first, independent of workflow status or an older invoice date', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sithee-recent-bills-'));
  process.env.SITHEE_DB = join(folder, 'test.db');
  const require = createRequire(import.meta.url);
  const db = require('../src/db');
  require('../src/seed').seedIfEmpty();
  const bills = require('../src/bills'), accounts = require('../src/accounts');
  try {
    const ids = db.all('SELECT id FROM bills ORDER BY id LIMIT 4').map(row => row.id);
    const fixtures = [
      ['awaiting', '2026-12-26', '2026-12-26T10:00:00Z', null],
      ['preparing', '2026-12-31', '2026-12-31T11:52:00Z', null],
      ['posted', '2026-12-31', '2026-12-31T12:01:00Z', '2026-12-31T12:02:00Z'],
      ['posted', '2026-12-29', '2026-12-29T10:00:00Z', '2026-12-31T11:42:00Z']
    ];
    fixtures.forEach(([status, date, created, posted], i) => db.run('UPDATE bills SET status=?,invoice_date=?,created_at=?,posted_at=?,deleted_at=NULL WHERE id=?', status, date, created, posted, ids[i]));
    const relevant = rows => rows.map(row => row.id).filter(id => ids.includes(id));
    assert.deepEqual(relevant(bills.listBills()), [ids[2], ids[1], ids[3], ids[0]]);
    assert.deepEqual(relevant(bills.listBills({ status: 'posted' })), [ids[2], ids[3]]);
    assert.deepEqual(relevant(bills.listBills({ status: 'awaiting' })), [ids[0]]);
    const documents = accounts.overview('customer').documents;
    assert.equal(documents.find(bill => bill.id === ids[3]).date, '2026-12-29');
    assert.equal(documents.find(bill => bill.id === ids[3]).postedAt, '2026-12-31T11:42:00Z');
    assert(!documents.some(bill => bill.id === ids[1]), 'A draft must not become a customer debt');

    const buyer = db.get("SELECT id FROM customers WHERE COALESCE(gstin,'')='' AND is_registered=0 LIMIT 1");
    const user = { username: 'main', role: 'l1' };
    const items = [{ description: 'Ordinary stock item', hsn: '19023090', unit: 'PCS', qty: 1, rate: 100, gstRate: 12 }];
    const draft = bills.createBill({ customerId: buyer.id, items, paymentPlan: { method: 'credit' } }, user);
    const changed = bills.updateBill(draft.id, { expectedUpdatedAt: draft.updatedAt, items: [{ ...items[0], qty: 2 }] }, user);
    assert.equal(changed.paymentPlan.needsReview, true);
    assert.throws(() => bills.addToSales(changed.id, {}, user), /Confirm the current payment allocation/);
    assert(!accounts.overview('customer').documents.some(bill => bill.id === changed.id));
  } finally { db.db.close(); await rm(folder, { recursive: true, force: true }); }
});

test('customer bill ordering follows posting time rather than due date, with stable legacy fallbacks', async () => {
  const source = await readFile(new URL('../public/js/operations-overview.js', import.meta.url), 'utf8');
  const { latestDocumentFirst } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const rows = [
    { id: 'old', date: '2026-12-26', postedAt: '2026-12-26T10:00:00Z', due: '' },
    { id: 'new', date: '2026-12-29', postedAt: '2026-12-31T12:00:00Z', due: '2027-01-29' },
    { id: 'legacy', date: '2026-12-28', due: '2026-12-14' }
  ];
  assert.deepEqual(rows.sort(latestDocumentFirst).map(row => row.id), ['new', 'legacy', 'old']);
});
