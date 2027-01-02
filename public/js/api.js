/* API client — same-origin fetch with cookies and JSON error handling. */

let selectedUserId = null;
export const salesChangeKey = "sithee-sales-changed";
try { selectedUserId = sessionStorage.getItem('sithee-account'); } catch (_) { /* Memory-only selection when storage is unavailable. */ }

export function selectSessionUser(id) {
  selectedUserId = id == null ? null : String(id);
  try {
    if (selectedUserId) sessionStorage.setItem('sithee-account', selectedUserId);
    else sessionStorage.removeItem('sithee-account');
  } catch (_) { /* Cookies remain HttpOnly; only the account ID is stored here. */ }
}

function accountHeaders() {
  return selectedUserId ? { 'x-sithee-user': selectedUserId } : {};
}

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function parse(res) {
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
  return { res, text, json };
}

export async function api(path, { method = "GET", body, raw = false, signal } = {}) {
  const headers = path === '/api/auth/login' ? {} : accountHeaders();
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(path, {
    method, headers, credentials: "same-origin",
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal
  });
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent("auth:expired"));
  }
  const out = await parse(res);
  if (!res.ok) {
    const msg = (out.json && (out.json.error || out.json.message)) || `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, out.json);
  }
  if (method === "POST" && /^\/api\/bills\/[^/]+\/(?:post|add-to-sales|reopen|regeneration\/accept|preparation-destination)$/.test(path)) {
    try { localStorage.setItem(salesChangeKey, String(performance.timeOrigin + performance.now())); }
    catch (_) { /* The register also refreshes on focus and on a timer. */ }
  }
  return raw ? out : out.json;
}

export const get = (path, opts) => api(path, { ...opts, method: "GET" });
export const post = (path, body, opts) => api(path, { ...opts, method: "POST", body });
export const put = (path, body, opts) => api(path, { ...opts, method: "PUT", body });

export async function getSvg(path) {
  const { res, text } = await get(path, { raw: true });
  if (!res.headers.get("content-type")?.startsWith("image/svg+xml")) throw new Error("The document QR is not available");
  return text;
}

export async function downloadCsv(path, filename) {
  const res = await fetch(path, { headers: accountHeaders(), credentials: "same-origin" });
  if (!res.ok) throw new ApiError("Export failed", res.status);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
