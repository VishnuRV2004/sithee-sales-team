import { esc, amountInWords, documentWatermark } from '../ui.js';

// Account amounts are integer paise, including allocation and split amounts.
export function accountReceipt({ event: e, party: p, company: c = {}, allocations, number, numberLabel }) {
  const money = n => '₹' + (n / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = s => s ? new Date(s.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const adjustment = e.kind === 'adjustment';
  const title = adjustment ? 'Credit note' : p.type === 'customer' ? 'Payment receipt' : 'Payment voucher';
  const status = e.state === 'pending' ? 'Pending clearance' : e.state === 'reversed' ? 'Reversed' : 'Confirmed';
  const field = (label, value) => `<div><dt>${label}</dt><dd>${esc(value || '—')}</dd></div>`;
  const rupees = Math.floor(e.amount / 100), paise = e.amount % 100;
  const words = amountInWords(rupees).replace(/ Rupees Only$/, '') + ' Rupees' + (paise ? ' and ' + amountInWords(paise).replace(/ Rupees Only$/, '') + ' Paise' : '') + ' Only';
  const applied = allocations.reduce((sum, a) => sum + a.amount, 0);
  return `<article class="receipt-paper collection-receipt" id="receipt-paper">
    ${documentWatermark}
    <header class="receipt-header"><div class="receipt-company"><img src="/assets/sithee-logo.webp" alt="Sithee" width="110" height="64"><div><h3>${esc(c.legalName || 'Sithee Foods')}</h3><p>${esc([c.address1, c.address2, c.city, c.pin].filter(Boolean).join(', '))}</p><p>${c.gstin ? 'GSTIN: ' + esc(c.gstin) : ''}${c.phone ? ' · Ph: ' + esc(c.phone) : ''}</p></div></div><div class="receipt-document"><h2>${title}</h2><p>${esc(numberLabel)}: <strong>${esc(number)}</strong></p><p>Date: <strong>${date(e.date)}</strong></p><span class="receipt-status">${status}</span></div></header>
    <section class="receipt-party"><span>${adjustment ? 'Account' : p.type === 'customer' ? 'Received from' : 'Paid to'}</span><h3>${esc(p.name)}</h3><p>${esc([p.city, p.phone].filter(Boolean).join(' · '))}</p></section>
    <dl class="receipt-details">${field('Payment method', e.method)}${field('Payment reference', e.reference)}${field('Account', e.account || (adjustment ? 'Credit adjustment' : '—'))}${field('Cleared date', date(e.settledDate))}</dl>
    <section class="receipt-allocation"><h4>${adjustment ? 'Credit applied against' : 'Payment applied against'}</h4><table><thead><tr><th scope="col">#</th><th scope="col">Bill number</th><th scope="col">Credit closed on</th><th scope="col" class="end">Amount applied</th></tr></thead><tbody>${allocations.map((a, i) => `<tr><td>${i + 1}</td><td>${esc(a.no)}</td><td>${date(a.closed)}</td><td class="end">${money(a.amount)}</td></tr>`).join('') || '<tr><td colspan="4">No bill allocations</td></tr>'}</tbody><tfoot><tr><th colspan="3" scope="row">Total applied</th><td class="end">${money(applied)}</td></tr></tfoot></table></section>
    ${e.parts?.length ? `<section class="receipt-split"><h4>Payment breakdown</h4>${e.parts.map(part => `<p>${esc(part.method)}${part.reference ? ' · ' + esc(part.reference) : ''}<strong>${money(part.amount)}</strong></p>`).join('')}</section>` : ''}
    <section class="receipt-total"><div><span>Amount in words</span><p>${esc(words)}</p>${e.amount > applied ? `<small>Unallocated account credit: ${money(e.amount - applied)}</small>` : ''}</div><div><span>${adjustment ? 'Credit amount' : e.state === 'pending' ? 'Amount pending' : e.state === 'reversed' ? 'Reversed amount' : p.type === 'customer' ? 'Amount received' : 'Amount paid'}</span><strong>${money(e.amount)}</strong></div></section>
    ${e.note ? `<p class="receipt-note"><b>Note:</b> ${esc(e.note)}</p>` : ''}
    ${e.state === 'pending' ? '<p class="receipt-note">Provisional receipt — subject to cheque clearance. The bill balance remains outstanding until clearance.</p>' : ''}
    ${e.state === 'reversed' ? `<p class="receipt-note">Reversed: ${esc(e.reversalReason)} · ${date(e.reversedAt)}. Original record retained; this receipt is no longer valid.</p>` : ''}
    <footer class="receipt-signatures"><div><span>${p.type === 'customer' ? 'Payer’s signature' : 'Recipient’s signature'}</span></div><div><b>For ${esc(c.legalName || 'Sithee Foods')}</b><span>Authorised signatory</span></div></footer>
    <p class="receipt-footer">${adjustment ? 'Credit adjustment record.' : 'Payment acknowledgement against the bills listed above.'} Please retain this document for your records.</p>
  </article>`;
}
