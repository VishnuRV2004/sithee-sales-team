import { esc, openModal, toast, icon, todayISO, money2 } from './ui.js';
import { post } from './api.js';

export const qty = n => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
export const canWrite = ctx => ['l1', 'admin'].includes(ctx.state.user.role);
export const field = (label, name, value = '', type = 'text', attrs = '') => `<label class="field"><span>${esc(label)}</span><input class="input" name="${esc(name)}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
export const select = (label, name, options, attrs = '') => `<label class="field"><span>${esc(label)}</span><select class="select" name="${esc(name)}" ${attrs}>${options}</select></label>`;
export const option = (value, label, chosen) => `<option value="${esc(value)}" ${String(value) === String(chosen) ? 'selected' : ''}>${esc(label)}</option>`;
export const tabs = (items, active) => `<nav class="ops-tabs no-print" aria-label="Module sections">${items.map(i => `<a class="btn ${active === i.key ? 'btn-primary' : ''}" href="${i.href}" ${active === i.key ? 'aria-current="page"' : ''}>${esc(i.label)}</a>`).join('')}</nav>`;
export const table = (headers, rows, empty = 'No records yet') => rows.length ? `<div class="table-wrap"><table class="table"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<div class="empty">${esc(empty)}</div>`;
export const kpi = (label, value, sub = '') => `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${esc(sub)}</div></div>`;
export function formModal({ title, body, submit = 'Save', onSubmit, size = '' }) {
  const previousFocus = document.activeElement;
  const id = 'ops-form-' + Math.random().toString(36).slice(2);
  const modal = openModal({ title, size,
    body: `<form id="${id}"><div class="form-error" role="alert" data-error hidden></div>${body}</form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn btn-primary" type="submit" form="${id}">${esc(submit)}</button>`,
    onClose: () => { if (previousFocus?.isConnected) previousFocus.focus(); } });
  const form = modal.root.querySelector('form');
  modal.root.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const controls = [...modal.root.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]')].filter(el => el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  });
  form.onsubmit = async e => {
    e.preventDefault();
    const button = modal.root.querySelector('[type=submit]');
    const error = modal.root.querySelector('[data-error]');
    button.disabled = true; error.hidden = true;
    try { await onSubmit(Object.fromEntries(new FormData(form)), form); modal.close(); }
    catch (err) { error.textContent = err.message; error.hidden = false; error.scrollIntoView({ block: 'nearest' }); }
    finally { button.disabled = false; }
  };
  queueMicrotask(() => form.querySelector('input,select,textarea')?.focus());
  return { ...modal, form };
}
export function paymentDialog(type, doc, refresh) {
  const customer = type === 'customer';
  formModal({ title: `${customer ? 'Record receipt' : 'Record payment'} · ${doc.invoiceNo || doc.invoice_no || doc.id}`,
    submit: customer ? 'Record receipt' : 'Record payment',
    body: `<p class="help-note">Outstanding ${money2(doc.outstanding)}</p><div class="form-grid">${field('Amount', 'amount', doc.outstanding, 'number', 'min="0.01" step="0.01" required')}${field('Date', customer ? 'receiptDate' : 'paymentDate', todayISO(), 'date', 'required')}${field('Bank / cash reference', 'reference', '', 'text', 'required minlength="3" maxlength="100"')}</div>`,
    onSubmit: async values => { await post(customer ? `/api/accounts/receipts/${doc.id}` : `/api/purchases/${doc.id}/payments`, values); toast(customer ? 'Receipt recorded' : 'Payment recorded'); await refresh(); }
  });
}
export function creditDialog(doc, refresh) {
  formModal({ title: `Supplier credit · ${doc.invoiceNo || doc.invoice_no || doc.id}`, submit: 'Record supplier credit',
    body: `<p class="help-note">This records a financial credit. Record returned goods separately as a stock adjustment.</p><div class="form-grid">${field('Credit amount', 'amount', '', 'number', 'min="0.01" step="0.01" required')}${field('Credit date', 'creditDate', todayISO(), 'date', 'required')}${field('Supplier credit reference', 'reference', '', 'text', 'required minlength="3" maxlength="100"')}${field('Reason', 'reason', '', 'text', 'required minlength="5" maxlength="300"')}</div>`,
    onSubmit: async values => { await post(`/api/purchases/${doc.id}/credits`, values); toast('Supplier credit recorded'); await refresh(); }
  });
}
export function bindSearch(root, input, rows, count) {
  const el = root.querySelector(input);
  if (!el) return;
  el.oninput = () => {
    let visible = 0;
    root.querySelectorAll(rows).forEach(row => { row.hidden = !row.textContent.toLowerCase().includes(el.value.trim().toLowerCase()); if (!row.hidden) visible++; });
    if (count) root.querySelector(count).textContent = `${visible} records`;
  };
}
export async function exported(action) { try { await action(); toast('CSV exported'); } catch (e) { toast(e.message, 'err'); } }
export { esc, toast, icon, todayISO, money2 };
