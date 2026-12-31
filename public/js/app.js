/* App bootstrap, authentication, navigation and hash router. */

import { api, get, post, selectSessionUser } from "./api.js";
import {
  esc, icon, toast, openModal, confirmDialog, roleLabel, fmtDate, todayISO, statusPill
} from "./ui.js";
import * as dashboard from "./views/dashboard.js";
import * as bills from "./views/bills.js";
import * as billDetail from "./views/bill-detail.js";
import * as preparation from "./views/preparation.js";
import * as newBill from "./views/new-bill.js";
import * as billing from "./views/billing.js";
import * as owner from "./views/owner.js";
import * as reports from "./views/reports.js";
import * as contacts from "./views/contacts.js";
import * as documents from "./views/documents.js";
import * as audit from "./views/audit.js";
import * as settings from "./views/settings.js";
import * as invoice from "./views/invoice.js";
import * as ewayBill from "./views/eway-bill.js";
import * as inventory from "./views/inventory.js";
import * as purchases from "./views/purchases.js";
import * as accounts from "./views/accounts.js";

export const state = {
  user: null,
  company: null,
  meta: null,
  gstMode: "sandbox",
  theme: "light"
};

const routes = [
  { pattern: /^\/?$/, view: "home" },
  { pattern: /^\/dashboard$/, view: "dashboard", title: "Dashboard", roles: ["l1", "admin"] },
  { pattern: /^\/bills$/, view: "bills", title: "Sales register", roles: ["l1", "l2", "l3", "admin"] },
  { pattern: /^\/bills\/([^/]+)$/, view: "bill", title: "Bill record", roles: ["l1", "l2", "l3", "admin"] },
  { pattern: /^\/preparation$/, view: "preparation", title: "Bill preparation", roles: ["l1", "l2", "admin"] },
  { pattern: /^\/new-bill$/, view: "new-bill", title: "New bill", roles: ["l1", "l2", "admin"] },
  { pattern: /^\/owner$/, view: "owner", title: "Owner view", roles: ["l3", "l1", "admin"] },
  { pattern: /^\/reports$/, view: "reports", title: "Reports", roles: ["l1", "l3", "admin"] },
  { pattern: /^\/inventory$/, view: "inventory", title: "Inventory", roles: ["l1", "l2", "l3", "admin"] },
  { pattern: /^\/purchases$/, view: "purchases", title: "Purchases", roles: ["l1", "l3", "admin"] },
  { pattern: /^\/accounts$/, view: "accounts", title: "Accounts", roles: ["l1", "l3", "admin"] },
  { pattern: /^\/documents$/, view: "documents", title: "Documents", roles: ["l1", "l3", "admin"] },
  { pattern: /^\/contacts$/, view: "contacts", title: "Contacts", roles: ["l1", "l2", "l3", "admin"] },
  { pattern: /^\/audit$/, view: "audit", title: "Audit trail", roles: ["l1", "l3", "admin"] },
  { pattern: /^\/settings$/, view: "settings", title: "Settings", roles: ["l1", "admin"] },
  { pattern: /^\/invoice\/([^/]+)$/, view: "invoice", title: "Invoice", roles: ["l1", "l2", "l3", "admin"], bare: true },
  { pattern: /^\/eway-bill\/([^/]+)$/, view: "ewayBill", title: "E-way bill", roles: ["l1", "l2", "l3", "admin"], bare: true }
];

const navFor = {
  l1: [
    { label: "Dashboard", icon: "dashboard", href: "#/dashboard" },
    { label: "New bill", icon: "plus", href: "#/new-bill" },
    { label: "Sales register", icon: "register", href: "#/bills" },
    { label: "Documents", icon: "documents", href: "#/documents" },
    { label: "Contacts", icon: "customers", href: "#/contacts" },
    { label: "Inventory", icon: "building", href: "#/inventory" },
    { label: "Purchases", icon: "truck", href: "#/purchases" },
    { label: "Accounts", icon: "bank", href: "#/accounts" },
    { label: "Reports", icon: "reports", href: "#/reports" },
    { label: "Settings", icon: "settings", href: "#/settings" }
  ],
  l2: [
    { label: "Inventory", icon: "building", href: "#/inventory" },
    { label: "Bill preparation", icon: "preparation", href: "#/preparation", count: "preparing" },
    { label: "New bill", icon: "plus", href: "#/new-bill" },
    { label: "Contacts", icon: "customers", href: "#/contacts" },
    { label: "Sales register", icon: "register", href: "#/bills" }
  ],
  l3: [
    { label: "Owner dashboard", icon: "owner", href: "#/owner" },
    { label: "Sales register", icon: "register", href: "#/bills" },
    { label: "Contacts", icon: "customers", href: "#/contacts" },
    { label: "Inventory", icon: "building", href: "#/inventory" },
    { label: "Purchases", icon: "truck", href: "#/purchases" },
    { label: "Accounts", icon: "bank", href: "#/accounts" },
    { label: "Reports", icon: "reports", href: "#/reports" }
  ]
};
navFor.admin = navFor.l1;

