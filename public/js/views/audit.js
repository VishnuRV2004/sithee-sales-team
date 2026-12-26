/* Audit trail and GST API call log. */

import { get } from "../api.js";
import { historyForRole } from "../presentation.js";
import { esc, fmtDateTime, icon, emptyState } from "../ui.js";

export async function render(root, ctx) {
  const role = ctx.state.user.role;
  const audit = await get("/api/audit?limit=100");
  audit.audit = historyForRole(audit.audit, role);
  let logs = [];
  if (role === "l1" || role === "admin") {
    try { logs = (await get("/api/api-logs?limit=30")).logs; } catch (_) { logs = []; }
  }

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">Audit trail</div>
        <div class="page-sub">${role === "l1" ? "Bill activity and GST API calls" : "Every action and GST API call, in order"}</div>
      </div>
      <div class="filters">
        <div class="search">${icon("search")}<input class="input" id="audit-search" placeholder="Filter by bill, actor, action…"></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><div class="card-title">${role === "l1" ? "Bill activity" : "System audit"}</div><span class="pill muted">${audit.audit.length} events</span></div>
        ${audit.audit.length ? `<div class="card-pad" id="audit-list" style="padding-top:4px">
          ${audit.audit.map(a => `
            <div class="activity-row" data-text="${esc((a.bill_id || "") + " " + a.actor + " " + a.action + " " + (a.detail || "")).toLowerCase()}">
              <span class="activity-dot ${/cancel|return/i.test(a.action) ? "danger" : /flag|extend/i.test(a.action) ? "warn" : "ok"}"></span>
              <div class="grow">
                <div>${esc(a.action)}</div>
                <small>${a.bill_id ? esc(a.bill_id) + " · " : ""}${fmtDateTime(a.created_at)} · ${actorLabel(a)}</small>
                ${a.detail ? `<div class="tiny muted">${esc(typeof a.detail === "string" ? a.detail : JSON.stringify(a.detail))}</div>` : ""}
              </div>
            </div>`).join("")}
        </div>` : emptyState("No audit events", "Actions on bills will appear here.", "audit")}
      </div>

      ${role === "l1" || role === "admin" ? `
      <div class="card">
        <div class="card-head"><div><div class="card-title">GST API call log</div><div class="card-sub">Requests sent to the IRP / e-way bill portal</div></div><span class="pill ${ctx.state.gstMode === "sandbox" ? "info" : "ok"}">${ctx.state.gstMode}</span></div>
        ${logs.length ? `<div class="card-pad" style="padding-top:4px">
          ${logs.map(l => `<details class="activity-row" style="align-items:flex-start">
            <summary style="cursor:pointer;flex:1"><b>${esc(l.provider)} · ${esc(l.mode)}</b> <span class="tiny muted">${esc(l.endpoint)}</span>
              <div class="tiny muted">${fmtDateTime(l.created_at)} · ${esc(l.status)}</div></summary>
            <pre class="audit-json">${esc(truncate(l.request))}\n\n${esc(truncate(l.response))}</pre>
          </details>`).join("")}
        </div>` : `<div class="empty">No API calls logged yet.</div>`}
      </div>` : ""}
    </div>`;

  const search = root.querySelector("#audit-search");
  if (search) search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    root.querySelectorAll("[data-text]").forEach(row => {
      row.style.display = !term || row.dataset.text.includes(term) ? "" : "none";
    });
  };
}

function actorLabel(a) {
  const roles = { l1: "Login 1", l2: "Login 2", l3: "Owner", ai: "AI assist", system: "System" };
  if (a.actor === "system" || a.actor === "ai-assist") return roles[a.role] || "System";
  return esc(a.actor) + (a.role && roles[a.role] ? " (" + roles[a.role] + ")" : "");
}

function truncate(value) {
  if (!value) return "";
  let text = typeof value === "string" ? value : JSON.stringify(value);
  try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (_) { /* keep */ }
  return text.length > 3000 ? text.slice(0, 3000) + "\n…" : text;
}
