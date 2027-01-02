/* UI primitives: formatting, icons, modals, toasts, charts. */

const IST_TZ = "Asia/Calcutta";

export const documentWatermark = '<span class="document-watermark" aria-hidden="true">Sithee Foods</span>';

export const esc = s => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const money = n => {
  const v = Math.round(Number(n) || 0);
  return (v < 0 ? "−₹" : "₹") + Math.abs(v).toLocaleString("en-IN");
};
export const money2 = n => "₹" + (Math.round((Number(n) + Number.EPSILON) * 100) / 100)
  .toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = n => (Math.round((Number(n) + Number.EPSILON) * 100) / 100)
  .toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const paymentTypes = { cash: "Cash", card: "Card", upi: "UPI", credit: "Credit", split: "Split payment" };
export const paymentTypeLabel = method => Object.hasOwn(paymentTypes, method) ? paymentTypes[method] : "";

export function fmtDate(value) {
  if (!value) return "—";
  let v = value;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) v += "T00:00:00+05:30";
  else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(v)) v = v.replace(" ", "T") + "+05:30";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return esc(value);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TZ });
}
export function fmtDateTime(value, includeYear = false) {
  if (!value) return "—";
  let v = value;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(v)) v = v.replace(" ", "T") + "+05:30";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return esc(value);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", ...(includeYear ? { year: "numeric" } : {}), timeZone: IST_TZ }) + ", " +
    d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: IST_TZ });
}
export function fmtShortDate(value) {
  if (!value) return "—";
  const d = new Date(value.length === 10 ? value + "T00:00:00+05:30" : value);
  if (Number.isNaN(d.getTime())) return esc(value);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: IST_TZ });
}
export function todayISO() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: IST_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  review: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  register: '<path d="M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 2v20M16 2v20"/>',
  documents: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  customers: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  reports: '<path d="M3 3v18h18"/><path d="M7 16v-4M12 16V8M17 16v-6"/>',
  audit: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33 1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82 1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  preparation: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  owner: '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-5h6v5"/>',
  print: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5M12 3v12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM21 14v.01M14 21h.01M21 21h.01M18 18h.01"/>',
  truck: '<path d="M1 3h15v13H1z"/><path d="M16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  invoice: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h8"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  power: '<path d="M12 2v10m6.4-7a9 9 0 1 1-12.8 0"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m1 1 22 22"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3z"/><path d="M5 3v4M3 5h4M19 17v4M17 19h4"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M8 10h.01M16 10h.01M8 14h.01M16 14h.01"/>',
  arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  sliders: '<path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 3v6m9 0v6M6 15v6"/>',
  bank: '<path d="M3 21h18"/><path d="M5 21V10h14v11"/><path d="M3 10 12 3l9 7"/><path d="M9 21v-6h6v6"/>',
  rupee: '<path d="M6 3h12M6 8h12M6 13l8.5 8"/><path d="M6 13a3 3 0 0 0 0-6h12"/>',
  filter: '<path d="M22 3H2l8 9.5V19l4 2v-8.5z"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14 21 3"/>'
};

