"use strict";
const { all } = require('./db');
// Shared by Purchases and Accounts so both modules show the same settled balance.
function rows(type, billId, state = 'confirmed') {
  return all(`SELECT p.*, a.amount AS allocated_amount FROM account_allocations a
    JOIN account_payments p ON p.id=a.payment_id
    WHERE p.party_type=? AND a.bill_id=? AND p.state=? ORDER BY p.payment_date,p.id`, type, billId, state)
    .map(p => ({ ...p, amount: p.allocated_amount, totalAmount: p.amount,
      receipt_date: p.settled_date || p.payment_date, payment_date: p.settled_date || p.payment_date,
      parts: JSON.parse(p.parts), source: 'accounts' }));
}
function referenceKey(reference) {
  return String(reference || '').trim().replace(/^(?:Billing\s+)?(?:Cash|UPI|Card|Bank transfer|Cheque|Split)\s*[·:]\s*/i, '').toLowerCase();
}
function references(payment) {
  return [payment.reference, ...(payment.parts || []).map(p => p.reference)].map(referenceKey).filter(Boolean);
}
module.exports = { rows, referenceKey, references };