const viewModules = {
  dashboard, bills, bill: billDetail, preparation, "new-bill": newBill,
  owner, reports, contacts, documents, audit, settings, invoice, ewayBill, inventory, purchases, accounts
};

const $ = id => document.getElementById(id);
const sidebarEditor = $("sidebar-editor");

/* ---------------- theme ---------------- */
function applyTheme() {
  state.theme = "light";
  document.documentElement.dataset.theme = state.theme;
  try { localStorage.setItem("sithee-theme", state.theme); } catch (_) { /* Light styles also work without storage. */ }
}
applyTheme();
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || !document.body.classList.contains("billing-focus")) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
    const desk = $("view").querySelector(".billing-desk");
    if (!desk) return;
    event.preventDefault();
    if (event.repeat || desk.querySelector("dialog[open]:not(#billing-print-area), .billing-overlay:not([hidden])") || $("modal-root").children.length) return;
    const printButton = desk.querySelector("#billing-print-area").open ? "#billing-preview-print" : "#billing-print";
    desk.querySelector(printButton).click();
    return;
  }
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
  if (document.querySelector("dialog[open], .billing-overlay:not([hidden])") || $("modal-root").children.length) return;
  const search = document.getElementById("billing-product-search");
  if (!search || search.disabled || search.closest("fieldset:disabled")) return;
  event.preventDefault(); search.focus({ preventScroll: true });
});


/* ---------------- auth ---------------- */
const homeByRole = { l1: "#/dashboard", l2: "#/preparation", l3: "#/owner", admin: "#/dashboard" };
const workspaceHome = () => homeByRole[state.user.role] || "#/dashboard";

async function showLogin(message = "") {
  purchases.closeDialogs();
  accounts.closeDialogs();
  document.body.classList.remove("purchase-module", "accounts-page");
  selectSessionUser(null);
  sidebarEditor.close();
  document.body.classList.remove("billing-focus", "nav-open", "sidebar-collapsed");
  state.user = null;
  $("app").hidden = true;
  $("login").style.display = "grid";
  const err = $("login-error");
  if (message) { err.textContent = message; err.hidden = false; }
  else err.hidden = true;
  $("login-user").focus();
}

async function bootApp(user) {
  selectSessionUser(user.id);
  state.user = user;
  $("login").style.display = "none";
  $("app").hidden = false;
  const me = await api("/api/auth/me");
  state.user = me.user;
  state.company = me.company;
  state.gstMode = me.gstMode;
  await refreshMeta();
  renderShell();
  if (!location.hash || location.hash === "#/") {
    location.hash = workspaceHome();
  } else {
    route();
  }
}

export async function refreshMeta() {
  try {
    state.meta = await api("/api/meta");
    state.company = state.meta.company;
    state.gstMode = state.meta.gstMode;
    renderNav();
    renderTopbar();
  } catch (e) { /* ignore */ }
}

