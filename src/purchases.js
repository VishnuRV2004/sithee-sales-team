"use strict";

const { get, all, run, transaction, nextCounter } = require('./db');
const { HttpError } = require('./http');
const { isoNow, isoDate, round2, validateGstin, STATES } = require('./util');
const { computeInvoice } = require('./gst/tax');
const { getCompany } = require('./settings');
const stock = require('./inventory');
const accountPayments = require('./account-payment-rows');

function date(value, label = 'Date') {
  const s = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s) {
    throw new HttpError(400, `${label} must be a valid YYYY-MM-DD date`);
  }
  return s;
}
function saveSupplier(input, user, id) {
  const existing = id ? get('SELECT * FROM suppliers WHERE id=?', id) : null;
  if (id && !existing) throw new HttpError(404, 'Supplier not found');
  const data = { ...existing, ...input };
  const name = String(data.name || '').trim();
  const gstin = String(data.gstin || '').trim().toUpperCase();
  let state = String(data.state_code || getCompany().stateCode);
  if (name.length < 3 || name.length > 120) throw new HttpError(400, 'Supplier name must be 3–120 characters');
  if (gstin) { const valid = validateGstin(gstin); if (!valid.ok) throw new HttpError(400, 'GSTIN: ' + valid.error); state = valid.stateCode; }
  if (!STATES[state]) throw new HttpError(400, 'Choose a valid supplier state');
  if (get('SELECT id FROM suppliers WHERE name=? COLLATE NOCASE AND id<>?', name, Number(id) || 0)) throw new HttpError(409, 'Supplier already exists');
  const email = String(data.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  return transaction(() => {
    const values = [name, gstin, state, String(data.address || '').slice(0, 400), String(data.phone || '').slice(0, 25), email.slice(0, 120)];
    let supplierId = id;
    if (id) run('UPDATE suppliers SET name=?,gstin=?,state_code=?,address=?,phone=?,email=? WHERE id=?', ...values, id);
    else supplierId = Number(run('INSERT INTO suppliers(name,gstin,state_code,address,phone,email,created_at) VALUES(?,?,?,?,?,?,?)', ...values, isoNow()).lastInsertRowid);
    stock.audit(user, id ? 'Supplier updated' : 'Supplier added', { supplierId, name });
    return get('SELECT * FROM suppliers WHERE id=?', supplierId);
  });
}
function suppliers() {
  return all(`SELECT s.*, COALESCE((SELECT SUM(total) FROM purchases WHERE supplier_id=s.id AND status='received'),0) AS purchased,
    (COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp JOIN purchases p ON pp.purchase_id=p.id WHERE p.supplier_id=s.id),0)
      + COALESCE((SELECT SUM(a.amount) FROM account_allocations a JOIN account_payments ap ON ap.id=a.payment_id
        JOIN purchases p ON p.id=a.bill_id WHERE ap.party_type='supplier' AND ap.state='confirmed' AND p.supplier_id=s.id),0)) AS paid,
    COALESCE((SELECT SUM(pc.amount) FROM purchase_credits pc JOIN purchases p ON pc.purchase_id=p.id WHERE p.supplier_id=s.id),0) AS credits
    FROM suppliers s ORDER BY s.name`).map(s => ({ ...s, outstanding: round2(s.purchased - s.paid - s.credits) }));
}
function serialize(p) {
  const payments = [...all('SELECT * FROM purchase_payments WHERE purchase_id=? ORDER BY payment_date,id', p.id), ...accountPayments.rows('supplier', p.id)];
  const pendingPayments = accountPayments.rows('supplier', p.id, 'pending');
  const credits = all('SELECT * FROM purchase_credits WHERE purchase_id=? ORDER BY credit_date,id', p.id);
  const paid = round2(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const creditTotal = round2(credits.reduce((sum, credit) => sum + credit.amount, 0));
  return { ...p, items: JSON.parse(p.items), payments, pendingPayments, credits, creditTotal, paid, outstanding: p.status === 'received' ? round2(p.total - paid - creditTotal) : 0 };
}
function find(id) {
  const p = get('SELECT * FROM purchases WHERE id=?', id);
  if (!p) throw new HttpError(404, 'Purchase not found');
  return p;
}
function list(query = {}) {
  const where = [], params = [];
  if (query.status) { where.push('status=?'); params.push(query.status); }
  if (query.from) { where.push('purchase_date>=?'); params.push(date(query.from)); }
  if (query.to) { where.push('purchase_date<=?'); params.push(date(query.to)); }
  return all(`SELECT * FROM purchases ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY purchase_date DESC,created_at DESC`, ...params).map(serialize);
}
function invoiceInUse(supplierId, invoiceNo, purchaseId, includeDrafts = false) {
  if (!invoiceNo) return false;
  return Boolean(get(`SELECT 1 FROM purchases
    WHERE supplier_id=? AND invoice_no=? COLLATE NOCASE AND id<>?
      AND status IN ('received', ?)`, supplierId, invoiceNo, purchaseId || '', includeDrafts ? 'draft' : 'received'));
}
function save(input, user, id) {
  const existing = id ? find(id) : null;
  if (existing && existing.status !== 'draft') throw new HttpError(409, 'Only draft purchases can be edited');
  const supplier = get('SELECT * FROM suppliers WHERE id=?', Number(input.supplierId));
  if (!supplier) throw new HttpError(400, 'Choose a supplier');
  const purchaseDate = date(input.purchaseDate || isoDate(), 'Purchase date');
  if (purchaseDate > isoDate()) throw new HttpError(400, 'Purchase date cannot be in the future');
  const dueDate = input.dueDate ? date(input.dueDate, 'Due date') : '';
  if (dueDate && dueDate < purchaseDate) throw new HttpError(400, 'Due date cannot precede purchase date');
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) throw new HttpError(400, 'Add 1–50 purchase lines');
  const seen = new Set();
  const lines = input.items.map(line => {
    const p = stock.product(Number(line.productId));
    if (seen.has(p.id)) throw new HttpError(400, 'Each product can appear only once in a purchase');
    seen.add(p.id);
    const qty = stock.quantity(stock.number(line.qty, 'Purchase quantity', { positive: true, max: 1000000 }));
    if (!qty) throw new HttpError(400, 'Purchase quantity must be at least 0.001');
    const rate = stock.number(line.inclusiveRate ?? line.rate, 'Purchase unit cost', { max: 10000000 });
    return { productId: p.id, description: p.name, hsn: p.hsn, unit: p.unit, qty, rate, gstRate: p.gst_rate,
      ...(line.inclusiveRate == null ? {} : { inclusiveRate: rate }) };
  });
  const computed = computeInvoice(lines, { supplierStateCode: supplier.state_code, placeOfSupply: getCompany().stateCode });
  const purchaseId = id || `PUR-${String(nextCounter('purchase')).padStart(5, '0')}`;
  const invoiceNo = String(input.invoiceNo || '').trim().slice(0, 60);
  const notes = String(input.notes || '').trim().slice(0, 1000);
  const now = isoNow();
  return transaction(() => {
    if (id && find(id).status !== 'draft') throw new HttpError(409, 'Only draft purchases can be edited');
    if (invoiceInUse(supplier.id, invoiceNo, id, true)) {
      throw new HttpError(409, 'This supplier bill number is already in use. Enter a different number.');
    }
    const values = [supplier.id, supplier.name, supplier.state_code, supplier.gstin, invoiceNo, purchaseDate, dueDate,
      JSON.stringify(computed.items), computed.taxable, computed.cgst, computed.sgst, computed.igst, computed.roundOff, computed.total, notes, now];
    if (id) run(`UPDATE purchases SET supplier_id=?,supplier_name=?,supplier_state=?,supplier_gstin=?,invoice_no=?,purchase_date=?,due_date=?,
      items=?,taxable=?,cgst=?,sgst=?,igst=?,round_off=?,total=?,notes=?,updated_at=? WHERE id=?`, ...values, id);
    else run(`INSERT INTO purchases(supplier_id,supplier_name,supplier_state,supplier_gstin,invoice_no,purchase_date,due_date,
      items,taxable,cgst,sgst,igst,round_off,total,notes,updated_at,id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ...values, purchaseId, user.username, now);
    stock.audit(user, id ? 'Purchase draft updated' : 'Purchase draft created', { purchaseId });
    return serialize(find(purchaseId));
  });
}
function receive(id, user) {
  return transaction(() => {
    const p = find(id);
    if (p.status !== 'draft') throw new HttpError(409, 'Only draft purchases can be received');
    if (!p.invoice_no) throw new HttpError(400, 'Enter the supplier invoice number before receiving');
    if (invoiceInUse(p.supplier_id, p.invoice_no, p.id)) {
      throw new HttpError(409, 'This supplier invoice has already been received');
    }
    for (const line of JSON.parse(p.items)) {
      if (stock.product(line.productId).unit !== line.unit) throw new HttpError(409, 'A product unit has changed; edit and save the purchase draft before receiving');
      stock.movement(line.productId, line.qty, line.rate, 'purchase', p.id, `Receipt ${p.id} / ${p.invoice_no}`, user);
    }
    const now = isoNow();
    run("UPDATE purchases SET status='received',received_at=?,updated_at=? WHERE id=?", now, now, id);
    stock.audit(user, 'Purchase received', { purchaseId: id, supplier: p.supplier_name, total: p.total });
    return serialize(find(id));
  });
}
function cancel(id, user) {
  return transaction(() => {
    if (find(id).status !== 'draft') throw new HttpError(409, 'Only draft purchases can be cancelled');
    run("UPDATE purchases SET status='cancelled',updated_at=? WHERE id=?", isoNow(), id);
    stock.audit(user, 'Purchase cancelled', { purchaseId: id });
    return serialize(find(id));
  });
}
function pay(id, input, user) {
  const amount = round2(stock.number(input.amount, 'Payment amount', { positive: true }));
  if (amount <= 0) throw new HttpError(400, 'Payment must be at least 0.01');
  const paymentDate = date(input.paymentDate || isoDate(), 'Payment date');
  const reference = String(input.reference || '').trim() || 'PAY-' + require('node:crypto').randomUUID();
  if (reference.length < 3 || reference.length > 100) throw new HttpError(400, 'Enter a payment reference of 3–100 characters');
  return transaction(() => {
    const p = serialize(find(id));
    if (p.status !== 'received') throw new HttpError(409, 'Receive the purchase before recording payment');
    if (paymentDate < p.purchase_date || paymentDate > isoDate()) throw new HttpError(400, 'Payment date must be between purchase date and today');
    const reserved = round2(p.pendingPayments.reduce((sum, payment) => sum + payment.amount, 0));
    if (amount > round2(p.outstanding - reserved)) throw new HttpError(400, 'Payment exceeds the available outstanding amount');
    if ([...p.payments, ...p.pendingPayments].some(payment => accountPayments.references(payment).includes(accountPayments.referenceKey(reference)))) {
      throw new HttpError(409, 'This payment reference is already recorded for this purchase');
    }
    run('INSERT INTO purchase_payments(purchase_id,amount,payment_date,reference,actor,created_at) VALUES(?,?,?,?,?,?)',
      id, amount, paymentDate, reference, user.username, isoNow());
    stock.audit(user, 'Purchase payment recorded', { purchaseId: id, amount, reference });
    return serialize(find(id));
  });
}

function credit(id, input, user) {
  const amount = round2(stock.number(input.amount, 'Credit amount', { positive: true }));
  const creditDate = date(input.creditDate || isoDate(), 'Credit date');
  const reference = String(input.reference || '').trim();
  const reason = String(input.reason || '').trim();
  if (amount <= 0) throw new HttpError(400, 'Credit must be at least 0.01');
  if (reference.length < 3 || reference.length > 100 || reason.length < 5 || reason.length > 300) throw new HttpError(400, 'Enter a reference (3–100 characters) and reason (5–300 characters)');
  return transaction(() => {
    const p = serialize(find(id));
    if (p.status !== 'received') throw new HttpError(409, 'Supplier credits apply to received purchases');
    if (creditDate < p.purchase_date || creditDate > isoDate()) throw new HttpError(400, 'Credit date must be between purchase date and today');
    if (amount > round2(p.total - p.creditTotal)) throw new HttpError(400, 'Credits cannot exceed the purchase value');
    if (get('SELECT id FROM purchase_credits WHERE purchase_id=? AND reference=? COLLATE NOCASE', id, reference)) throw new HttpError(409, 'This supplier credit reference is already recorded');
    run('INSERT INTO purchase_credits(purchase_id,amount,credit_date,reference,reason,actor,created_at) VALUES(?,?,?,?,?,?,?)', id, amount, creditDate, reference, reason, user.username, isoNow());
    stock.audit(user, 'Supplier credit recorded', { purchaseId: id, amount, reference, reason });
    return serialize(find(id));
  });
}

module.exports = { date, saveSupplier, suppliers, serialize, find, list, save, receive, cancel, pay, credit };
