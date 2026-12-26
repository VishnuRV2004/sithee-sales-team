import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { computeInvoice } = require('../src/gst/tax');
const source = await readFile(new URL('../public/js/billing-totals.js', import.meta.url), 'utf8');
const { billingTotals } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const line = (qty, rate, gstRate = 12) => ({ description: 'Catalog item', hsn: '19023090', unit: 'PCS', qty, rate, gstRate });

test('billing preview shows a three-item purchase with GST and rounding', () => {
  const result = billingTotals([line(3, 12)]);
  assert.equal(result.subtotal, 36);
  assert.equal(result.tax, 4.32);
  assert.equal(result.cgst, 2.16);
  assert.equal(result.sgst, 2.16);
  assert.equal(result.total, 40);
  assert.equal(result.roundOff, -0.32);
});
test('preview and saved invoice totals agree for decimal quantities and mixed tax rates', () => {
  const fixtures = [[], [line(1, 0.05, 5)], [line(1.125, 79.35)],
    [line(7, 17.19, 5), line(3, 89.13, 12), line(2.5, 43.91, 18)],
    [line(3, 0.01, 0), line(1, 0.05, 5), line(1, 1.01, 18)]];
  for (const buyerState of ['33', '29']) for (const items of fixtures) for (const existingDiscount of [0, 0.01, 0.05]) {
    const preview = billingTotals(items, { supplierState: '33', buyerState, existingDiscount });
    const saved = computeInvoice(items, { supplierStateCode: '33', placeOfSupply: buyerState, discount: existingDiscount });
    for (const key of ['subtotal', 'discount', 'taxable', 'cgst', 'sgst', 'igst', 'total', 'roundOff']) assert.equal(preview[key], saved[key], `${key}: ${JSON.stringify({ items, buyerState, existingDiscount })}`);
    assert.equal(preview.tax, saved.taxTotal);
    assert.deepEqual(preview.lines.map(item => item.total), saved.items.map(item => item.amount));
  }
});
