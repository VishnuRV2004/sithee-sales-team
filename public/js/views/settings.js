/* Settings — company profile, GST integration and user management (Main records). */

import { get, post, put } from "../api.js";
import { bindListSearch, listSearchField } from "../operations-ui.js";
import {
  esc, icon, openModal, toast, setBusy, confirmDialog, fmtDate, stateOptions
} from "../ui.js";

let TAB = "company";
const gstModes = { sandbox: "Sandbox simulator", cleartax: "ClearTax", gsp: "GSP gateway", nic: "NIC direct" };

export async function render(root, ctx) {
  if (ctx.query?.tab === "gst") TAB = "gst";
  const data = await get("/api/settings");
  const s = data.settings;
  const states = ctx.state.meta?.states || {};

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Settings</div>
        <div class="page-sub">Company profile, GST integration and users</div>
      </div>
      <a class="btn" href="#/reports?tab=audit">${icon("audit")} Audit trail</a>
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
    else if (TAB === "gst") gstPanel(panel, s, ctx);
    else usersPanel(panel, data.users, ctx);
  };
  root.querySelectorAll("#settings-nav button").forEach(btn => {
    btn.onclick = () => {
      TAB = btn.dataset.tab;
      const hash = TAB === "gst" ? "#/settings?tab=gst" : "#/settings";
      if (location.hash !== hash) location.hash = hash;
      else render(root, ctx);
    };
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
          <label class="field"><span>State</span><select class="select" name="stateCode" data-search-options="Search states">${stateOptions(states).map(([code, name]) => `<option value="${code}" ${c.stateCode === code ? "selected" : ""}>${esc(name)} (${code})</option>`).join("")}</select></label>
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

function gstPanel(panel, s, ctx) {
  const g = s.gst;
  const t = s.transporter;
  const mode = g.mode;
  const nicField = (name, label, type = "text", hint = "") => {
    const masked = type === "password";
    const stored = g["has" + name[0].toUpperCase() + name.slice(1)];
    const placeholder = masked && stored ? "Saved · leave blank to keep" : hint;
    const input = type === "pem"
      ? `<textarea class="textarea mono" rows="3" name="${name}" spellcheck="false">${esc(g[name] || "")}</textarea>`
      : `<input class="input" type="${type}" name="${name}" value="${masked ? "" : esc(g[name] || "")}"
          placeholder="${esc(placeholder)}" autocomplete="${masked ? "new-password" : "off"}">`;
    return `<label class="field"><span>${label}</span>${input}</label>`;
  };
  panel.innerHTML = `
    <form class="settings-card" id="gst-form">
      <div class="settings-head"><div><h3>GST integration</h3><p>IRN and e-way bill connectivity. Secrets are encrypted at rest and never returned in plain text.</p></div></div>
      <div class="settings-body">
        <div class="mode-options" role="group" aria-label="GST connection mode">
          <button type="button" class="mode-option" data-mode="sandbox"><b>${gstModes.sandbox}</b><small>Generate test documents locally.</small></button>
          <button type="button" class="mode-option" data-mode="cleartax"><b>${gstModes.cleartax}</b><small>Connect e-invoice and e-way bill.</small></button>
          <button type="button" class="mode-option" data-mode="gsp"><b>${gstModes.gsp}</b><small>Send documents through your GST Suvidha Provider.</small></button>
          <button type="button" class="mode-option" data-mode="nic"><b>${gstModes.nic}</b><small>Connect directly to the IRP and e-way bill endpoints.</small></button>
        </div>
        <input type="hidden" name="mode" id="mode-value" value="${esc(mode)}">
        <p class="tiny mt-2" data-gst-mode-status role="status"></p>

        <div id="sandbox-note" class="mt-2" hidden>
          <div class="alert-strip">${icon("info")}<div>IRNs, acknowledgements, QR codes and e-way bill numbers are simulated for testing.</div></div>
        </div>

        <fieldset class="form-grid mt-2" data-gst-modes="cleartax" aria-label="ClearTax settings" hidden disabled>
          <label class="field"><span>Environment</span><select class="select" name="clearTaxEnvironment"><option value="sandbox" ${g.clearTaxEnvironment === "sandbox" ? "selected" : ""}>Sandbox</option><option value="production" ${g.clearTaxEnvironment === "production" ? "selected" : ""}>Production</option></select></label>
          <label class="field"><span>ClearTax workspace token</span><input class="input" type="password" name="clearTaxToken" placeholder="${g.hasClearTaxToken ? "Configured — leave blank to keep" : "Paste token"}" autocomplete="new-password"></label>
          <p class="span-2 tiny muted">Use the token and seller GSTIN from the same ClearTax workspace. The connection check tests reachability.</p>
        </fieldset>

        <fieldset class="form-grid mt-2" data-gst-modes="gsp" aria-label="GSP gateway settings" hidden disabled>
          <label class="field"><span>GSP gateway URL</span><input class="input" type="url" name="gspGatewayUrl" value="${esc(g.gspGatewayUrl)}" placeholder="https://your-gsp.example/api"></label>
          <label class="field"><span>GSP bearer token</span><input class="input" type="password" name="gspToken" placeholder="${g.hasGspToken ? "Configured — leave blank to keep" : "Paste token"}" autocomplete="new-password"><div class="hint">${g.hasGspToken ? "A token is stored." : "No token stored."}</div></label>
        </fieldset>

        <fieldset class="form-grid mt-2" data-gst-modes="gsp" aria-label="GSP client" hidden disabled>
          <label class="field"><span>Client ID</span><input class="input mono" name="clientId" value="${esc(g.clientId)}" autocomplete="off"></label>
        </fieldset>

        <fieldset class="form-grid mt-2" data-gst-modes="nic" aria-label="NIC direct settings" hidden disabled>
          ${g.nicLocalFixture ? '<p class="span-2 tiny" role="note">Local NIC demo. All responses and document numbers are simulated.</p>' : ""}
          <label class="field"><span>Environment</span><select class="select" name="nicEnvironment"><option value="sandbox" ${g.nicEnvironment === "sandbox" ? "selected" : ""}>Sandbox</option><option value="production" ${g.nicEnvironment === "production" ? "selected" : ""}>Production</option></select></label>
          <p class="tiny muted">Use the GSTIN in Company profile and the API credentials issued by NIC. <a href="https://docs.ewaybillgst.gov.in/apidocs/on-boarding-process.html" target="_blank" rel="noopener noreferrer">NIC API onboarding</a></p>
          ${nicField("nicClientId", "Client ID")}
          ${nicField("nicClientSecret", "Client secret", "password")}
          ${nicField("nicUsername", "API username")}
          ${nicField("nicPassword", "API password", "password")}
          <details class="span-2">
            <summary>API endpoints and public keys</summary>
            <div class="form-grid mt-2">
              ${nicField("nicIrpBaseUrl", "e-Invoice API base URL", "url", "Use NIC default")}
              ${nicField("nicEwbBaseUrl", "e-Way bill API base URL", "url", "Base URL provided by NIC")}
              ${nicField("nicIrpPublicKey", "e-Invoice public key or certificate", "pem")}
              ${nicField("nicEwbPublicKey", "e-Way bill public key or certificate", "pem")}
            </div>
          </details>
          <details class="span-2">
            <summary>Separate e-way bill credentials</summary>
            <div class="form-grid mt-2">
              <label class="field span-2"><span>e-Way bill sign-in</span><select class="select" name="nicEwbCredentials"><option value="shared" ${g.nicEwbCredentials === "shared" ? "selected" : ""}>Use the same credentials</option><option value="separate" ${g.nicEwbCredentials === "separate" ? "selected" : ""}>Use separate credentials</option></select></label>
              ${nicField("nicEwbClientId", "e-Way bill client ID")}
              ${nicField("nicEwbClientSecret", "e-Way bill client secret", "password")}
              ${nicField("nicEwbUsername", "e-Way bill API username")}
              ${nicField("nicEwbPassword", "e-Way bill API password", "password")}
            </div>
          </details>
        </fieldset>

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
          <button type="button" class="btn" id="test-gst">${icon("refresh")} Test saved connection</button>
          <a class="btn" href="#/reports?tab=audit">${icon("audit")} API call log</a>
        </div>
        <div id="test-result" role="status"></div>
      </div>
      <div class="settings-foot"><button type="button" class="btn" data-cancel>Revert</button><button type="submit" class="btn btn-primary">Save GST settings</button></div>
    </form>`;

  const form = panel.querySelector("#gst-form");
  const modeValue = form.elements.mode;
  const modeStatus = form.querySelector("[data-gst-mode-status]");
  const modeButtons = form.querySelectorAll(".mode-option");
  const connectionGroups = form.querySelectorAll("[data-gst-modes]");
  const connectionFields = form.querySelectorAll("[data-gst-modes] [name]");
  const testButton = form.querySelector("#test-gst");
  const testResult = form.querySelector("#test-result");
  let testing = false;
  const hasConnectionChanges = () => modeValue.value !== mode ||
    Array.from(connectionFields).some(field => !field.matches(":disabled") && field.value !==
      (field.tagName === "SELECT" ? Array.from(field.options).find(option => option.defaultSelected)?.value : field.defaultValue));

  function syncConnectionStatus() {
    const changed = hasConnectionChanges();
    const active = mode === "cleartax" ? `ClearTax ${g.clearTaxEnvironment}`
      : mode === "nic" ? `NIC direct · ${g.nicEnvironment}` : gstModes[mode];
    modeStatus.textContent = `Active mode: ${active}.` + (changed
      ? ` Save GST settings to use the selected ${gstModes[modeValue.value]} settings.`
      : "");
    testButton.disabled = changed || testing;
  }
  function selectMode(nextMode) {
    modeValue.value = nextMode;
    modeButtons.forEach(button => {
      const selected = button.dataset.mode === nextMode;
      button.classList.toggle("on", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    connectionGroups.forEach(group => {
      const visible = group.dataset.gstModes.split(" ").includes(nextMode);
      group.hidden = !visible;
      group.disabled = !visible;
    });
    form.querySelector("#sandbox-note").hidden = nextMode !== "sandbox";
    testResult.replaceChildren();
    syncConnectionStatus();
  }
  modeButtons.forEach(button => { button.onclick = () => selectMode(button.dataset.mode); });
  form.addEventListener("input", event => {
    if (!event.target.closest("[data-gst-modes]")) return;
    testResult.replaceChildren();
    syncConnectionStatus();
  });
  selectMode(mode);

  panel.querySelector("[data-cancel]").onclick = () => render(document.getElementById("view"), ctx);

  testButton.onclick = async () => {
    testing = true;
    setBusy(testButton, true, "Testing…");
    try {
      const res = await post("/api/settings/test");
      if (!hasConnectionChanges()) {
        testResult.innerHTML = `<div class="test-result ${res.ok ? "ok" : "err"}"><b>${esc(gstModes[res.mode])} · ${res.ok ? "Check complete" : "Check failed"}</b><div>${esc(res.message)}</div>${(res.checks || []).map(c => `<div class="tiny">${esc(c.name)}: ${esc(c.value)} · ${esc(c.status)}</div>`).join("")}</div>`;
      }
    } catch (err) {
      if (!hasConnectionChanges()) testResult.innerHTML = `<div class="test-result err">${esc(err.message)}</div>`;
    } finally {
      testing = false;
      setBusy(testButton, false);
      syncConnectionStatus();
    }
  };

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const payload = {
      mode: modeValue.value,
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
    const plainFields = ["clearTaxEnvironment", "gspGatewayUrl", "clientId", "nicEnvironment", "nicIrpBaseUrl", "nicEwbBaseUrl", "nicIrpPublicKey",
      "nicEwbPublicKey", "nicClientId", "nicUsername", "nicEwbCredentials", "nicEwbClientId", "nicEwbUsername"];
    plainFields.forEach(k => {
      const field = form.elements.namedItem(k);
      if (!field.matches(":disabled")) payload[k] = field.value;
    });
    ["clearTaxToken", "gspToken", "nicClientSecret", "nicPassword", "nicEwbClientSecret", "nicEwbPassword"].forEach(k => {
      const field = form.elements.namedItem(k);
      if (!field.matches(":disabled") && field.value.trim()) payload[k] = field.value;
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
    <div class="settings-card" data-search-section>
      <div class="settings-head"><div><h3>Users</h3><p>Three workspaces: main records, bill preparation and owner view.</p></div>
        <div class="btn-row">${users.length ? listSearchField("Search users", "Name, username or role") : ""}<button class="btn btn-sm btn-primary" id="add-user">${icon("plus")} Add user</button></div></div>
      ${users.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>${users.map(u => `<tr data-list-row>
          <td class="mono">${esc(u.username)}</td>
          <td><b>${esc(u.name)}</b></td>
          <td>${roleLabel(u.role)}</td>
          <td><span class="pill ${u.active ? "ok" : "muted"}">${u.active ? "Active" : "Inactive"}</span></td>
          <td>${fmtDate(u.created_at)}</td>
          <td class="actions"><button class="btn btn-sm" data-edit="${u.id}">Edit</button></td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty">No users.</div>`}
      <div class="settings-foot"><span class="tiny muted">Passwords are hashed with scrypt. Sessions expire after 8 hours.</span></div>
    </div>`;

  bindListSearch(panel);
  panel.querySelector("#add-user").onclick = () => openUser(null, ctx);
  panel.querySelectorAll("[data-edit]").forEach(btn => {
    btn.onclick = () => openUser(users.find(u => u.id === Number(btn.dataset.edit)), ctx);
  });
}

function roleLabel(r) {
  return { l1: "Main records", l2: "Bill preparation", l3: "Owner" }[r] || r;
}

function openUser(existing, ctx) {
  const minimum = ctx.state.passwordMinLength;
  const { root: m, close } = openModal({
    title: existing ? "Edit user" : "Add user",
    subtitle: existing ? existing.username : "Create a workspace account",
    body: `<div class="form-grid">
      <label class="field"><span>Username</span><input class="input mono" name="username" value="${esc(existing?.username || "")}" ${existing ? "disabled" : ""} placeholder="e.g. ramesh.k"></label>
      <label class="field"><span>Display name</span><input class="input" name="name" value="${esc(existing?.name || "")}"></label>
      <label class="field"><span>Role</span><select class="select" name="role">
        <option value="l1" ${existing?.role === "l1" ? "selected" : ""}>Main records</option>
        <option value="l2" ${existing?.role === "l2" ? "selected" : ""}>Bill preparation</option>
        <option value="l3" ${existing?.role === "l3" ? "selected" : ""}>Owner</option>
      </select></label>
      <label class="field"><span>${existing ? "New password (optional)" : "Password"}</span><input class="input" type="password" name="password" autocomplete="new-password" placeholder="At least ${minimum} characters"></label>
      ${existing ? `<label class="field span-2 check"><input type="checkbox" name="active" ${existing.active ? "checked" : ""}> Account active</label>` : ""}
    </div>
    <div class="alert-strip mt-2">${icon("info")}<div>Main records approves bills and generates GST documents. Bill preparation prepares original bills. Owner has the read-only owner view.</div></div>`,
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