export function icon(name, size = 16, cls = "") {
  const paths = ICONS[name] || ICONS.info;
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export function filterLabel(label = "Filters") {
  return `${icon("filter")}<span class="filter-label">${esc(label)}</span>`;
}

export function filterDisclosure(content, open = false) {
  return `<details class="filter-disclosure"${open ? " open" : ""}>
    <summary class="btn filter-button">${filterLabel()}</summary>
    <div class="filter-options">${content}</div>
  </details>`;
}

export const STATUS = {
  preparing: { label: "In preparation", cls: "muted", dot: "muted" },
  awaiting: { label: "Awaiting review", cls: "warn", dot: "warn" },
  approved: { label: "Approved · documents", cls: "info", dot: "info" },
  posted: { label: "Posted · locked", cls: "ok", dot: "ok" }
};
export function statusPill(status) {
  const s = STATUS[status] || { label: status, cls: "muted" };
  return `<span class="pill ${s.cls}"><span class="dot ${s.dot}"></span>${s.label}</span>`;
}
export function roleLabel(role) {
  return { l1: "Main records", l2: "Bill preparation", l3: "Owner", admin: "Administrator" }[role] || role;
}

export function docChip(kind, doc) {
  if (kind === "irn") {
    if (doc.irn && doc.irnStatus === "ACT") return `<span class="doc-chip ok">${icon("shield")} IRN active</span>`;
    if (doc.irn && doc.irnStatus === "CNL") return `<span class="doc-chip danger">${icon("warning")} IRN cancelled</span>`;
    if (doc.irn) return `<span class="doc-chip warn">${icon("shield")} IRN ${esc(doc.irnStatus || "")}</span>`;
    return doc.assessment?.einvRequired === false
      ? '<span class="doc-chip">IRN not applicable</span>'
      : '<span class="doc-chip">IRN pending</span>';
  }
  if (doc.ewbNo && doc.ewbStatus === "ACT") {
    return doc.ewbExpired
      ? `<span class="doc-chip danger">${icon("warning")} E-way expired</span>`
      : `<span class="doc-chip ok">${icon("truck")} E-way active</span>`;
  }
  if (doc.ewbNo && doc.ewbStatus === "CNL") return `<span class="doc-chip danger">${icon("truck")} E-way cancelled</span>`;
  if (doc.ewbNo) return `<span class="doc-chip warn">${icon("truck")} E-way ${esc(doc.ewbStatus || "")}</span>`;
  return doc.assessment?.ewbRequired === false
    ? '<span class="doc-chip">E-way not required</span>'
    : '<span class="doc-chip">E-way pending</span>';
}

export function openModal({ title, subtitle, body, footer = "", size = "", onMount, onClose }) {
  const root = document.getElementById("modal-root");
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <div><h3>${esc(title)}</h3>${subtitle ? `<p>${subtitle}</p>` : ""}</div>
        <button class="btn btn-ghost icon-btn modal-close" data-close aria-label="Close">${icon("x")}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
    </div>`;
  root.appendChild(backdrop);
  document.body.style.overflow = "hidden";
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.body.style.overflow = "";
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
    if (onClose) onClose();
  };
  const onKey = e => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", e => { if (e.target === backdrop) close(); });
  backdrop.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", close));
  root.appendChild(backdrop);
  if (onMount) onMount(backdrop, close);
  return { root: backdrop, close };
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", danger = false, detail = "" }) {
  return new Promise(resolve => {
    let done = false;
    const { root, close } = openModal({
      title,
      subtitle: "",
      body: `<p style="font-size:13px;color:var(--ink-2);line-height:1.6">${message}</p>${detail ? `<div class="alert-strip ${danger ? "danger" : ""}" style="margin-top:12px">${icon("info")}<div>${detail}</div></div>` : ""}`,
      footer: `<button class="btn" data-cancel>Cancel</button><button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-ok>${confirmLabel}</button>`,
      size: "modal-sm",
      onClose: () => { if (!done) resolve(false); }
    });
    root.querySelector("[data-cancel]").onclick = () => { done = true; close(); resolve(false); };
    root.querySelector("[data-ok]").onclick = () => { done = true; close(); resolve(true); };
    root.addEventListener("click", e => { if (e.target === root && !done) resolve(false); });
  });
}

export function toast(message, type = "ok", detail = "") {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const ic = type === "err" ? "warning" : type === "warn" ? "warning" : type === "info" ? "info" : "check";
  el.innerHTML = `${icon(ic)}<div><b>${esc(message)}</b>${detail ? `<span>${esc(detail)}</span>` : ""}</div>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity .25s, transform .25s";
    el.style.opacity = "0";
    el.style.transform = "translateX(10px)";
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

export function formValues(root) {
  const out = {};
  root.querySelectorAll("[name]").forEach(el => {
    if (el.type === "checkbox") out[el.name] = el.checked;
    else out[el.name] = el.value;
  });
  return out;
}

export function fieldErr(container, name, message) {
  const el = container.querySelector(`[name="${name}"]`);
  if (!el) return;
  el.style.borderColor = "var(--danger)";
  let err = el.parentElement.querySelector(".inplace-error");
  if (!err) {
    err = document.createElement("div");
    err.className = "inplace-error";
    el.parentElement.appendChild(err);
  }
  err.textContent = message;
}

export function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span>${esc(label || "Working…")}`;
  } else {
    button.disabled = false;
    if (button.dataset.label) button.innerHTML = button.dataset.label;
  }
}

export function barChart(items, { height = 190, max = null, valueFmt = v => money(v), color = "var(--accent)" } = {}) {
  const w = 640, h = height, padX = 10, padTop = 18, padBottom = 28;
  const innerH = h - padTop - padBottom;
  const values = items.map(d => Number(d.value) || 0);
  const top = max || Math.max(1, ...values);
  const bw = (w - padX * 2) / items.length;
  let bars = "";
  items.forEach((d, i) => {
    const val = Number(d.value) || 0;
    const bh = Math.max(val > 0 ? 4 : 0, (val / top) * innerH);
    const x = padX + i * bw + bw * 0.22;
    const barW = bw * 0.56;
    bars += `<rect class="bar-rect" x="${x.toFixed(1)}" y="${(h - padBottom - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}"><title>${esc(d.label)}: ${valueFmt(val)}</title></rect>`;
    if (val > 0) bars += `<text x="${(x + barW / 2).toFixed(1)}" y="${(h - padBottom - bh - 5).toFixed(1)}" text-anchor="middle" class="label">${esc(d.short || valueFmt(val).replace("₹", ""))}</text>`;
    bars += `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle">${esc(d.label)}</text>`;
  });
  const grid = [0.25, 0.5, 0.75, 1].map(p =>
    `<line class="gridline" x1="${padX}" x2="${w - padX}" y1="${(padTop + innerH * (1 - p)).toFixed(1)}" y2="${(padTop + innerH * (1 - p)).toFixed(1)}"/>`
  ).join("");
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Bar chart">${grid}${bars}</svg>`;
}

export function qtyInput(value, attrs = "") {
  return `<input type="number" class="input" min="0" step="0.01" value="${esc(value)}" ${attrs}>`;
}

export function spinner() {
  return `<span class="spinner"></span>`;
}

export function emptyState(title, text = "", iconName = "documents") {
  return `<div class="empty">${icon(iconName, 34)}<div><b>${esc(title)}</b>${text ? `<div class="tiny mt-1">${esc(text)}</div>` : ""}</div></div>`;
}

/** Indian amount in words, e.g. "Rupees One Lakh Twenty-Three Thousand Four Hundred Fifty-Six Only". */
export function amountInWords(amount) {
  const n = Math.round(Number(amount) || 0);
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = x => x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : "");
  const three = x => x > 99 ? ones[Math.floor(x / 100)] + " Hundred" + (x % 100 ? " " + two(x % 100) : "") : two(x);
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = n % 1000;
  const parts = [];
  if (crore) parts.push(three(crore) + " Crore");
  if (lakh) parts.push(two(lakh) + " Lakh");
  if (thousand) parts.push(two(thousand) + " Thousand");
  if (hundred) parts.push(three(hundred));
  return (n < 0 ? "Minus " : "") + (parts.length ? parts.join(" ") : "Zero") + " Rupees Only";
}

const BASE36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function validateGstin(gstin) {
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

/** State options for selects. */
export function stateOptions(states) {
  return Object.entries(states || {});
}
