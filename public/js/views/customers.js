/* Customer master with GSTIN validation. */

import { get, post, put } from "../api.js";
import {
  esc, money, icon, openModal, toast, setBusy, emptyState, stateOptions
} from "../ui.js";

const BASE36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const STATES = {}; // filled from meta

function validateGstin(gstin) {
  const g = String(gstin || "").trim().toUpperCase();
  if (!g) return { ok: true, gstin: "" };
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z][A-Z0-9]$/.test(g)) return { ok: false, error: "GSTIN must be 15 characters in the format 22AAAAA0000A1Z5" };
  const state = g.slice(0, 2);
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = BASE36.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  const expected = BASE36[(36 - (sum % 36)) % 36];
  if (g[14] !== expected) return { ok: false, error: `GSTIN check digit is invalid (expected ${expected})` };
  if (g[13] !== "Z") return { ok: false, error: "GSTIN character 14 must be Z" };
  return { ok: true, gstin: g, state, pan: g.slice(2, 12) };
}

export async function render(root, ctx) {
  const data = await get("/api/customers");
  const states = ctx.state.meta?.states || {};
  Object.assign(STATES, states);
  const role = ctx.state.user.role;
  const canEdit = ["l1", "l2", "admin"].includes(role);

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Customers</div>
        <div class="page-sub">Buyer master — GSTIN, place of supply and billing details</div>
      </div>
      <div class="btn-row">
        ${canEdit ? `<button class="btn btn-primary" id="add-customer">${icon("plus")} Add customer</button>` : ""}
      </div>
    </div>

    <div class="card">
      ${data.customers.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Customer</th><th>GSTIN</th><th>State</th><th>PIN</th><th>Phone</th><th class="num">Bills</th><th class="num">Posted value</th><th></th></tr></thead>
        <tbody>${data.customers.map(c => `<tr class="table-click" data-id="${c.id}">
          <td class="customer"><b>${esc(c.name)}</b><small>${c.legal_name && c.legal_name !== c.name ? esc(c.legal_name) : (c.is_registered ? "Registered buyer" : "Unregistered buyer")}</small></td>
          <td>${c.gstin ? `<span class="mono">${esc(c.gstin)}</span>` : '<span class="muted">—</span>'}</td>
          <td>${esc(states[c.state_code] || c.state_code)}</td>
          <td class="num">${esc(c.pin || "—")}</td>
          <td>${esc(c.phone || "—")}</td>
          <td class="num">${c.bill_count || 0}</td>
          <td class="num">${money(c.posted_value || 0)}</td>
          <td class="actions">${canEdit ? `<button class="btn btn-sm" data-edit="${c.id}">Edit</button>` : ""}</td>
        </tr>`).join("")}</tbody>
      </table></div>` : emptyState("No customers", "Add a buyer to start preparing bills.", "customers")}
    </div>

    <p class="help-note mt-2">GSTIN is validated against the official checksum. Place of supply is taken from the buyer state and drives CGST/SGST versus IGST on the invoice.</p>`;

  root.querySelectorAll("[data-edit]").forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); openForm(data.customers.find(c => c.id === Number(btn.dataset.edit))); };
  });
  root.querySelectorAll("tr[data-id]").forEach(tr => {
    tr.onclick = e => {
      if (e.target.closest("button")) return;
      const c = data.customers.find(x => x.id === Number(tr.dataset.id));
      if (c) openForm(c, true);
    };
  });
  const add = root.querySelector("#add-customer");
  if (add) add.onclick = () => openForm(null);

  function openForm(existing, readOnly = false) {
    const c = existing || { name: "", legal_name: "", gstin: "", pan: "", billing_address: "", shipping_address: "", state_code: "33", pin: "", phone: "", email: "" };
    const { root: m, close } = openModal({
      title: readOnly ? "Customer record" : existing ? "Edit customer" : "Add customer",
      subtitle: readOnly ? "Read-only view" : "GSTIN is validated and the PAN is derived automatically.",
      size: "modal-lg",
      body: `<div class="form-grid">
        <label class="field span-2"><span>Customer name <span class="required">*</span></span><input class="input" name="name" value="${esc(c.name)}" ${readOnly ? "disabled" : ""}></label>
        <label class="field span-2"><span>Legal name</span><input class="input" name="legal_name" value="${esc(c.legal_name)}" ${readOnly ? "disabled" : ""}></label>
        <label class="field"><span>GSTIN</span><input class="input mono" name="gstin" maxlength="15" value="${esc(c.gstin)}" placeholder="33AAECS1234F1ZV" ${readOnly ? "disabled" : ""}><div class="inplace-error" id="gstin-error"></div></label>
        <label class="field"><span>PAN</span><input class="input mono" name="pan" maxlength="10" value="${esc(c.pan)}" ${readOnly ? "disabled" : ""}></label>
        <label class="field span-2"><span>Billing address</span><textarea class="textarea" name="billing_address" ${readOnly ? "disabled" : ""}>${esc(c.billing_address)}</textarea></label>
        <label class="field span-2"><span>Shipping address (if different)</span><textarea class="textarea" name="shipping_address" ${readOnly ? "disabled" : ""}>${esc(c.shipping_address)}</textarea></label>
        <label class="field span-2"><span>City / locality</span><input class="input" name="city" maxlength="50" value="${esc(c.city || "")}" placeholder="e.g. Erode" ${readOnly ? "disabled" : ""}><div class="hint">Used in e-invoice and e-way bill requests.</div></label>
        <label class="field"><span>State</span><select class="select" name="state_code" ${readOnly ? "disabled" : ""}>${stateOptions(states).map(([code, name]) => `<option value="${code}" ${c.state_code === code ? "selected" : ""}>${esc(name)} (${code})</option>`).join("")}</select></label>
        <label class="field"><span>PIN code</span><input class="input num" name="pin" maxlength="6" value="${esc(c.pin || "")}" ${readOnly ? "disabled" : ""}></label>
        <label class="field"><span>Phone</span><input class="input" name="phone" value="${esc(c.phone)}" ${readOnly ? "disabled" : ""}></label>
        <label class="field"><span>Email</span><input class="input" name="email" type="email" value="${esc(c.email)}" ${readOnly ? "disabled" : ""}></label>
      </div>
      <div class="alert-strip mt-2">${icon("info")}<div>Place of supply follows the GSTIN state for registered buyers. Unregistered buyers use the state selected here.</div></div>`,
      footer: readOnly
        ? `<button class="btn" data-close>Close</button>`
        : `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${existing ? "Save changes" : "Add customer"}</button>`
    });
    if (readOnly) {
      m.querySelector("[data-close]").onclick = close;
      return;
    }
    m.querySelector("[data-cancel]").onclick = close;

    const gstinEl = m.querySelector("[name=gstin]");
    gstinEl.onblur = () => {
      const res = validateGstin(gstinEl.value);
      const err = m.querySelector("#gstin-error");
      if (!res.ok) { err.textContent = res.error; gstinEl.style.borderColor = "var(--danger)"; return; }
      err.textContent = "";
      gstinEl.style.borderColor = "";
      if (res.gstin) {
        if (!m.querySelector("[name=pan]").value) m.querySelector("[name=pan]").value = res.pan;
        m.querySelector("[name=state_code]").value = res.state;
        gstinEl.value = res.gstin;
      }
    };
    gstinEl.oninput = () => {
      gstinEl.style.borderColor = "";
      m.querySelector("#gstin-error").textContent = "";
    };

    m.querySelector("[data-save]").onclick = async e => {
      const v = {};
      m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
      const res = validateGstin(v.gstin);
      if (!res.ok) { toast(res.error, "err"); gstinEl.focus(); return; }
      setBusy(e.target, true, "Saving…");
      try {
        if (existing) await put(`/api/customers/${existing.id}`, v);
        else await post("/api/customers", v);
        close();
        toast(existing ? "Customer updated" : "Customer added");
        await ctx.refreshMeta();
        render(root, ctx);
      } catch (err) {
        toast(err.message, "err");
        setBusy(e.target, false);
      }
    };
  }
}
