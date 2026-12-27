"use strict";

const { get, all, run, transaction } = require('./db');
const { HttpError } = require('./http');
const { round2, isoDate, isoNow } = require('./util');
const stock = require('./inventory');
const purchases = require('./purchases');

function dueDate(bill) {
  const override = get('SELECT due_date FROM bill_due_dates WHERE bill_id=?', bill.id);
  if (override) return override.due_date;
  const days = String(bill.payment_terms || '').match(/(\d+)\s*days?/i);
  if (!days) return /cash|immediate|on receipt/i.test(bill.payment_terms || '') ? bill.invoice_date : '';
  const d = new Date(bill.invoice_date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Math.min(Number(days[1]), 3650));
  return d.toISOString().slice(0, 10);
}
function aged(amount, due) {
  const days = due ? Math.max(0, Math.floor((Date.parse(isoDate()) - Date.parse(due)) / 86400000)) : 0;
  return { daysOverdue: days, overdue: days > 0 ? Math.max(0, amount) : 0,
    bucket: amount <= 0 ? 'Settled / credit' : !due ? 'No due date' : !days ? 'Current' : days <= 30 ? '1–30 days' : days <= 60 ? '31–60 days' : days <= 90 ? '61–90 days' : '90+ days' };
}
function customerDocuments() {
  return all("SELECT * FROM bills WHERE status='posted' AND deleted_at IS NULL ORDER BY invoice_date,id").map(b => {
    const credits = all('SELECT * FROM credit_notes WHERE bill_id=? ORDER BY created_at', b.id);
    const plan = b.payment_plan ? JSON.parse(b.payment_plan) : null;
    const billingReceipts = plan && !plan.needsReview ? plan.parts.filter(p => p.method !== 'credit').map((p, i) => ({
      id: `billing:${b.id}:${i}`, bill_id: b.id, amount: p.amount,
      receipt_date: b.posted_at ? isoDate(new Date(b.posted_at)) : b.invoice_date,
      reference: `Billing ${p.method.toUpperCase()}${p.reference ? ' · ' + p.reference : ''}`,
      source: 'billing', actor: b.reviewed_by || b.created_by
    })) : [];
    const receipts = [...billingReceipts, ...all('SELECT * FROM customer_receipts WHERE bill_id=? ORDER BY receipt_date,id', b.id)];
    const creditTotal = round2(credits.reduce((s, c) => s + c.amount, 0));
    const paid = round2(receipts.reduce((s, r) => s + r.amount, 0));
    const outstanding = round2(b.total - creditTotal - paid);
    const due = dueDate(b);
    return { id: b.id, partyId: b.customer_id ? String(b.customer_id) : `name:${b.customer_name}`, partyName: b.customer_name,
      invoiceNo: b.invoice_no, date: b.invoice_date, dueDate: due, total: b.total, creditTotal, paid, outstanding,
      receipts, credits, ...aged(outstanding, due) };
  });
}
function supplierDocuments() {
  return purchases.list({ status: 'received' }).map(p => ({
    id: p.id, partyId: String(p.supplier_id), partyName: p.supplier_name, invoiceNo: p.invoice_no, date: p.purchase_date,
    dueDate: p.due_date, total: p.total, creditTotal: p.creditTotal, paid: p.paid, outstanding: p.outstanding,
    payments: p.payments, credits: p.credits, ...aged(p.outstanding, p.due_date)
  }));
}
function overview(type = 'customer') {
  if (!['customer', 'supplier'].includes(type)) throw new HttpError(400, 'Choose customer or supplier accounts');
  const documents = type === 'customer' ? customerDocuments() : supplierDocuments();
  const partyMap = new Map();
  const masters = type === 'customer' ? all('SELECT id,name FROM customers ORDER BY name') : all('SELECT id,name FROM suppliers ORDER BY name');
  for (const p of masters) partyMap.set(String(p.id), { id: String(p.id), name: p.name, invoiced: 0, credits: 0, paid: 0, balance: 0, overdue: 0, documents: 0 });
  for (const d of documents) {
    if (!partyMap.has(d.partyId)) partyMap.set(d.partyId, { id: d.partyId, name: d.partyName, invoiced: 0, credits: 0, paid: 0, balance: 0, overdue: 0, documents: 0 });
    const p = partyMap.get(d.partyId);
    p.invoiced += d.total; p.credits += d.creditTotal; p.paid += d.paid; p.balance += d.outstanding; p.overdue += d.overdue; p.documents++;
  }
  const parties = [...partyMap.values()].map(p => {
    for (const k of ['invoiced', 'credits', 'paid', 'balance', 'overdue']) p[k] = round2(p[k]);
    return p;
  }).sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  const totals = { invoiced: 0, credits: 0, paid: 0, balance: 0, overdue: 0 };
  for (const p of parties) for (const k of Object.keys(totals)) totals[k] = round2(totals[k] + p[k]);
  const ageing = {};
  for (const d of documents) if (d.outstanding > 0) ageing[d.bucket] = round2((ageing[d.bucket] || 0) + d.outstanding);
  return { type, parties, documents, totals, ageing };
}
function statement(type, id, from, to) {
  const data = overview(type);
  const party = data.parties.find(p => p.id === String(id));
  if (!party) throw new HttpError(404, 'Account not found');
  if (from) purchases.date(from, 'From date');
  if (to) purchases.date(to, 'To date');
  if (from && to && from > to) throw new HttpError(400, 'From date must not be after to date');
  const documents = data.documents.filter(d => d.partyId === party.id);
  let entries = [];
  for (const d of documents) {
    entries.push({ date: d.date, reference: d.invoiceNo || d.id, documentId: d.id, description: type === 'customer' ? 'Sales invoice' : 'Purchase invoice', charge: d.total, settlement: 0, sort: 0 });
    for (const c of d.credits) entries.push({ date: type === 'customer' ? c.created_at.slice(0, 10) : c.credit_date,
      reference: c.cn_no || c.reference, documentId: d.id, description: 'Credit note', charge: 0, settlement: c.amount, sort: 1 });
    for (const p of d.receipts || d.payments || []) entries.push({ date: p.receipt_date || p.payment_date, reference: p.reference,
      documentId: d.id, description: p.source === 'billing' ? 'Confirmed billing payment' : type === 'customer' ? 'Receipt' : 'Payment', charge: 0, settlement: p.amount, sort: 2 });
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.sort - b.sort || a.documentId.localeCompare(b.documentId));
  const opening = round2(entries.filter(e => from && e.date < from).reduce((s, e) => s + e.charge - e.settlement, 0));
  let balance = opening;
  entries = entries.filter(e => (!from || e.date >= from) && (!to || e.date <= to)).map(e => ({ ...e, balance: balance = round2(balance + e.charge - e.settlement) }));
  return { type, party, documents, entries, opening, closing: balance, from: from || '', to: to || '' };
}
function receipt(billId, input, user) {
  const amount = round2(stock.number(input.amount, 'Receipt amount', { positive: true }));
  if (amount <= 0) throw new HttpError(400, 'Receipt must be at least 0.01');
  const receiptDate = purchases.date(input.receiptDate || isoDate(), 'Receipt date');
  const reference = String(input.reference || '').trim();
  if (reference.length < 3 || reference.length > 100) throw new HttpError(400, 'Enter a receipt reference of 3–100 characters');
  return transaction(() => {
    const bill = get("SELECT id,invoice_date FROM bills WHERE id=? AND status='posted' AND deleted_at IS NULL", billId);
    if (!bill) throw new HttpError(400, 'Receipts apply only to posted sales');
    const d = customerDocuments().find(b => b.id === billId);
    if (amount > d.outstanding) throw new HttpError(400, 'Receipt exceeds the outstanding invoice amount');
    if (receiptDate < bill.invoice_date || receiptDate > isoDate()) throw new HttpError(400, 'Receipt date must be between invoice date and today');
    if (get('SELECT id FROM customer_receipts WHERE bill_id=? AND reference=?', billId, reference)) throw new HttpError(409, 'This receipt reference is already recorded for this invoice');
    run('INSERT INTO customer_receipts(bill_id,amount,receipt_date,reference,actor,created_at) VALUES(?,?,?,?,?,?)', billId, amount, receiptDate, reference, user.username, isoNow());
    stock.audit(user, 'Customer receipt recorded', { billId, amount, reference });
    return customerDocuments().find(b => b.id === billId);
  });
}
function setDueDate(billId, input, user) {
  const bill = get("SELECT invoice_date FROM bills WHERE id=? AND status='posted' AND deleted_at IS NULL", billId);
  if (!bill) throw new HttpError(404, 'Posted invoice not found');
  const due = purchases.date(input.dueDate, 'Due date');
  if (due < bill.invoice_date) throw new HttpError(400, 'Due date cannot precede invoice date');
  return transaction(() => {
    run(`INSERT INTO bill_due_dates(bill_id,due_date,actor,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(bill_id) DO UPDATE SET due_date=excluded.due_date,actor=excluded.actor,updated_at=excluded.updated_at`, billId, due, user.username, isoNow());
    stock.audit(user, 'Customer invoice due date updated', { billId, dueDate: due });
    return customerDocuments().find(b => b.id === billId);
  });
}

module.exports = { dueDate, overview, statement, receipt, setDueDate };
