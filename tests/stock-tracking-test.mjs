import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

test('stock tracking can start during create/edit, with safe counts and future sale deductions', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sithee-tracking-'));
  process.env.SITHEE_DB = join(folder, 'test.db');
  const require = createRequire(import.meta.url);
  const db = require('../src/db');
  require('../src/seed').seedIfEmpty();
  const stock = require('../src/inventory'), bills = require('../src/bills');
  const router = require('../src/routes').buildRouter();
  const main = { username: 'main', role: 'l1' }, prep = { username: 'prep', role: 'l2' };
  const base = { name: 'Tracking test item', hsn: '19023090', unit: 'PCS', rate: 100, gst_rate: 12 };
  const current = id => stock.list().find(product => product.id === id);
  async function update(id, body, user = main) {
    const match = router.match('PUT', '/api/products/' + id);
    return (await match.route.handler({}, {}, { user, params: match.params, query: {}, body })).body.product;
  }
  try {
    await t.test('explicitly enabled zero stock remains tracked and accepts a warning', () => {
      const untracked = stock.createProduct({ ...base, name: 'No tracking', trackStock: false }, main);
      assert.equal(current(untracked.id).tracked, 0);
      const zero = stock.createProduct({ ...base, name: 'Zero tracked', trackStock: true, openingStock: 0, reorderLevel: 2 }, main);
      assert.equal(current(zero.id).tracked, 1); assert.equal(current(zero.id).quantity, 0);
      assert.equal(current(zero.id).reorder_level, 2); assert.equal(current(zero.id).stock_value, 0);
      const counted = stock.createProduct({ ...base, name: 'Counted tracked', trackStock: true, openingStock: 12.5, unitCost: 8 }, main);
      assert.equal(current(counted.id).quantity, 12.5); assert.equal(current(counted.id).stock_value, 100);
    });
    let product;
    const buyer = db.get("SELECT id FROM customers WHERE COALESCE(gstin,'')='' AND is_registered=0 LIMIT 1");
    const sale = id => {
      const p = stock.product(id);
      const draft = bills.createBill({ customerId: buyer.id, paymentPlan: { method: 'cash' }, items: [{ productId: id, description: p.name, hsn: p.hsn, unit: p.unit, qty: 2, rate: 100, gstRate: 12 }] }, main);
      return bills.addToSales(draft.id, {}, main);
    };
    await t.test('editing an untracked product starts from the entered current count, without replaying old sales', async () => {
      product = stock.createProduct({ ...base, name: 'Enable while editing', trackStock: false }, main);
      const earlier = sale(product.id);
      assert.equal(current(product.id).tracked, 0);
      await update(product.id, { ...product, trackStock: true, openingStock: 10, unitCost: 30, reorderLevel: 3 });
      assert.equal(current(product.id).quantity, 10); assert.equal(current(product.id).stock_value, 300);
      assert.equal(db.get('SELECT count(*) AS n FROM stock_movements WHERE reference=?', earlier.id).n, 0);
      const next = sale(product.id);
      assert.equal(current(product.id).quantity, 8); assert.equal(current(product.id).stock_value, 240);
      bills.addToSales(next.id, {}, main);
      assert.equal(current(product.id).quantity, 8);
    });
    await t.test('repeated edits preserve stock/history; disabling cannot delete an existing ledger', async () => {
      const before = db.get('SELECT count(*) AS n FROM stock_movements WHERE product_id=?', product.id).n;
      await update(product.id, { ...product, trackStock: true, openingStock: 9999, unitCost: 999 });
      assert.equal(current(product.id).quantity, 8); assert.equal(current(product.id).average_cost, 30);
      assert.equal(db.get('SELECT count(*) AS n FROM stock_movements WHERE product_id=?', product.id).n, before);
      await assert.rejects(update(product.id, { ...product, name: 'Must roll back', trackStock: false }), /already started/);
      assert.equal(stock.product(product.id).name, product.name); assert.equal(current(product.id).tracked, 1);
    });
    await t.test('invalid setup rolls back product edits and creation atomically', async () => {
      const untracked = stock.createProduct({ ...base, name: 'Invalid setup fixture', trackStock: false }, main);
      await assert.rejects(update(untracked.id, { ...untracked, name: 'Invalid rename', trackStock: true, openingStock: 2 }), /cost/i);
      assert.equal(stock.product(untracked.id).name, untracked.name); assert.equal(current(untracked.id).tracked, 0);
      const count = db.get('SELECT count(*) AS n FROM products').n;
      for (const input of [{ trackStock: 'true' }, { trackStock: true, openingStock: -.1 }, { trackStock: true, openingStock: .0001 }, { trackStock: false, openingStock: 1, unitCost: 2 }]) {
        assert.throws(() => stock.createProduct({ ...base, name: 'Rejected create', ...input }, main));
      }
      assert.equal(db.get('SELECT count(*) AS n FROM products').n, count);
    });
    await t.test('prep workspace cannot change product tracking', async () => {
      await assert.rejects(update(product.id, { ...product, trackStock: true }, prep), /does not permit/);
      assert.equal(current(product.id).quantity, 8);
    });
  } finally { db.db.close(); await rm(folder, { recursive: true, force: true }); }
});
