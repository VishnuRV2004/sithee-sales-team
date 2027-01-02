"use strict";

const { get, all, run, transaction } = require('./db');
const { HttpError } = require('./http');
const { round2, isoDate, isoNow } = require('./util');
const stock = require('./inventory');
const purchases = require('./purchases');
const paymentRows = require('./account-payment-rows');
const crypto = require('node:crypto');

const customerOnly = user => user?.role === 'l2';
const unregisteredCustomer = "COALESCE(TRIM(c.gstin),'')='' AND c.is_registered=0";
/* Bill preparation collects the full value, so its credit accounts read the actual
   ledger. Main records and the owner read the official (invoice) ledger. */
const ledgerFor = user => (customerOnly(user) ? 'actual' : 'official');
function assertAccountScope(type, user, partyId, billIds = []) {
  if (!customerOnly(user)) return;
  if (type !== 'customer') throw new HttpError(403, 'Only customer accounts are available in this workspace');
  if (partyId != null && !get(`SELECT c.id FROM customers c WHERE c.id=? AND ${unregisteredCustomer}`, String(partyId))) {
    throw new HttpError(404, 'Customer account not found');
  }
  for (const id of billIds) {
    if (!get(`SELECT b.id FROM bills b JOIN customers c ON c.id=b.customer_id
      WHERE b.id=? AND b.status='posted' AND b.deleted_at IS NULL
      AND COALESCE(TRIM(b.customer_gstin),'')='' AND ${unregisteredCustomer}`, id)) {
      throw new HttpError(404, 'Customer bill not found');
    }
  }
}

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
function appliedTotals(b) {
  const plan = b.payment_plan ? JSON.parse(b.payment_plan) : null;
  const cashNow = plan && !plan.needsReview
    ? round2(plan.parts.filter(p => p.method !== "credit").reduce((s, p) => s + p.amount, 0)) : 0;
  const d = get("SELECT * FROM bill_dual_values WHERE bill_id=?", b.id);
  const receipts = all("SELECT applied_official,applied_actual FROM customer_receipts WHERE bill_id=?", b.id);
  const allocs = all("SELECT a.applied_official,a.applied_actual FROM account_allocations a JOIN account_payments p ON p.id=a.payment_id WHERE a.bill_id=? AND p.party_type='customer' AND p.state='confirmed'", b.id);
  const credits = round2(all("SELECT amount FROM credit_notes WHERE bill_id=?", b.id).reduce((s, c) => s + c.amount, 0));
  const sum = (rows, key) => round2(rows.reduce((s, r) => s + Number(r[key] || 0), 0));
  return {
    dual: d, credits,
    officialTotal: b.total,
    actualTotal: d ? d.actual_total : b.total,
    officialPaid: round2(cashNow + sum(receipts, "applied_official") + sum(allocs, "applied_official")),
    actualPaid: round2(cashNow + (d ? d.prepaid : 0) + sum(receipts, "applied_actual") + sum(allocs, "applied_actual"))
  };
}
function remaining(t) {
  return {
    official: Math.max(0, round2(t.officialTotal - t.credits - t.officialPaid)),
    actual: Math.max(0, round2(t.actualTotal - t.credits - t.actualPaid))
  };
}
/* `reserved` is money already committed by uncleared cheques: it is still outstanding
   but cannot be allocated twice. */
function allocate(t, amount, reserved = 0) {
  const r = remaining(t);
  return {
    official: Math.min(amount, Math.max(0, round2(r.official - reserved))),
    actual: Math.min(amount, Math.max(0, round2(r.actual - reserved)))
  };
}
/* Free supplier headroom, computed from the ledger itself so it does not depend on
   how a payment list nets pending cheques into `paid`/`outstanding`. */