function renderShell() {
  renderNav();
  renderTopbar();
  for (const link of document.querySelectorAll(".workspace-home")) {
    link.setAttribute("href", workspaceHome());
    link.onclick = () => document.body.classList.remove("nav-open");
  }
  const toggle = $("sidebar-toggle");
  const layoutKey = `sithee-sidebar-collapsed:${state.user.role}:${state.user.id}`;
  let collapsed = false;
  try { collapsed = localStorage.getItem(layoutKey) === "true"; } catch (_) { /* Use the expanded default. */ }
  function applySidebarLayout() {
    const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
    document.body.classList.toggle("sidebar-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  }
  toggle.innerHTML = icon("chevron", 14);
  applySidebarLayout();
  toggle.onclick = () => {
    collapsed = !collapsed;
    applySidebarLayout();
    try { localStorage.setItem(layoutKey, String(collapsed)); } catch (_) { /* Keep the new layout for this page. */ }
  };
  $("user-name").textContent = state.user.name;
  $("user-role").textContent = roleLabel(state.user.role);
  $("avatar").textContent = (state.user.name || state.user.username).trim().charAt(0).toUpperCase();
  $("logout-btn").onclick = logout;
  $("profile-btn").onclick = changePassword;
  $("user-btn").onclick = e => {
    e.stopPropagation();
    $("user-dropdown").hidden = !$("user-dropdown").hidden;
  };
  document.addEventListener("click", e => {
    if (!e.target.closest("#user-menu")) $("user-dropdown").hidden = true;
  });
  $("menu-btn").onclick = () => document.body.classList.toggle("nav-open");
  document.addEventListener("click", e => {
    if (document.body.classList.contains("nav-open") && !e.target.closest("#sidebar, #menu-btn, #sidebar-editor")) {
      document.body.classList.remove("nav-open");
    }
  });
}

function defaultSidebarItems() {
  return (navFor[state.user.role] || []).map(item => ({ ...item, visible: true }));
}

function sidebarKey() {
  return `sithee-sidebar-modules:${state.user.role}:${state.user.id}`;
}

function sidebarItems() {
  const remaining = new Map(defaultSidebarItems().map(item => [item.href, item]));
  const ordered = [];
  try {
    const saved = JSON.parse(localStorage.getItem(sidebarKey()));
    if (Array.isArray(saved)) {
      for (const preference of saved) {
        const href = preference?.href === "#/customers" ? "#/contacts" : preference?.href;
        const item = remaining.get(href);
        if (!item) continue;
        ordered.push({ ...item, visible: preference.visible !== false });
        remaining.delete(item.href);
      }
    }
  } catch (_) { /* Start with role defaults when preferences cannot be read. */ }
  return [...ordered, ...remaining.values()];
}

$("sidebar-customize").innerHTML = `${icon("sliders", 17)}<span class="nav-text">Customize sidebar</span>`;
$("sidebar-customize").onclick = () => {
  const list = $("sidebar-editor-list");
  const error = $("sidebar-editor-error");
  let draft = sidebarItems();

  function renderOptions() {
    list.innerHTML = draft.map(({ label, icon: itemIcon, visible }, index) => `
      <li class="sidebar-editor-item">
        <label><input type="checkbox" ${visible ? "checked" : ""}>${icon(itemIcon)}<span>${esc(label)}</span></label>
        <div class="sidebar-editor-order">
          <button type="button" class="btn icon-btn" data-move="-1" aria-label="Move ${esc(label)} up" ${index === 0 ? "disabled" : ""}>${icon("arrowUp")}</button>
          <button type="button" class="btn icon-btn" data-move="1" aria-label="Move ${esc(label)} down" ${index === draft.length - 1 ? "disabled" : ""}>${icon("arrowDown")}</button>
        </div>
      </li>`).join("");
  }

  list.onchange = event => {
    const index = Array.from(list.children).indexOf(event.target.closest("li"));
    draft[index].visible = event.target.checked;
  };
  list.onclick = event => {
    const button = event.target.closest("[data-move]");
    if (!button || button.disabled) return;
    const index = Array.from(list.children).indexOf(button.closest("li"));
    const next = index + Number(button.dataset.move);
    [draft[index], draft[next]] = [draft[next], draft[index]];
    renderOptions();
    const row = list.children[next];
    const sameDirection = row.querySelector(`[data-move="${button.dataset.move}"]:enabled`);
    (sameDirection || row.querySelector("button:enabled")).focus();
  };
  $("sidebar-editor-reset").onclick = () => {
    draft = defaultSidebarItems();
    renderOptions();
  };
  $("sidebar-editor-cancel").onclick = () => sidebarEditor.close();
  sidebarEditor.querySelector("form").onsubmit = event => {
    event.preventDefault();
    const preferences = draft.map(({ href, visible }) => ({ href, visible }));
    try {
      localStorage.setItem(sidebarKey(), JSON.stringify(preferences));
    } catch (_) {
      error.textContent = "The browser couldn't save your sidebar preferences.";
      error.hidden = false;
      return;
    }
    sidebarEditor.close();
    renderNav();
    toast("Sidebar preferences saved.", "ok");
  };
  error.hidden = true;
  renderOptions();
  sidebarEditor.showModal();
};

function renderNav() {
  const items = sidebarItems().filter(item => item.visible);
  const counts = state.meta?.counts || {};
  $("nav").innerHTML = items.map(it => {
    const count = it.count ? counts[it.count] : null;
    const label = count == null ? it.label : `${it.label} ${count}`;
    return `<button type="button" class="nav-item" data-href="${it.href}" aria-label="${esc(label)}" title="${esc(it.label)}">
      ${icon(it.icon)}<span class="nav-text">${esc(it.label)}</span>
      ${count == null ? "" : `<span class="nav-count">${count}</span>`}
    </button>`;
  }).join("");
  $("nav").querySelectorAll(".nav-item").forEach(btn => {
    btn.onclick = () => {
      document.body.classList.remove("nav-open");
      location.hash = btn.dataset.href.slice(1);
    };
  });
  markNav();
}

function markNav() {
  const { path, query } = parseHash();
  const modulePath = path.startsWith("/invoice/") ? "/bills" : "/" + path.split("/")[1];
  const items = Array.from($("nav").querySelectorAll(".nav-item"));
  const review = path === "/bills" && query.status === "awaiting"
    ? items.find(item => item.dataset.href === "#/bills?status=awaiting")
    : null;
  const active = review || items.find(item => item.dataset.href === "#" + modulePath);
  for (const item of items) {
    if (item === active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}

function renderTopbar() {
  $("gst-mode").innerHTML = `${icon("shield")} ${state.gstMode === "sandbox" ? "Sandbox mode" : "Live integration"}`;
  $("mode-chip").className = "mode-chip" + (state.gstMode === "sandbox" ? "" : " live");
  $("mode-chip").textContent = state.gstMode === "sandbox" ? "Sandbox" : "Live";
  $("topbar-date").textContent = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Calcutta", weekday: "short", day: "2-digit", month: "short", year: "numeric" }).format(new Date());
}

async function logout() {
  await post("/api/auth/logout").catch(() => {});
  showLogin();
  location.hash = "";
}

function changePassword() {
  $("user-dropdown").hidden = true;
  const { root, close } = openModal({
    title: "Change password",
    subtitle: "Use at least 8 characters. All active sessions stay signed in until they expire.",
    body: `
      <div class="form-grid">
        <label class="field span-2"><span>Current password</span><input class="input" type="password" name="current" autocomplete="current-password"></label>
        <label class="field"><span>New password</span><input class="input" type="password" name="next" autocomplete="new-password"></label>
        <label class="field"><span>Re-enter new password</span><input class="input" type="password" name="confirm" autocomplete="new-password"></label>
      </div>`,
    footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Update password</button>`
  });
  root.querySelector("[data-cancel]").onclick = close;
  root.querySelector("[data-save]").onclick = async e => {
    const v = {};
    root.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
    if (v.next !== v.confirm) return toast("Passwords do not match", "err");
    if (v.next.length < 8) return toast("New password must be at least 8 characters", "err");
    try {
      await post("/api/auth/password", { current: v.current, next: v.next });
      toast("Password changed");
      close();
    } catch (err) { toast(err.message, "err"); }
  };
}

/* ---------------- login form ---------------- */
$("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("login-btn");
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Signing in…";
  try {
    const res = await post("/api/auth/login", {
      username: $("login-user").value.trim(),
      password: $("login-pass").value
    });
    $("login-pass").value = "";
    const entryUrl = new URL(location.href);
    if (entryUrl.searchParams.has("stock-sign-in")) {
      entryUrl.searchParams.delete("stock-sign-in");
      history.replaceState(null, "", entryUrl);
      $("login-help").textContent = "Use your workspace credentials.";
    }
    await bootApp(res.user);
  } catch (err) {
    const el = $("login-error");
    el.textContent = err.message || "Sign-in failed";
    el.hidden = false;
  } finally {
    btn.disabled = false;
    btn.innerHTML = old;
  }
});
document.querySelectorAll(".demo-row").forEach(row => {
  row.onclick = () => {
    $("login-user").value = row.dataset.u;
    $("login-pass").value = row.dataset.p;
    $("login-form").requestSubmit();
  };
});
$("toggle-pass").onclick = () => {
  const input = $("login-pass");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("toggle-pass").textContent = show ? "Hide" : "Show";
};
window.addEventListener("auth:expired", () => showLogin("Your session has expired. Sign in again."));

/* ---------------- router ---------------- */
function parseHash() {
  const raw = (location.hash || "#/").slice(1);
  const [pathPart, queryPart] = raw.split("?");
  const query = Object.fromEntries(new URLSearchParams(queryPart || ""));
  const path = pathPart.startsWith("/") ? pathPart : "/" + pathPart;
  return { path, query };
}

async function route() {
  if (!state.user) return;
  purchases.closeDialogs();
  accounts.closeDialogs();
  const { path, query } = parseHash();
  if (path === "/customers" || (path === "/purchases" && query.tab === "suppliers")) {
    location.replace(path === "/customers" ? "#/contacts" : "#/contacts?tab=suppliers");
    return;
  }
  const match = routes.find(r => r.pattern.test(path));
  document.body.classList.toggle("accounts-page", match?.view === "accounts");
  const purchasePage = match?.view === "purchases" && match.roles.includes(state.user.role);
  document.body.classList.toggle("purchase-module", purchasePage);
  if (purchasePage) { $("crumb").setAttribute("role", "heading"); $("crumb").setAttribute("aria-level", "1"); }
  else { $("crumb").removeAttribute("role"); $("crumb").removeAttribute("aria-level"); }
  const billingDesk = ["l1", "l2"].includes(state.user.role) && (match?.view === "new-bill" || state.user.role === "l2" && match?.view === "bill");
  document.body.classList.toggle("billing-focus", billingDesk);
  document.body.classList.remove("nav-open");
  if (!match) {
    $("view").innerHTML = `<div class="card card-pad"><h2>Page not found</h2><p class="muted mt-1">The page you requested does not exist.</p><p class="mt-2"><a class="btn btn-primary" href="#/dashboard">Go to dashboard</a></p></div>`;
    return;
  }
  if (match.roles && !match.roles.includes(state.user.role)) {
    $("view").innerHTML = `<div class="card card-pad"><h2>Not permitted</h2><p class="muted mt-1">Your role (${roleLabel(state.user.role)}) cannot open this page.</p><p class="mt-2"><a class="btn btn-primary" href="#/dashboard">Go to dashboard</a></p></div>`;
    return;
  }
  const modalRoot = $("modal-root");
  if (modalRoot) modalRoot.innerHTML = "";
  document.body.style.overflow = "";
  const title = match.title || "Sithee";
  $("crumb").textContent = title;
  document.title = `${title} · Sithee Noodles`;
  markNav();
  const viewRoot = $("view");
  if (viewRoot.firstElementChild?.dataset.workspace !== match.view) {
    viewRoot.innerHTML = `<div class="loading-state">${icon("refresh", 20)} Loading…</div>`;
  }
  try {
    const view = billingDesk ? billing : viewModules[match.view];
    const params = {};
    if (match.pattern.source.includes("([^/]+)")) {
      const m = path.match(match.pattern);
      params.id = m[1];
    }
    await view.render(viewRoot, { params, query: billingDesk && params.id ? { ...query, id: params.id } : query, state, refreshMeta });
  } catch (err) {
    console.error(err);
    if (err.status === 401) return;
    $("view").innerHTML = `<div class="card card-pad"><div class="alert-strip danger">${icon("warning")}<div><b>Something went wrong</b><div>${esc(err.message || "Unable to load this page")}</div></div></div><button class="btn mt-2" id="retry-btn">Retry</button></div>`;
    const retry = $("retry-btn");
    if (retry) retry.onclick = () => location.reload();
  }
  window.scrollTo({ top: 0 });
}

window.addEventListener("hashchange", () => { if (state.user) route(); });

/* ---------------- boot ---------------- */
(async function boot() {
  if (new URLSearchParams(location.search).get("stock-sign-in") === "1") {
    $("login-help").textContent = "Sign in to Main records to update stock for the selected product.";
    showLogin();
    return;
  }
  try {
    const me = await api("/api/auth/me");
    await bootApp(me.user);
  } catch (_) {
    showLogin();
  }
})();
