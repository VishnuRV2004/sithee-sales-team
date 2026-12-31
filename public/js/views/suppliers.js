import { get, post, put } from '../api.js';
import { esc, icon, money2, stateOptions, toast, validateGstin } from '../ui.js';
import { bindSearch, canWrite, field, formModal, option, select, simpleEmpty, simpleHeader } from '../operations-ui.js';

export function supplierForm(ctx, { supplier = {}, refresh, openForm = formModal }) {
  const states = ctx.state.meta?.states || {};
  const stateChoices = stateOptions(states).sort((a, b) => a[1].localeCompare(b[1]))
    .map(([code, name]) => option(code, name, supplier.state_code || ctx.state.company.stateCode)).join('');
  const modal = openForm({
    title: supplier.id ? 'Edit supplier' : 'Add supplier',
    submit: 'Save supplier',
    body: `<div class="form-grid">
      ${field("Supplier name", "name", supplier.name, "text", 'required minlength="3" maxlength="120"')}
      ${select("State", "state_code", stateChoices)}
      ${field("Phone (optional)", "phone", supplier.phone, "tel", 'maxlength="25"')}
    </div><details open class="supplier-tax"><summary>Tax &amp; contact details</summary><div class="form-grid">
      ${field("GSTIN (if registered)", "gstin", supplier.gstin, "text", 'maxlength="15" spellcheck="false" autocapitalize="characters"')}
      ${field("Email (optional)", "email", supplier.email, "email")}
      <label class="field span-2"><span>Address (optional)</span><textarea class="input textarea" name="address" rows="2" maxlength="400">${esc(supplier.address)}</textarea></label>
    </div><p class="simple-help">A valid GSTIN selects the state automatically.</p></details>`,
    onSubmit: async values => {
      if (supplier.id) await put(`/api/suppliers/${supplier.id}`, values);
      else await post('/api/suppliers', values);
      toast(supplier.id ? 'Supplier updated' : 'Supplier added');
      await refresh();
    }
  });
  const { gstin, state_code: state } = modal.form.elements;
  let manualState = state.value;
  const syncState = () => {
    const valid = validateGstin(gstin.value);
    const inferred = valid.ok && states[valid.state] ? valid.state : '';
    state.value = inferred || manualState;
    state.disabled = Boolean(inferred);
  };
  state.onchange = () => { manualState = state.value; };
  gstin.oninput = syncState;
  syncState();
}

function supplierRow(supplier, states, writable) {
  const state = states[supplier.state_code] || supplier.state_code;
  const facts = [
    ['Address', esc(supplier.address || 'Address not provided')], ['State', esc(state)],
    ['GSTIN', esc(supplier.gstin || 'Not registered')], ['Purchases', money2(supplier.purchased)],
    ['Payments', money2(supplier.paid)], ['Credits', money2(supplier.credits)]
  ];
  return `<article class="ops-record supplier-record" data-search-card>
    <div class="ops-record-info"><div class="ops-record-name"><h3>${esc(supplier.name)}</h3></div>
      <p>${esc(supplier.phone || "Phone not provided")} · ${esc(supplier.email || state)}</p></div>
    <dl class="ops-record-totals"><div><dt>${supplier.outstanding < 0 ? "Supplier credit" : "Balance due"}</dt><dd>${money2(Math.abs(supplier.outstanding))}</dd></div></dl>
    <div class="ops-record-actions"><div class="btn-row">
      <a class="btn btn-primary" href="#/accounts?type=supplier&amp;id=${esc(supplier.id)}">View account</a>
      ${writable ? `<button class="btn" data-edit-supplier="${esc(supplier.id)}">Edit supplier</button>` : ""}
    </div></div>
    <details class="ops-record-more"><summary>Supplier details</summary>
      <div class="ops-disclosure-body"><dl class="ops-record-totals">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}</dl></div>
    </details>
  </article>`;
}

export async function render(root, ctx) {
  const viewer = ctx.state.user;
  const requestedHash = location.hash;
  const { suppliers } = await get('/api/suppliers');
  if (!root.isConnected || location.hash !== requestedHash || ctx.state.user !== viewer) return;
  const states = ctx.state.meta?.states || {};
  const writable = canWrite(ctx);
  const actions = writable ? `<button class="btn btn-primary" data-add-supplier>${icon("plus")} Add supplier</button>` : "";
  root.innerHTML = `${simpleHeader("Suppliers", "Supplier details and outstanding balances", actions)}
    <section class="simple-section ops-records" aria-label="Supplier directory">
      <div class="simple-section-head"><h2>Supplier directory</h2>
        ${field("Search suppliers", "supplierSearch", "", "search", 'id="supplier-search" placeholder="Name, phone, email or GSTIN"')}
      </div>
      ${suppliers.map(supplier => supplierRow(supplier, states, writable)).join("") || simpleEmpty("No suppliers found")}
    </section>`;
  bindSearch(root, '#supplier-search', '[data-search-card]');
  const refresh = async () => { await ctx.refreshMeta(); if (root.isConnected) await render(root, ctx); };
  root.querySelector('[data-add-supplier]')?.addEventListener('click', () => supplierForm(ctx, { refresh }));
  root.querySelectorAll('[data-edit-supplier]').forEach(button => {
    const supplier = suppliers.find(item => item.id === Number(button.dataset.editSupplier));
    button.onclick = () => supplierForm(ctx, { supplier, refresh });
  });
}
