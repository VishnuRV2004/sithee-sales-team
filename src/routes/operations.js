"use strict";

const { register } = require('./core');
const stock = require('../inventory');
const purchases = require('../purchases');
const accounts = require('../accounts');
const reports = require('../operations-reports');
const { sendCsv } = require('../csv');
const { HttpError } = require('../http');

function registerRoutes(router) {
  const route = (method, path, roles, handler) => register(router, method, path, roles, (req, res, ctx) => ({ status: method === 'POST' ? 201 : 200, body: { ok: true, ...handler(ctx) } }));
  const read = ['l1', 'l3'], write = ['l1'];
  const accountRead = ['l1', 'l2', 'l3'], accountWrite = ['l1', 'l2'];
  route('GET', '/api/inventory', ['l1', 'l2', 'l3'], () => ({ products: stock.list() }));
  route('GET', '/api/inventory/activity', ['l1', 'l2', 'l3'], ctx => {
    const range = reports.period(ctx.query);
    return { counts: stock.activity(range), recent: stock.ledger(range, 5) };
  });
  route('GET', '/api/inventory/movements', ['l1', 'l2', 'l3'], ctx => ({ movements: stock.ledger({ ...reports.period(ctx.query), productId: ctx.query.productId }) }));
  route('POST', '/api/inventory/products', write, ctx => ({ product: stock.createProduct(ctx.body, ctx.user) }));
  route('POST', '/api/inventory/:id/adjust', write, ctx => ({ product: stock.adjust(ctx.params.id, ctx.body, ctx.user) }));
  route('PUT', '/api/inventory/:id/settings', write, ctx => ({ product: stock.updateSettings(ctx.params.id, ctx.body, ctx.user) }));
  route('GET', '/api/suppliers', read, () => ({ suppliers: purchases.suppliers() }));
  route('POST', '/api/suppliers', write, ctx => ({ supplier: purchases.saveSupplier(ctx.body, ctx.user) }));
  route('PUT', '/api/suppliers/:id', write, ctx => ({ supplier: purchases.saveSupplier(ctx.body, ctx.user, ctx.params.id) }));
  route('GET', '/api/purchases', read, ctx => ({ purchases: purchases.list(ctx.query) }));
  route('POST', '/api/purchases', write, ctx => ({ purchase: purchases.save(ctx.body, ctx.user) }));
  route('GET', '/api/purchases/:id', read, ctx => ({ purchase: purchases.serialize(purchases.find(ctx.params.id)) }));
  route('PUT', '/api/purchases/:id', write, ctx => ({ purchase: purchases.save(ctx.body, ctx.user, ctx.params.id) }));
  route('POST', '/api/purchases/:id/receive', write, ctx => ({ purchase: purchases.receive(ctx.params.id, ctx.user) }));
  route('POST', '/api/purchases/:id/cancel', write, ctx => ({ purchase: purchases.cancel(ctx.params.id, ctx.user) }));
  route('POST', '/api/purchases/:id/payments', write, ctx => ({ purchase: purchases.pay(ctx.params.id, ctx.body, ctx.user) }));
  route('POST', '/api/purchases/:id/credits', write, ctx => ({ purchase: purchases.credit(ctx.params.id, ctx.body, ctx.user) }));
  route('GET', '/api/accounts', accountRead, ctx => accounts.overview(ctx.query.type || 'customer', accounts.ledgerFor(ctx.user), ctx.user));
  route('GET', '/api/accounts/workspace', accountRead, ctx => accounts.workspace(ctx.user));
  route('POST', '/api/accounts/payments', accountWrite, ctx => ({ payment: accounts.recordPayment(ctx.body, ctx.user) }));
  route('POST', '/api/accounts/payments/:id/clear', accountWrite, ctx => ({ payment: accounts.clearPayment(ctx.params.id, ctx.body, ctx.user) }));
  route('POST', '/api/accounts/payments/:id/reverse', accountWrite, ctx => ({ payment: accounts.reversePayment(ctx.params.id, ctx.body, ctx.user) }));
  route('PUT', '/api/accounts/bills/:type/:id/due-date', accountWrite, ctx => ({ invoice: accounts.changeDueDate(ctx.params.type, ctx.params.id, ctx.body, ctx.user) }));
  route('POST', '/api/accounts/credits', accountWrite, ctx => ({ credit: accounts.creditBill(ctx.body, ctx.user) }));
  route('POST', '/api/accounts/expenses', write, ctx => ({ expense: accounts.saveExpense(ctx.body, ctx.user) }));
  route('POST', '/api/accounts/expenses/:id/cancel', write, ctx => ({ expense: accounts.cancelExpense(ctx.params.id, ctx.body, ctx.user) }));
  route('GET', '/api/accounts/statement', accountRead, ctx => accounts.statement(ctx.query.type || 'customer', ctx.query.id, ctx.query.from, ctx.query.to, accounts.ledgerFor(ctx.user), ctx.user));
  route('POST', '/api/accounts/receipts/:id', accountWrite, ctx => ({ invoice: accounts.receipt(ctx.params.id, ctx.body, ctx.user) }));
  route('PUT', '/api/accounts/due-date/:id', accountWrite, ctx => ({ invoice: accounts.setDueDate(ctx.params.id, ctx.body, ctx.user) }));
  route('GET', '/api/reports/operations', read, ctx => reports.report(ctx.query));
  register(router, 'GET', '/api/accounts/export', accountRead, (req, res, ctx) => {
    if (ctx.query.id) {
      const s = accounts.statement(ctx.query.type || 'customer', ctx.query.id, ctx.query.from, ctx.query.to, accounts.ledgerFor(ctx.user), ctx.user);
      return sendCsv(res, 'account-statement', ['Account', 'Date', 'Reference', 'Description', 'Charge', 'Settlement', 'Balance'],
        [[s.party.name, ctx.query.from || '', '', 'Opening balance', '', '', s.opening], ...s.entries.map(e => [s.party.name, e.date, e.reference, e.description, e.charge, e.settlement, e.balance])]);
    }
    const data = accounts.overview(ctx.query.type || 'customer', accounts.ledgerFor(ctx.user), ctx.user);
    return sendCsv(res, `${data.type}-balances`, ['Account', 'Invoiced', 'Credit notes', 'Paid', 'Balance', 'Overdue'],
      data.parties.map(p => [p.name, p.invoiced, p.credits, p.paid, p.balance, p.overdue]));
  });
  register(router, 'GET', '/api/reports/operations/export', read, (req, res, ctx) => {
    const data = reports.report(ctx.query);
    switch (ctx.query.type || 'summary') {
      case 'summary': return sendCsv(res, 'operations-summary', ['Metric', 'Value', 'Basis'], Object.entries(data.summary).map(([k, v]) => [k, v, /stock|tracked|lowStock|receivable|payable/i.test(k) ? 'Current balance' : `${data.from || 'Beginning'} to ${data.to || 'today'}`]));
      case 'inventory': return sendCsv(res, 'inventory', ['Product', 'Unit', 'Tracking', 'Quantity', 'Average cost', 'Stock value', 'Reorder level'], data.inventory.map(p => [p.name, p.unit, p.tracked ? 'Tracked' : 'Not tracking', p.quantity, p.average_cost, p.stock_value, p.reorder_level]));
      case 'movements': return sendCsv(res, 'stock-movements', ['Date', 'Product', 'Unit', 'Type', 'Reference', 'Quantity', 'Unit cost', 'Balance', 'Reason'], data.movements.map(m => [m.created_at, m.product_name, m.unit, m.kind, m.reference, m.quantity, m.unit_cost, m.balance, m.reason]));
      case 'purchases': return sendCsv(res, 'purchases', ['Purchase', 'Date', 'Supplier', 'Invoice', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Credits', 'Paid', 'Current outstanding'], data.purchases.map(p => [p.id, p.purchase_date, p.supplier_name, p.invoice_no, p.taxable, p.cgst, p.sgst, p.igst, p.total, p.creditTotal, p.paid, p.outstanding]));
      case 'sales': return sendCsv(res, 'product-sales', ['Product', 'Unit', 'Quantity', 'Taxable sales'], data.salesProducts.map(p => [p.name, p.unit, p.quantity, p.taxable]));
      default: throw new HttpError(400, 'Unknown report export type');
    }
  });
}
module.exports = { registerRoutes };
