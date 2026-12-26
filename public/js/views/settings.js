/* Settings — company profile, GST integration and user management (Login 1). */

import { get, post, put } from "../api.js";
import {
  esc, icon, openModal, toast, setBusy, confirmDialog, fmtDate, stateOptions
} from "../ui.js";

let TAB = "company";

export async function render(root, ctx) {
  const data = await get("/api/settings");
  const s = data.settings;
  const states = ctx.state.meta?.states || {};

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Settings</div>
        <div class="page-sub">Company profile, GST integration and users</div>
      </div>
      <a class="btn" href="#/audit">${icon("audit")} Audit trail</a>
    </div>

    <div class="settings-layout">
      <nav class="settings-nav" id="settings-nav">
        <button data-tab="company" class="${TAB === "company" ? "on" : ""}">${icon("building")} Company</button>
        <button data-tab="gst" class="${TAB === "gst" ? "on" : ""}">${icon("shield")} GST integration</button>
        <button data-tab="users" class="${TAB === "users" ? "on" : ""}">${icon("customers")} Users</button>
      </nav>
      <div id="settings-panel"></div>
    </div>`;

  const panel = root.querySelector("#settings-panel");
  const paint = () => {
    if (TAB === "company") companyPanel(panel, s, states, ctx);
    else if (TAB === "gst") gstPanel(panel, s, states, ctx);
    else usersPanel(panel, data.users, ctx);
  };
  root.querySelectorAll("#settings-nav button").forEach(btn => {
    btn.onclick = () => { TAB = btn.dataset.tab; render(root, ctx); };
  });
  paint();
}

function companyPanel(panel, s, states, ctx) {
  const c = s.company;
  panel.innerHTML = `
    <form class="settings-card" id="company-form">
      <div class="settings-head"><div><h3>Company profile</h3><p>Printed on every invoice and sent in IRN / e-way bill payloads.</p></div></div>
      <div class="settings-body">
        <div class="form-grid">
          <label class="field span-2"><span>Legal name</span><input class="input" name="legalName" value="${esc(c.legalName)}"></label>
          <label class="field span-2"><span>Trade name</span><input class="input" name="tradeName" value="${esc(c.tradeName)}"></label>
          <label class="field span-2"><span>GSTIN</span><input class="input mono" name="gstin" maxlength="15" value="${esc(c.gstin)}"><div class="hint">Validated with the official checksum on save.</div></label>
          <label class="field span-2"><span>Address line 1</span><input class="input" name="address1" value="${esc(c.address1)}"></label>
          <label class="field span-2"><span>Address line 2</span><input class="input" name="address2" value="${esc(c.address2)}"></label>
          <label class="field"><span>City</span><input class="input" name="city" value="${esc(c.city)}"></label>
          <label class="field"><span>State</span><select class="select" name="stateCode">${stateOptions(states).map(([code, name]) => `<option value="${code}" ${c.stateCode === code ? "selected" : ""}>${esc(name)} (${code})</option>`).join("")}</select></label>
          <label class="field"><span>PIN</span><input class="input num" name="pin" maxlength="6" value="${esc(c.pin)}"></label>
          <label class="field"><span>Phone</span><input class="input" name="phone" value="${esc(c.phone)}"></label>
          <label class="field"><span>Email</span><input class="input" name="email" type="email" value="${esc(c.email)}"></label>
        </div>
        <hr class="divider">
        <div class="form-section-title">Bank details (printed on the invoice)</div>
        <div class="form-grid">
          <label class="field"><span>Bank name</span><input class="input" name="bankName" value="${esc(c.bankName)}"></label>
          <label class="field"><span>Account number</span><input class="input num" name="accountNo" value="${esc(c.accountNo)}"></label>
          <label class="field"><span>IFSC</span><input class="input mono" name="ifsc" maxlength="11" value="${esc(c.ifsc)}"></label>
          <label class="field"><span>Invoice prefix</span><input class="input mono" name="invoicePrefix" maxlength="6" value="${esc(c.invoicePrefix)}"><div class="hint">Invoice numbers look like ${esc(c.invoicePrefix)}2627-0014.</div></label>
        </div>
        <div class="switch-row mt-2"><div><b>Supplier turnover above ₹5 crore</b><small>IRN is mandatory for registered buyers when this is on.</small></div>
          <label class="switch"><input type="checkbox" name="turnoverOver5Cr" ${c.turnoverOver5Cr ? "checked" : ""}><i></i></label></div>
      </div>
      <div class="settings-foot"><button type="button" class="btn" data-cancel>Reset</button><button type="submit" class="btn btn-primary" data-save>Save company</button></div>
    </form>`;

  panel.querySelector("[data-cancel]").onclick = () => render(document.getElementById("view"), ctx);
  panel.querySelector("#company-form").addEventListener("submit", async e => {
    e.preventDefault();
    const v = {};
    panel.querySelectorAll("[name]").forEach(el => { v[el.name] = el.type === "checkbox" ? el.checked : el.value; });
    try {
      await put("/api/settings/company", v);
      toast("Company profile saved", "ok", "GSTIN validated");
      await ctx.refreshMeta();
    } catch (err) { toast(err.message, "err"); }
  });
}

function gstPanel(panel, s, states, ctx) {
  const g = s.gst;
  const t = s.transporter;
  const mode = g.mode;
  panel.innerHTML = `
    <form class="settings-card" id="gst-form">
      <div class="settings-head"><div><h3>GST integration</h3><p>IRN and e-way bill connectivity. Secrets are encrypted at rest and never returned in plain text.</p></div></div>
      <div class="settings-body">
        <div class="mode-options" id="mode-options">
          <button type="button" class="mode-option ${mode === "sandbox" ? "on" : ""}" data-mode="sandbox"><b>Sandbox simulator</b><small>Local documents using the NIC payload schema. No live call.</small></button>
          <button type="button" class="mode-option ${mode === "gsp" ? "on" : ""}" data-mode="gsp"><b>GSP gateway</b><small>Bridge through a GST Suvidha Provider with a bearer token.</small></button>
          <button type="button" class="mode-option ${mode === "nic" ? "on" : ""}" data-mode="nic"><b>NIC direct</b><small>JWT authentication against the IRP and e-way portal.</small></button>
        </div>
        <input type="hidden" name="mode" id="mode-value" value="${esc(mode)}">

        <div id="sandbox-note" class="${mode === "sandbox" ? "" : "hidden"}" style="margin-top:14px">
          <div class="alert-strip">${icon("info")}<div><b>Sandbox mode.</b> The system generates a valid 64-character IRN, acknowledgement number, signed QR and e-way bill number locally. Switch to GSP or NIC and configure credentials for live generation.</div></div>
        </div>

        <div class="form-grid mt-2">
          <label class="field ${mode === "gsp" ? "span-2" : ""}"><span>GSP gateway URL</span><input class="input" name="gspGatewayUrl" value="${esc(g.gspGatewayUrl)}" placeholder="https://your-gsp.example/api"></label>
          <label class="field"><span>GSP bearer token</span><input class="input" type="password" name="gspToken" placeholder="${g.hasGspToken ? "Configured — leave blank to keep" : "Paste token"}" autocomplete="new-password"><div class="hint">${g.hasGspToken ? "A token is stored." : "No token stored."}</div></label>
        </div>

        <div class="form-grid mt-2">
          <label class="field span-2"><span>IRP base URL</span><input class="input mono" name="irpBaseUrl" value="${esc(g.irpBaseUrl)}"></label>
          <label class="field"><span>IRN endpoint path</span><input class="input mono" name="irnPath" value="${esc(g.irnPath)}"></label>
          <label class="field"><span>Cancel IRN path</span><input class="input mono" name="cancelIrnPath" value="${esc(g.cancelIrnPath)}"></label>
          <label class="field span-2"><span>e-Way bill base URL</span><input class="input mono" name="ewbBaseUrl" value="${esc(g.ewbBaseUrl)}"></label>
          <label class="field"><span>Generate e-way path</span><input class="input mono" name="generateEwbPath" value="${esc(g.generateEwbPath)}"></label>
          <label class="field"><span>Cancel e-way path</span><input class="input mono" name="cancelEwbPath" value="${esc(g.cancelEwbPath)}"></label>
        </div>

        <div class="form-grid mt-2">
          <label class="field"><span>Client ID</span><input class="input mono" name="clientId" value="${esc(g.clientId)}" autocomplete="off"></label>
          <label class="field"><span>Client secret</span><input class="input" type="password" name="clientSecret" placeholder="${g.hasClientSecret ? "Configured — leave blank to keep" : "Enter"}" autocomplete="new-password"></label>
          <label class="field"><span>Portal username</span><input class="input" name="gstinUsername" value="${esc(g.gstinUsername)}" autocomplete="off"></label>
          <label class="field"><span>Portal password</span><input class="input" type="password" name="password" placeholder="${g.hasPassword ? "Configured — leave blank to keep" : "Enter"}" autocomplete="new-password"></label>
          <label class="field"><span>App key (base64, 32 bytes)</span><input class="input" type="password" name="appKey" placeholder="${g.hasAppKey ? "Configured — leave blank to keep" : "Enter"}" autocomplete="new-password"></label>
          <label class="field"><span>E-way auth token</span><input class="input" type="password" name="ewbAuthToken" placeholder="${g.hasEwbAuthToken ? "Configured — leave blank to keep" : "Enter"}" autocomplete="new-password"></label>
          <label class="field span-2"><span>NIC private key (PEM)</span><textarea class="textarea mono" name="privateKeyPem" placeholder="${g.hasPrivateKey ? "Configured — leave blank to keep" : "-----BEGIN PRIVATE KEY-----"}" style="min-height:90px" autocomplete="off"></textarea></label>
        </div>

        <hr class="divider">
        <div class="form-section-title">Thresholds and windows</div>
        <div class="form-grid-3">
          <label class="field"><span>Review flag threshold (₹)</span><input class="input num" type="number" min="0" name="reviewThreshold" value="${esc(g.reviewThreshold)}"></label>
          <label class="field"><span>General / interstate e-way threshold (₹)</span><input class="input num" type="number" min="1" name="ewbThreshold" value="${esc(g.ewbThreshold)}"></label>
          <label class="field"><span>Tamil Nadu intra-state e-way threshold (₹)</span><input class="input num" type="number" min="1" name="tnIntraEwbThreshold" value="${esc(g.tnIntraEwbThreshold)}"><div class="hint">Used when supplier and place of supply are both Tamil Nadu (33).</div></label>
          <label class="field"><span>IRN cancel window (hours)</span><input class="input num" type="number" min="1" max="72" name="irnCancelHours" value="${esc(g.irnCancelHours)}"></label>
        </div>

        <hr class="divider">
        <div class="form-section-title">Default transporter</div>
        <div class="form-grid-3">
          <label class="field"><span>Transporter name</span><input class="input" name="transporterName" value="${esc(t.name)}"></label>
          <label class="field"><span>Transporter GSTIN</span><input class="input mono" name="transporterGstin" maxlength="15" value="${esc(t.gstin)}"></label>
          <label class="field"><span>Vehicle number</span><input class="input mono" name="transporterVehicle" value="${esc(t.vehicle)}"></label>
          <label class="field"><span>Distance (km)</span><input class="input num" type="number" min="1" max="5000" name="transporterDistance" value="${esc(t.distance || 120)}"></label>
        </div>

        <div class="btn-row mt-2">
          <button type="button" class="btn" id="test-gst">${icon("refresh")} Test connection</button>
          <a class="btn" href="#/audit">${icon("audit")} API call log</a>
        </div>
        <div id="test-result"></div>
      </div>
      <div class="settings-foot"><button type="button" class="btn" data-cancel>Revert</button><button type="submit" class="btn btn-primary">Save GST settings</button></div>
    </form>`;

  const setValue = () => { panel.querySelector("#mode-value").value = panel.querySelector(".mode-option.on").dataset.mode; };
  panel.querySelectorAll(".mode-option").forEach(btn => {
    btn.onclick = () => {
      panel.querySelectorAll(".mode-option").forEach(b => b.classList.remove("on"));
      btn.classList.add("on");
      setValue();
      panel.querySelector("#sandbox-note").classList.toggle("hidden", btn.dataset.mode !== "sandbox");
    };
  });

  panel.querySelector("[data-cancel]").onclick = () => render(document.getElementById("view"), ctx);

  panel.querySelector("#test-gst").onclick = async e => {
    setBusy(e.target, true, "Testing…");
    try {
      const res = await post("/api/settings/test");
      const box = panel.querySelector("#test-result");
      box.innerHTML = `<div class="test-result ${res.ok ? "ok" : "err"}"><b>${res.ok ? "Connection OK" : "Connection failed"}</b><div>${esc(res.message)}</div>${(res.checks || []).map(c => `<div class="tiny">${esc(c.name)}: ${esc(c.value)} · ${esc(c.status)}</div>`).join("")}</div>`;
    } catch (err) {
      panel.querySelector("#test-result").innerHTML = `<div class="test-result err">${esc(err.message)}</div>`;
    } finally {
      setBusy(e.target, false);
    }
  };

  panel.querySelector("#gst-form").addEventListener("submit", async e => {
    e.preventDefault();
    const payload = {
      mode: panel.querySelector("#mode-value").value,
      reviewThreshold: Number(panel.querySelector("[name=reviewThreshold]").value) || 100000,
      ewbThreshold: Number(panel.querySelector("[name=ewbThreshold]").value) || 50000,
      tnIntraEwbThreshold: Number(panel.querySelector("[name=tnIntraEwbThreshold]").value) || 100000,
      irnCancelHours: Number(panel.querySelector("[name=irnCancelHours]").value) || 24,
      transporter: {
        name: panel.querySelector("[name=transporterName]").value,
        gstin: panel.querySelector("[name=transporterGstin]").value,
        vehicle: panel.querySelector("[name=transporterVehicle]").value,
        distance: Number(panel.querySelector("[name=transporterDistance]").value) || 120,
        mode: t.mode || "1"
      }
    };
    const plainFields = ["gspGatewayUrl", "irpBaseUrl", "irnPath", "cancelIrnPath", "ewbBaseUrl", "generateEwbPath", "cancelEwbPath", "clientId", "gstinUsername"];
    plainFields.forEach(k => { payload[k] = panel.querySelector(`[name=${k}]`).value; });
    ["gspToken", "clientSecret", "password", "appKey", "ewbAuthToken", "privateKeyPem"].forEach(k => {
      const val = panel.querySelector(`[name=${k}]`).value;
      if (val && val.trim()) payload[k] = val;
    });
    try {
      await put("/api/settings/gst", payload);
      toast("GST settings saved", "ok", "Secrets encrypted at rest");
      await ctx.refreshMeta();
      render(document.getElementById("view"), ctx);
    } catch (err) { toast(err.message, "err"); }
  });
}

function usersPanel(panel, users, ctx) {
  panel.innerHTML = `
    <div class="settings-card">
      <div class="settings-head"><div><h3>Users</h3><p>Three workspaces: main records, bill preparation and owner view.</p></div>
        <button class="btn btn-sm btn-primary" id="add-user">${icon("plus")} Add user</button></div>
      ${users.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>${users.map(u => `<tr>
          <td class="mono">${esc(u.username)}</td>
          <td><b>${esc(u.name)}</b></td>
          <td>${roleLabel(u.role)}</td>
          <td><span class="pill ${u.active ? "ok" : "muted"}">${u.active ? "Active" : "Inactive"}</span></td>
          <td>${fmtDate(u.created_at)}</td>
          <td class="actions"><button class="btn btn-sm" data-edit="${u.id}">Edit</button></td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty">No users.</div>`}
      <div class="settings-foot"><span class="tiny muted">Passwords are hashed with scrypt. Sessions expire after 8 hours.</span></div>
    </div>`;

  panel.querySelector("#add-user").onclick = () => openUser(null, ctx);
  panel.querySelectorAll("[data-edit]").forEach(btn => {
    btn.onclick = () => openUser(users.find(u => u.id === Number(btn.dataset.edit)), ctx);
  });
}

function roleLabel(r) {
  return { l1: "Login 1 · Main records", l2: "Login 2 · Bill preparation", l3: "Login 3 · Owner" }[r] || r;
}

function openUser(existing, ctx) {
  const { root: m, close } = openModal({
    title: existing ? "Edit user" : "Add user",
    subtitle: existing ? existing.username : "Create a workspace account",
    body: `<div class="form-grid">
      <label class="field"><span>Username</span><input class="input mono" name="username" value="${esc(existing?.username || "")}" ${existing ? "disabled" : ""} placeholder="e.g. ramesh.k"></label>
      <label class="field"><span>Display name</span><input class="input" name="name" value="${esc(existing?.name || "")}"></label>
      <label class="field"><span>Role</span><select class="select" name="role">
        <option value="l1" ${existing?.role === "l1" ? "selected" : ""}>Login 1 · Main records</option>
        <option value="l2" ${existing?.role === "l2" ? "selected" : ""}>Login 2 · Bill preparation</option>
        <option value="l3" ${existing?.role === "l3" ? "selected" : ""}>Login 3 · Owner</option>
      </select></label>
      <label class="field"><span>${existing ? "New password (optional)" : "Password"}</span><input class="input" type="password" name="password" autocomplete="new-password" placeholder="At least 8 characters"></label>
      ${existing ? `<label class="field span-2 check"><input type="checkbox" name="active" ${existing.active ? "checked" : ""}> Account active</label>` : ""}
    </div>
    <div class="alert-strip mt-2">${icon("info")}<div>Login 1 approves bills and generates GST documents. Login 2 prepares original bills. Login 3 has the read-only owner view.</div></div>`,
    footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${existing ? "Save user" : "Create user"}</button>`
  });
  m.querySelector("[data-cancel]").onclick = close;
  m.querySelector("[data-save]").onclick = async e => {
    const v = {};
    m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.type === "checkbox" ? el.checked : el.value; });
    if (v.password === "") delete v.password;
    if (!existing && (!v.username || v.password === undefined)) return toast("Username and password are required", "err");
    setBusy(e.target, true, "Saving…");
    try {
      if (existing) await put(`/api/users/${existing.id}`, v);
      else await post("/api/users", v);
      close(); toast(existing ? "User updated" : "User created");
      render(document.getElementById("view"), ctx);
    } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
  };
}