function supplierHeadroom(billId) {
  const bill = get("SELECT total FROM purchases WHERE id=? AND status='received'", billId);
  if (!bill) return 0;
  const credits = round2(get("SELECT COALESCE(SUM(amount),0) s FROM purchase_credits WHERE purchase_id=?", billId).s);
  const legacy = round2(get("SELECT COALESCE(SUM(amount),0) s FROM purchase_payments WHERE purchase_id=?", billId).s);
  const confirmed = round2(get(`SELECT COALESCE(SUM(a.amount),0) s FROM account_allocations a
    JOIN account_payments p ON p.id=a.payment_id
    WHERE a.bill_id=? AND p.party_type='supplier' AND p.state='confirmed'`, billId).s);
  const pending = round2(get(`SELECT COALESCE(SUM(a.amount),0) s FROM account_allocations a
    JOIN account_payments p ON p.id=a.payment_id
    WHERE a.bill_id=? AND p.party_type='supplier' AND p.state='pending'`, billId).s);
  return Math.max(0, round2(bill.total - credits - legacy - confirmed - pending));
}
function customerDocuments(ledger = "official", user) {
  return all(`SELECT b.* FROM bills b ${customerOnly(user) ? 'JOIN customers c ON c.id=b.customer_id' : ''}
    WHERE b.deleted_at IS NULL AND b.preparation_only=0 ${customerOnly(user)
      ? `AND (b.status='posted' OR (b.status='preparing' AND b.created_role='l2' AND b.payment_plan IS NOT NULL))`
      : "AND b.status='posted'"}
    ${customerOnly(user) ? `AND COALESCE(TRIM(b.customer_gstin),'')='' AND ${unregisteredCustomer}` : ''}
    ORDER BY b.invoice_date,b.id`).map(b => {
    const credits = all('SELECT * FROM credit_notes WHERE bill_id=? ORDER BY created_at', b.id);
    const plan = b.payment_plan ? JSON.parse(b.payment_plan) : null;
    const billingReceipts = plan && !plan.needsReview ? plan.parts.filter(p => p.method !== 'credit').map((p, i) => ({
      id: `billing:${b.id}:${i}`, bill_id: b.id, amount: p.amount,
      receipt_date: b.posted_at ? isoDate(new Date(b.posted_at)) : b.invoice_date,
      reference: `Billing ${p.method.toUpperCase()}${p.reference ? ' · ' + p.reference : ''}`,
      source: 'billing', actor: b.reviewed_by || b.created_by
    })) : [];
    const receiptRows = all('SELECT * FROM customer_receipts WHERE bill_id=? ORDER BY receipt_date,id', b.id)
      .map(r => ({ ...r, amount: ledger === 'actual' ? r.applied_actual : r.applied_official }));
    const receipts = [...billingReceipts, ...receiptRows, ...paymentRows.rows('customer', b.id)];
    const pendingPayments = paymentRows.rows('customer', b.id, 'pending');
    const t = appliedTotals(b);
    // A credit note is a real reduction of what the customer owes, on both ledgers.
    const creditTotal = t.credits;
    const paid = ledger === "actual" ? t.actualPaid : t.officialPaid;
    const total = ledger === "actual" ? t.actualTotal : t.officialTotal;
    const outstanding = round2(total - creditTotal - paid);
    const due = dueDate(b);
    return { id: b.id, partyId: b.customer_id ? String(b.customer_id) : `name:${b.customer_name}`, partyName: b.customer_name,
      invoiceNo: b.invoice_no, date: b.invoice_date, postedAt: b.posted_at, createdAt: b.created_at, dueDate: due, total, creditTotal, paid, outstanding, ledger,
      fullValue: t.actualTotal, invoiceValue: t.officialTotal, split: !!t.dual,
      receipts, credits, pendingPayments: paymentRows.rows('customer', b.id, 'pending'),
      items: JSON.parse(b.items), ...aged(outstanding, due) };
  });
}
function supplierDocuments() {
  return purchases.list({ status: 'received' }).map(p => ({
    id: p.id, partyId: String(p.supplier_id), partyName: p.supplier_name, invoiceNo: p.invoice_no, date: p.purchase_date,
    dueDate: p.due_date, total: p.total, creditTotal: p.creditTotal, paid: p.paid, outstanding: p.outstanding,
    payments: p.payments, pendingPayments: p.pendingPayments, items: p.items, credits: p.credits, ...aged(p.outstanding, p.due_date)
  }));
}
function overview(type = 'customer', ledger = 'official', user) {
  if (!['customer', 'supplier'].includes(type)) throw new HttpError(400, 'Choose customer or supplier accounts');
  assertAccountScope(type, user);
  const documents = (type === 'customer' ? customerDocuments(ledger, user) : supplierDocuments()).map(document => {
    const pending = round2(document.pendingPayments.reduce((sum, p) => sum + p.amount, 0));
    const entries = [...(document.receipts || document.payments).map(p => ({ date: p.receipt_date || p.payment_date, amount: p.amount })),
      ...document.credits.map(c => ({ date: c.credit_date || c.created_at.slice(0, 10), amount: c.amount }))].sort((a, b) => a.date.localeCompare(b.date));
    let balance = document.total, closedDate = '';
    if (document.outstanding <= 0) for (const entry of entries) {
      balance = round2(balance - entry.amount);
      if (balance <= 0) { closedDate = entry.date; break; }
    }
    return { ...document, pending, available: Math.max(0, round2(document.outstanding - pending)), closedDate };
  });
  const partyMap = new Map();
  const masters = type === 'customer' ? all(`SELECT c.id,c.name,c.phone,c.billing_address AS address FROM customers c
    ${customerOnly(user) ? `WHERE ${unregisteredCustomer}` : ''} ORDER BY c.name`) : all('SELECT id,name,phone,address FROM suppliers ORDER BY name');
  for (const p of masters) partyMap.set(String(p.id), { id: String(p.id), name: p.name, phone: p.phone || '', address: p.address || '', invoiced: 0, credits: 0, paid: 0, balance: 0, overdue: 0, documents: 0 });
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
function statement(type, id, from, to, ledger = 'official', user) {
  const data = overview(type, ledger, user);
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
  assertAccountScope('customer', user, null, [billId]);
  const amount = round2(stock.number(input.amount, 'Receipt amount', { positive: true }));
  if (amount <= 0) throw new HttpError(400, 'Receipt must be at least 0.01');
  const receiptDate = purchases.date(input.receiptDate || isoDate(), 'Receipt date');
  const reference = String(input.reference || '').trim() || 'RCPT-' + crypto.randomUUID();
  if (reference.length < 3 || reference.length > 100) throw new HttpError(400, 'Enter a receipt reference of 3–100 characters');
  return transaction(() => {
    const bill = get("SELECT id,invoice_date FROM bills WHERE id=? AND status='posted' AND deleted_at IS NULL", billId);
    if (!bill) throw new HttpError(400, 'Receipts apply only to posted sales');
    const d = customerDocuments(ledgerFor(user)).find(b => b.id === billId);
    const reserved = round2(d.pendingPayments.reduce((sum, p) => sum + p.amount, 0));
    const totals = appliedTotals(get("SELECT * FROM bills WHERE id=?", billId));
    const sides = remaining(totals);
    const free = Math.max(0, round2(Math.max(sides.official, sides.actual) - reserved));
    if (amount > free) throw new HttpError(400, 'Receipt exceeds the available balance on both ledgers');
    const applied = allocate(totals, amount, reserved);
    if (receiptDate < bill.invoice_date || receiptDate > isoDate()) throw new HttpError(400, 'Receipt date must be between invoice date and today');
    if ([...d.receipts, ...d.pendingPayments].some(p => paymentRows.references(p).includes(paymentRows.referenceKey(reference)))) throw new HttpError(409, 'This receipt reference is already recorded for this invoice');
    run(`INSERT INTO customer_receipts(bill_id,amount,receipt_date,reference,actor,created_at,ledger,applied_official,applied_actual)
      VALUES(?,?,?,?,?,?,?,?,?)`, billId, amount, receiptDate, reference, user.username, isoNow(),
      input.ledger === 'actual' ? 'actual' : 'official', applied.official, applied.actual);
    stock.audit(user, 'Customer receipt recorded', { billId, amount, reference });
    return customerDocuments(ledgerFor(user)).find(b => b.id === billId);
  });
}
function setDueDate(billId, input, user) {
  assertAccountScope('customer', user, null, [billId]);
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

const methods = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Split'];
const categories = ['Rent', 'Transport', 'Electricity', 'Staff', 'Repairs', 'Other'];
function money(value, label = 'Amount') {
  const n = stock.number(value, label, { positive: true, max: 1000000000 });
  if (n < .01 || Math.abs(round2(n) - n) > .0000001) throw new HttpError(400, `${label} must be positive with at most two decimals`);
  return round2(n);
}
function text(value, limit = 100) {
  const s = String(value || '').trim();
  if (s.length > limit) throw new HttpError(400, `Text cannot exceed ${limit} characters`);
  return s;
}
function key(value) {
  const s = String(value || '');
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(s)) throw new HttpError(400, 'A valid request ID is required');
  return s;
}
function nextReference(name, prefix) {
  const value = (get('SELECT value FROM counters WHERE name=?', name)?.value || 0) + 1;
  run('INSERT INTO counters(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, value);
  return prefix + String(value).padStart(6, '0');
}
function payment(id) {
  const p = get('SELECT * FROM account_payments WHERE id=?', id);
  if (!p) throw new HttpError(404, 'Payment not found');
  return { id: p.id, partyType: p.party_type, partyId: p.party_id, kind: 'payment', amount: p.amount,
    date: p.payment_date, method: p.method, reference: p.reference, account: p.account, parts: JSON.parse(p.parts),
    state: p.state, settledDate: p.settled_date, note: p.note, actor: p.actor, createdAt: p.created_at,
    canReverse: true, reversalReason: p.reversal_reason, reversedAt: p.reversed_at,
    allocations: all('SELECT bill_id AS billId,amount FROM account_allocations WHERE payment_id=? ORDER BY bill_id', id) };
}
function inferMethod(reference) {
  const ref = String(reference || '');
  return methods.find(m => new RegExp(m === 'Bank transfer' ? 'bank|neft|rtgs|imps' : m, 'i').test(ref)) || 'Other';
}
function history(customer = overview('customer'), supplier = overview('supplier')) {
  const result = all('SELECT id FROM account_payments ORDER BY created_at DESC').map(p => payment(p.id));
  for (const [type, data] of [['customer', customer], ['supplier', supplier]]) for (const d of data.documents) {
    for (const p of d.receipts || d.payments) if (p.source !== 'accounts') result.push({
      id: `legacy:${type}:${p.id}`, billNumber: d.invoiceNo || d.id,
      partyType: type, partyId: d.partyId, kind: 'payment', amount: p.amount,
      date: p.receipt_date || p.payment_date, method: p.method || inferMethod(p.reference), reference: p.reference,
      account: '', parts: [], state: 'confirmed', settledDate: p.receipt_date || p.payment_date,
      note: '', actor: p.actor, createdAt: p.created_at || '', canReverse: false, allocations: [{ billId: d.id, amount: p.amount }]
    });
    for (const c of d.credits) result.push({ id: `credit:${type}:${c.id}`, partyType: type, partyId: d.partyId,
      kind: 'adjustment', amount: c.amount, date: c.credit_date || c.created_at.slice(0, 10), method: 'Credit note',
      reference: c.cn_no || c.reference, account: 'Credit adjustment', parts: [], state: 'confirmed',
      settledDate: c.credit_date || c.created_at.slice(0, 10), note: c.reason, actor: c.actor || c.created_by,
      createdAt: c.created_at, canReverse: false, allocations: [{ billId: d.id, amount: c.amount }] });
  }
  return result;
}
function expenses() {
  return all('SELECT * FROM account_expenses ORDER BY expense_date DESC,created_at DESC').map(e => ({ id: e.id,
    date: e.expense_date, category: e.category, amount: e.amount, method: e.method, reference: e.reference,
    payee: e.payee, note: e.note, state: e.state, reason: e.reason, actor: e.actor, createdAt: e.created_at, cancelledAt: e.cancelled_at }));
}
function workspace(user) {
  const customers = overview('customer', ledgerFor(user), user);
  if (customerOnly(user)) {
    const suppliers = { type: 'supplier', parties: [], documents: [], totals: {}, ageing: {} };
    const parties = new Set(customers.parties.map(p => p.id)), bills = new Set(customers.documents.map(d => d.id));
    const payments = history(customers, suppliers).filter(p => p.partyType === 'customer' && parties.has(p.partyId)
      && p.allocations.every(a => bills.has(a.billId)));
    return { customerOnly: true, customers, suppliers, payments, expenses: [], categories: [], today: isoDate() };
  }
  const suppliers = overview('supplier');
  return { customers, customersActual: overview('customer', 'actual'), suppliers, payments: history(customers, suppliers), expenses: expenses(), categories, today: isoDate() };
}
function recordPayment(input, user) {
  const type = input.type;
  if (!['customer', 'supplier'].includes(type)) throw new HttpError(400, 'Choose customer or supplier');
  assertAccountScope(type, user, input.partyId, Array.isArray(input.allocations) ? input.allocations.map(a => a.billId) : []);
  const partyId = String(input.partyId || ''), amount = money(input.amount), requestId = key(input.requestId);
  const paymentDate = purchases.date(input.date, 'Payment date'), method = input.method;
  if (paymentDate > isoDate()) throw new HttpError(400, 'Payment date cannot be in the future');
  if (!methods.includes(method)) throw new HttpError(400, 'Choose a valid payment method');
  const reference = text(input.reference), note = text(input.note, 1000), account = text(input.account || (method === 'Cash' ? 'Cash in hand' : 'Business bank'));
  const state = method === 'Cheque' && input.state !== 'confirmed' ? 'pending' : 'confirmed';
  const settledDate = state === 'pending' ? '' : purchases.date(input.settledDate || paymentDate, 'Cleared date');
  if (settledDate && (settledDate < paymentDate || settledDate > isoDate())) throw new HttpError(400, 'Cleared date must be between payment date and today');
  if (!Array.isArray(input.allocations) || !input.allocations.length || input.allocations.length > 200) throw new HttpError(400, 'Choose 1–200 bills');
  const allocations = input.allocations.map(a => ({ billId: String(a.billId), amount: money(a.amount, 'Applied amount') })).sort((a, b) => a.billId.localeCompare(b.billId));
  if (new Set(allocations.map(a => a.billId)).size !== allocations.length || round2(allocations.reduce((s, a) => s + a.amount, 0)) !== amount) throw new HttpError(400, 'Bill allocations must be unique and match the payment total');
  const parts = method === 'Split' && Array.isArray(input.parts) ? input.parts.map(p => ({ method: p.method, amount: money(p.amount, 'Split amount'), reference: text(p.reference) })) : [];
  if (method === 'Split' && (!parts.length || parts.length > 8 || parts.some(p => !methods.slice(0, 4).includes(p.method)) || round2(parts.reduce((s, p) => s + p.amount, 0)) !== amount)) throw new HttpError(400, 'Split amounts must match the payment total');
  const payload = JSON.stringify({ type, partyId, amount, paymentDate, method, reference, note, account, state, settledDate, allocations, parts });
  return transaction(() => {
    const previous = get('SELECT id,request_body FROM account_payments WHERE request_id=?', requestId);
    if (previous) {
      if (previous.request_body !== payload) throw new HttpError(409, 'This request ID was used for a different payment');
      return payment(previous.id);
    }
    const data = overview(type, type === 'customer' ? ledgerFor(user) : 'official');
    const appliedSplits = new Map();
    if (!data.parties.some(p => p.id === partyId)) throw new HttpError(400, 'Account not found');
    for (const a of allocations) {
      const d = data.documents.find(d => d.id === a.billId && d.partyId === partyId);
      if (!d) throw new HttpError(400, 'Each bill must belong to this exact account');
      if (type === 'supplier') {
        if (a.amount > supplierHeadroom(a.billId)) throw new HttpError(409, 'An amount exceeds the available bill balance. Refresh the account.');
        appliedSplits.set(a.billId, { official: a.amount, actual: a.amount });
      } else {
        const totals = appliedTotals(get("SELECT * FROM bills WHERE id=?", a.billId));
        const sides = remaining(totals);
        if (a.amount > round2(Math.max(sides.official, sides.actual) - d.pending)) throw new HttpError(409, 'An amount exceeds the available bill balance. Refresh the account.');
        appliedSplits.set(a.billId, allocate(totals, a.amount));
      }
      if (paymentDate < d.date) throw new HttpError(400, 'Payment date cannot precede the bill date');
    }
    if (reference && get("SELECT id FROM account_payments WHERE party_type=? AND party_id=? AND reference=? COLLATE NOCASE AND state<>'reversed'", type, partyId, reference)) throw new HttpError(409, 'This reference is already recorded for this account');
    const incoming = paymentRows.references({ reference, parts });
    const used = new Set(data.documents.filter(d => d.partyId === partyId)
      .flatMap(d => [...(d.receipts || d.payments), ...d.pendingPayments]).flatMap(paymentRows.references));
    if (incoming.some(r => used.has(r))) throw new HttpError(409, 'This transaction reference is already recorded for this account');
    const id = nextReference('account_payment', type === 'customer' ? 'RCPT-' : 'PAY-');
    run(`INSERT INTO account_payments(id,request_id,request_body,party_type,party_id,amount,payment_date,method,reference,account,parts,state,settled_date,note,actor,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, requestId, payload, type, partyId, amount, paymentDate, method, reference, account, JSON.stringify(parts), state, settledDate, note, user.username, isoNow());
    for (const a of allocations) {
      const split = appliedSplits.get(a.billId);
      run(`INSERT INTO account_allocations(payment_id,bill_id,amount,ledger,applied_official,applied_actual)
        VALUES(?,?,?,?,?,?)`, id, a.billId, a.amount, type === 'customer' ? (input.ledger || ledgerFor(user)) : 'official', split.official, split.actual);
    }
    stock.audit(user, 'Account payment recorded', { id, type, partyId, amount, method, state, allocations });
    return payment(id);
  });
}
function clearPayment(id, input, user) {
  const cleared = purchases.date(input.date, 'Cleared date');
  return transaction(() => {
    const p = payment(id);
    assertAccountScope(p.partyType, user, p.partyId, p.allocations.map(a => a.billId));
    if (p.state === 'confirmed' && p.settledDate === cleared) return p;
    if (p.state !== 'pending') throw new HttpError(409, 'Only a pending cheque can be cleared');
    if (cleared < p.date || cleared > isoDate()) throw new HttpError(400, 'Cleared date must be between payment date and today');
    const documents = overview(p.partyType, p.partyType === 'customer' ? ledgerFor(user) : 'official').documents;
    for (const a of p.allocations) {
      const d = documents.find(d => d.id === a.billId && d.partyId === p.partyId);
      if (!d || a.amount > d.outstanding) throw new HttpError(409, 'The bill balance changed. Review this cheque before clearance.');
    }
    run("UPDATE account_payments SET state='confirmed',settled_date=? WHERE id=?", cleared, id);
    stock.audit(user, 'Cheque cleared', { id, cleared });
    return payment(id);
  });
}
function reversePayment(id, input, user) {
  const reason = text(input.reason, 300);
  if (!reason) throw new HttpError(400, 'Enter the reversal reason');
  return transaction(() => {
    const p = payment(id);
    assertAccountScope(p.partyType, user, p.partyId, p.allocations.map(a => a.billId));
    if (p.state === 'reversed') return p;
    run("UPDATE account_payments SET state='reversed',reversal_reason=?,reversed_at=? WHERE id=?", reason, isoNow(), id);
    stock.audit(user, 'Account payment reversed', { id, reason, previousState: p.state });
    return payment(id);
  });
}
function changeDueDate(type, id, input, user) {
  if (!['customer', 'supplier'].includes(type)) throw new HttpError(400, 'Choose customer or supplier');
  assertAccountScope(type, user, null, [id]);
  const due = purchases.date(input.dueDate, 'Due date'), reason = text(input.reason, 300);
  if (!reason) throw new HttpError(400, 'Enter a reason');
  return transaction(() => {
    const d = overview(type).documents.find(d => d.id === id);
    if (!d) throw new HttpError(404, 'Posted bill not found');
    if (due < d.date) throw new HttpError(400, 'Due date cannot precede the bill date');
    if (type === 'supplier') run('UPDATE purchases SET due_date=?,updated_at=? WHERE id=?', due, isoNow(), id);
    else run(`INSERT INTO bill_due_dates(bill_id,due_date,actor,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(bill_id) DO UPDATE SET due_date=excluded.due_date,actor=excluded.actor,updated_at=excluded.updated_at`, id, due, user.username, isoNow());
    stock.audit(user, 'Account due date changed', { type, id, from: d.dueDate, due, reason });
    return { id, dueDate: due };
  });
}
function creditBill(input, user) {
  const type = input.type;
  if (!['customer', 'supplier'].includes(type)) throw new HttpError(400, 'Choose customer or supplier');
  assertAccountScope(type, user, input.partyId, [input.billId]);
  const amount = money(input.amount), creditDate = purchases.date(input.date, 'Credit date');
  const reference = text(input.reference, type === 'customer' ? 16 : 100), reason = text(input.reason, 300);
  if (reference.length < 3 || reason.length < 5) throw new HttpError(400, 'Enter a credit reference (at least 3 characters) and reason (at least 5 characters)');
  return transaction(() => {
    const d = overview(type, type === 'customer' ? ledgerFor(user) : 'official').documents.find(d => d.id === input.billId && d.partyId === String(input.partyId));
    if (!d) throw new HttpError(404, 'Bill not found for this account');
    if (amount > (type === 'supplier' ? supplierHeadroom(d.id) : d.available)) throw new HttpError(409, 'Credit exceeds the available bill balance');
    if (creditDate < d.date || creditDate > isoDate()) throw new HttpError(400, 'Credit date must be between bill date and today');
    let id;
    if (type === 'customer') {
      if (get('SELECT id FROM credit_notes WHERE cn_no=? COLLATE NOCASE', reference)) throw new HttpError(409, 'Credit note number already exists');
      id = 'CN-' + crypto.randomUUID();
      run('INSERT INTO credit_notes(id,bill_id,cn_no,amount,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)', id, d.id, reference, amount, reason, user.username, creditDate + 'T12:00:00.000Z');
    } else {
      if (get('SELECT id FROM purchase_credits WHERE purchase_id=? AND reference=? COLLATE NOCASE', d.id, reference)) throw new HttpError(409, 'Credit reference already exists for this bill');
      id = Number(run('INSERT INTO purchase_credits(purchase_id,amount,credit_date,reference,reason,actor,created_at) VALUES(?,?,?,?,?,?,?)', d.id, amount, creditDate, reference, reason, user.username, isoNow()).lastInsertRowid);
    }
    stock.audit(user, 'Account credit note recorded', { type, billId: d.id, id, amount, reference, reason });
    return { id: `credit:${type}:${id}` };
  });
}
function saveExpense(input, user) {
  const requestId = key(input.requestId), amount = money(input.amount), expenseDate = purchases.date(input.date, 'Expense date');
  if (!categories.includes(input.category) || !methods.slice(0, 4).includes(input.method)) throw new HttpError(400, 'Choose a valid category and payment method');
  if (expenseDate > isoDate()) throw new HttpError(400, 'Expense date cannot be in the future');
  const reference = text(input.reference), payee = text(input.payee, 120), note = text(input.note, 1000);
  const payload = JSON.stringify({ amount, expenseDate, category: input.category, method: input.method, reference, payee, note });
  return transaction(() => {
    const old = get('SELECT id,request_body FROM account_expenses WHERE request_id=?', requestId);
    if (old) {
      if (old.request_body !== payload) throw new HttpError(409, 'Request ID already used for another expense');
      return expenses().find(e => e.id === old.id);
    }
    if (reference && get("SELECT id FROM account_expenses WHERE reference=? COLLATE NOCASE AND state='paid'", reference)) throw new HttpError(409, 'Expense reference already recorded');
    const id = nextReference('account_expense', 'EXP-');
    run('INSERT INTO account_expenses(id,request_id,request_body,expense_date,category,amount,method,reference,payee,note,actor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, requestId, payload, expenseDate, input.category, amount, input.method, reference, payee, note, user.username, isoNow());
    stock.audit(user, 'Expense recorded', { id, amount, category: input.category, method: input.method });
    return expenses().find(e => e.id === id);
  });
}
function cancelExpense(id, input, user) {
  const reason = text(input.reason, 300);
  if (!reason) throw new HttpError(400, 'Enter a cancellation reason');
  return transaction(() => {
    const e = get('SELECT * FROM account_expenses WHERE id=?', id);
    if (!e) throw new HttpError(404, 'Expense not found');
    if (e.state === 'paid') {
      run("UPDATE account_expenses SET state='cancelled',reason=?,cancelled_at=? WHERE id=?", reason, isoNow(), id);
      stock.audit(user, 'Expense cancelled', { id, reason });
    }
    return expenses().find(e => e.id === id);
  });
}
module.exports = { dueDate, overview, statement, receipt, setDueDate, workspace, recordPayment,
  clearPayment, reversePayment, changeDueDate, creditBill, saveExpense, cancelExpense, ledgerFor };
