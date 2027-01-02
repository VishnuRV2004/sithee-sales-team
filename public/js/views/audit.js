/* Audit trail and GST API call log. */

import { get } from "../api.js";
import { activityTimeline } from "../activity-timeline.js";
import { historyForRole, workspaceText } from "../presentation.js";
import { esc, fmtDateTime, icon, emptyState } from "../ui.js";
import { prefixSearch } from "../list-search.js";
import { bindListSearch, listSearchField } from "../operations-ui.js";

export async function auditTrail(ctx) {
  const role = ctx.state.user.role;
  const showApiLogs = role === "l1" || role === "admin";
  const audit = await get("/api/audit?limit=100");
  audit.audit = historyForRole(audit.audit, role);
  let logs = [];
  if (showApiLogs) {
    try { logs = (await get("/api/api-logs?limit=30")).logs; } catch (_) { logs = []; }
  }

  return `
    <div class="page-head">
      <div>
        <h2 class="section-title">Audit trail</h2>
        <div class="page-sub">Sales, purchases, stock and account activity${showApiLogs ? ", plus GST API calls" : ""}</div>
      </div>
      <div class="filters">
        <div class="search">${icon("search")}<input class="input" id="audit-search" type="search" aria-label="Search audit trail" placeholder="Filter by bill, actor, action…"></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><div class="card-title">System activity</div><span class="pill muted">${audit.audit.length} events</span></div>
        ${audit.audit.length ? `<div class="card-pad" id="audit-list">
          ${activityTimeline(audit.audit, { searchable: true })}
          <p class="muted" id="audit-no-matches" role="status" hidden>No activity matches your search.</p>
        </div>` : emptyState("No audit events", "Actions on bills will appear here.", "audit")}
      </div>

      ${showApiLogs ? `
      <div class="card" data-search-section>
        <div class="card-head"><div><div class="card-title">GST API call log</div><div class="card-sub">Requests sent to the IRP / e-way bill portal</div></div>${logs.length ? listSearchField("Search GST API calls", "Provider, endpoint or result") : ""}</div>
        ${logs.length ? `<div class="card-pad" style="padding-top:4px">
          ${logs.map(l => `<details class="activity-row" data-list-row data-search-text="${esc([l.provider, l.mode, l.endpoint, l.status, l.created_at].join(" "))}" style="align-items:flex-start">
            <summary style="cursor:pointer;flex:1"><b>${esc(l.provider)} · ${esc(l.mode)}</b> <span class="tiny muted">${esc(l.endpoint)}</span>
              <div class="tiny muted">${fmtDateTime(l.created_at)} · ${esc(l.status)}</div></summary>
            <pre class="audit-json">${esc(truncate(l.request))}\n\n${esc(truncate(l.response))}</pre>
          </details>`).join("")}
        </div>` : `<div class="empty">No API calls logged yet.</div>`}
      </div>` : ""}
    </div>`;
}

export function bindAuditSearch(root) {
  bindListSearch(root);
  const search = root.querySelector("#audit-search");
  if (search) search.oninput = () => {
    const matchesText = prefixSearch(search.value);
    const rows = root.querySelectorAll("#audit-list [data-text]");
    let matches = 0;
    rows.forEach(row => {
      const contents = `${row.dataset.text} ${row.textContent.replace(/\s+/g, " ").toLowerCase()}`;
      row.hidden = !matchesText(contents);
      if (!row.hidden) matches++;
    });
    const empty = root.querySelector("#audit-no-matches");
    if (empty) empty.hidden = matches > 0;
  };
}

function truncate(value) {
  if (!value) return "";
  let text = typeof value === "string" ? value : JSON.stringify(value);
  try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (_) { /* keep */ }
  text = workspaceText(text);
  return text.length > 3000 ? text.slice(0, 3000) + "\n…" : text;
}
