import { esc, openModal, toast, icon, todayISO, money2 } from './ui.js';
import { post } from './api.js';
import { activityPeriods } from './operations-overview.js';
import { prefixSearch } from './list-search.js';

export const qty = n => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
export const canWrite = ctx => ['l1', 'admin'].includes(ctx.state.user.role);
export const field = (label, name, value = '', type = 'text', attrs = '') => `<label class="field"><span>${esc(label)}</span><input class="input" name="${esc(name)}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
export const select = (label, name, options, attrs = '') => `<label class="field"><span>${esc(label)}</span><select class="select" name="${esc(name)}" ${attrs}>${options}</select></label>`;
export const option = (value, label, chosen) => `<option value="${esc(value)}" ${String(value) === String(chosen) ? 'selected' : ''}>${esc(label)}</option>`;
export const tabs = (items, active) => `<nav class="ops-tabs no-print" aria-label="Module sections">${items.map(i => `<a class="btn ${active === i.key ? 'btn-primary' : ''}" href="${esc(i.href)}" ${active === i.key ? 'aria-current="page"' : ''}>${esc(i.label)}</a>`).join('')}</nav>`;
export const table = (headers, rows, empty = 'No records yet') => rows.length ? `<div class="table-wrap"><table class="table"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<div class="empty">${esc(empty)}</div>`;
export const kpi = (label, value, sub = '') => `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${esc(sub)}</div></div>`;
export const simpleHeader = (title, help, actions = '') => `<div class="page-head"><div><h1 class="page-title">${esc(title)}</h1><p class="page-sub">${esc(help)}</p></div><div class="btn-row no-print">${actions}</div></div>`;
export const simpleSteps = labels => `<ol class="simple-steps no-print" aria-label="How this page works">${labels.map((label, index) => `<li><span>${index + 1}</span>${esc(label)}</li>`).join('')}</ol>`;
export const simpleEmpty = (title, help = '') => `<div class="simple-empty"><h3>${esc(title)}</h3>${help ? `<p>${esc(help)}</p>` : ''}</div>`;
export const signedMoney = n => (Number(n) < 0 ? '−' : '') + money2(Math.abs(Number(n) || 0));

export function activityPeriodSelect(period, extraOptions = '') {
  return select('Activity period', 'period', activityPeriods.map(([key, label]) => option(key, label, period)).join('') + extraOptions);
}

export function workspaceToolbar(navigation, controls) {
  return `<div class="ops-toolbar no-print">
    ${navigation}
    <div class="ops-toolbar-actions">${controls}</div>
  </div>`;
}

export function slideWorkspaceTab(tab, start) {
  if (!tab || !start?.width) return;
  const end = tab.getBoundingClientRect();
  if (!end.width) return;
  tab.style.setProperty('--ops-tab-start', `translate(${start.x - end.x}px, ${start.y - end.y}px) scaleX(${start.width / end.width})`);
  tab.classList.add('ops-tab-slide');
}

export function renderWorkspace(root, markup) {
  const tabsSelector = '.ops-toolbar .ops-tabs a';
  const oldTabs = Array.from(root.querySelectorAll(tabsSelector));
  const previous = oldTabs.findIndex(tab => tab.getAttribute('aria-current') === 'page');
  const tabWasFocused = oldTabs.includes(document.activeElement);
  root.innerHTML = markup;
  const newTabs = Array.from(root.querySelectorAll(tabsSelector));
  const active = newTabs.find(tab => tab.getAttribute('aria-current') === 'page');
  if (newTabs[previous] !== active) slideWorkspaceTab(active, newTabs[previous]?.getBoundingClientRect());
  if (tabWasFocused) active?.focus({ preventScroll: true });
}

export function formModal({ title, body, submit = 'Save', onSubmit, size = '', onClose }) {
  const previousFocus = document.activeElement;
  const id = 'ops-form-' + Math.random().toString(36).slice(2);
  const modal = openModal({ title, size: `${size} simple-dialog`,
    body: `<form id="${id}"><div class="form-error" role="alert" data-error hidden></div>${body}</form>`,
    footer: `<button class="btn" data-close>Cancel</button><button class="btn btn-primary" type="submit" form="${id}">${esc(submit)}</button>`,
    onClose: () => { if (previousFocus?.isConnected) previousFocus.focus(); onClose?.(); } });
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
  formModal({ title: `${customer ? 'Money received' : 'Payment made'} · ${doc.invoiceNo || doc.invoice_no || doc.id}`,
    submit: customer ? 'Save money received' : 'Save payment',
    body: `<p class="simple-form-help">${customer ? 'The customer still owes' : 'You still owe the supplier'} <b>${money2(doc.outstanding)}</b>. Enter the payment you have already received or made.</p><div class="form-grid">${field('How much?', 'amount', doc.outstanding, 'number', 'min="0.01" step="0.01" required')}${field('Payment date', customer ? 'receiptDate' : 'paymentDate', todayISO(), 'date', 'required')}${field('Payment reference (bank, UPI or cash)', 'reference', '', 'text', 'required minlength="3" maxlength="100"')}</div>`,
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
  const el = typeof input === "string" ? root.querySelector(input) : input;
  if (!el) return;
  const section = el.closest('[data-search-section], .simple-section');
  const status = section ? document.createElement('p') : null;
  if (status) { status.className = 'simple-help'; status.setAttribute('role', 'status'); status.hidden = true; section.append(status); }
  el.oninput = () => {
    let visible = 0;
    const matches = prefixSearch(el.value);
    root.querySelectorAll(rows).forEach(row => { row.hidden = !matches(row.dataset?.searchText ?? row.textContent); if (!row.hidden) visible++; });
    if (count) root.querySelector(count).textContent = `${visible} records`;
    if (status) { status.hidden = visible > 0 || !el.value.trim(); status.textContent = 'No matching records.'; }
  };
}

export const listSearchField = (label, placeholder = label) => `<label class="field record-search no-print"><span class="sr-only">${esc(label)}</span><input class="input" type="search" data-list-search placeholder="${esc(placeholder)}"></label>`;

export function bindListSearch(root) {
  root.querySelectorAll('[data-list-search]').forEach(input => {
    const section = input.closest('[data-search-section]');
    bindSearch(section, input, '[data-list-row]');
  });
}
export async function exported(action) { try { await action(); toast('CSV exported'); } catch (e) { toast(e.message, 'err'); } }
export { esc, toast, icon, todayISO, money2 };
