"use strict";

const { all } = require('./db');
const { round2 } = require('./util');
const stock = require('./inventory');
const purchases = require('./purchases');
const accounts = require('./accounts');
const { HttpError } = require('./http');

function period(query) {
  const from = query.from ? purchases.date(query.from, 'From date') : '';
  const to = query.to ? purchases.date(query.to, 'To date') : '';
  if (from && to && from > to) throw new HttpError(400, 'From date must not be after to date');
  return { from, to };
}
function report(query = {}) {
  const { from, to } = period(query);
  const within = date => (!from || date.slice(0, 10) >= from) && (!to || date.slice(0, 10) <= to);
  const sales = all("SELECT * FROM bills WHERE status='posted' AND deleted_at IS NULL ORDER BY invoice_date,id").filter(b => within(b.invoice_date));
  const bought = purchases.list({ status: 'received', from, to });
  const products = new Map();
  for (const bill of sales) for (const line of JSON.parse(bill.items)) {
    const key = `${line.productId || line.description}:${line.unit}`;
    if (!products.has(key)) products.set(key, { name: line.description, unit: line.unit, quantity: 0, taxable: 0 });
    const p = products.get(key);
    p.quantity = stock.quantity(p.quantity + line.qty); p.taxable = round2(p.taxable + line.taxable);
  }
  const supplierMap = new Map();
  for (const p of bought) {
    if (!supplierMap.has(p.supplier_id)) supplierMap.set(p.supplier_id, { name: p.supplier_name, count: 0, taxable: 0, total: 0 });
    const s = supplierMap.get(p.supplier_id); s.count++; s.taxable = round2(s.taxable + p.taxable); s.total = round2(s.total + p.total);
  }
  const inventory = stock.list();
  const customerAccounts = accounts.overview('customer');
  const supplierAccounts = accounts.overview('supplier');
  const sum = (rows, key) => round2(rows.reduce((s, r) => s + Number(r[key] || 0), 0));
  return { from, to, summary: {
    salesCount: sales.length, salesTotal: sum(sales, 'total'), salesTaxable: sum(sales, 'taxable'),
    purchaseCount: bought.length, purchaseTotal: sum(bought, 'total'), purchaseTaxable: sum(bought, 'taxable'),
    salesCredits: sum(all('SELECT amount,created_at FROM credit_notes').filter(c => within(c.created_at)), 'amount'),
    supplierCredits: sum(all('SELECT amount,credit_date FROM purchase_credits').filter(c => within(c.credit_date)), 'amount'),
    receipts: sum(customerAccounts.documents.flatMap(d => d.receipts).filter(c => within(c.receipt_date)), 'amount'),
    payments: sum(all('SELECT amount,payment_date FROM purchase_payments').filter(c => within(c.payment_date)), 'amount'),
    stockValue: sum(inventory, 'stock_value'), trackedProducts: inventory.filter(p => p.tracked).length,
    lowStock: inventory.filter(p => p.low_stock).length,
    receivables: customerAccounts.totals.balance, payables: supplierAccounts.totals.balance,
    overdueReceivables: customerAccounts.totals.overdue, overduePayables: supplierAccounts.totals.overdue
  }, salesProducts: [...products.values()].sort((a, b) => b.taxable - a.taxable),
  suppliers: [...supplierMap.values()].sort((a, b) => b.total - a.total), inventory,
  movements: stock.ledger({ from, to, productId: query.productId }), purchases: bought,
  ageing: { customers: customerAccounts.ageing, suppliers: supplierAccounts.ageing } };
}
module.exports = { period, report };
