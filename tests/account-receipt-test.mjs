import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const ui = 'data:text/javascript;base64,' + Buffer.from(await readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8')).toString('base64');
const source = (await readFile(new URL('../public/js/views/account-receipt.js', import.meta.url), 'utf8')).replace("'../ui.js'", JSON.stringify(ui));
const { accountReceipt } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const input = { event: { amount: 12600050, date: '2027-01-01', settledDate: '2027-01-01', kind: 'payment', state: 'confirmed', method: 'Card', parts: [] }, party: { type: 'customer', name: '<Customer>' }, company: { legalName: 'Sithee Foods', gstin: 'TEST-GST' }, number: 'RCPT-000002', numberLabel: 'Receipt number', allocations: [{ no: 'SN2627-0054', amount: 12600050, closed: '2027-01-01' }] };
test('collection receipt retains issued bill, receipt identity, exact paise and company details', () => {
 const html = accountReceipt(input);
 assert.match(html, /class="document-watermark" aria-hidden="true">Sithee Foods/);
 for (const value of ['RCPT-000002', 'SN2627-0054', 'TEST-GST', '₹1,26,000.50', 'One Lakh Twenty Six Thousand Rupees and Fifty Paise Only', '&lt;Customer&gt;', 'Authorised signatory']) assert.ok(html.includes(value), value);
 assert.ok(!html.includes('<Customer>'));
});
test('pending and reversed receipts cannot claim confirmed collection', () => {
 const pending = accountReceipt({ ...input, event: { ...input.event, state: 'pending', settledDate: '' } });
 assert.ok(pending.includes('Amount pending')); assert.ok(pending.includes('subject to cheque clearance')); assert.ok(!pending.includes('Amount received'));
 const reversed = accountReceipt({ ...input, event: { ...input.event, state: 'reversed', reversalReason: '<duplicate>', reversedAt: '2027-01-02' } });
 assert.ok(reversed.includes('receipt is no longer valid')); assert.ok(reversed.includes('&lt;duplicate&gt;'));
});
test('partial allocation and split methods preserve unapplied credit and payment references', () => {
 const html = accountReceipt({ ...input, allocations: [{ no: 'SN2627-0054', amount: 10000000 }], event: { ...input.event, parts: [{ method: 'Cash', amount: 12600050, reference: '<reference>' }] } });
 assert.ok(html.includes('Unallocated account credit: ₹26,000.50')); assert.ok(html.includes('&lt;reference&gt;'));
});
