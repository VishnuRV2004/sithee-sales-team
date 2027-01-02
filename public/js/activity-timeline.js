import { billActivityForDisplay, workspaceText } from "./presentation.js";
import { esc, fmtDateTime, money2, paymentTypeLabel } from "./ui.js";

const workspaceNames = { l1: "Main records", l2: "Bill preparation", l3: "Owner", ai: "AI assist", system: "System" };
const workspaceAccounts = { l1: "main", l2: "prep", l3: "owner", ai: "ai-assist", system: "system" };
const currencyFields = new Set(["amount", "total", "unitCost", "discount", "reduction"]);

function eventActor({ actor, role }) {
  const workspace = workspaceNames[role];
  if (!workspace) return workspaceText(actor);
  return actor && actor !== workspaceAccounts[role] ? `${workspaceText(actor)} (${workspace})` : workspace;
}

function displayField(key) {
  const phrase = key.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bid\b/g, "ID");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

function detailFields(fields) {
  if (!fields.length) return "";
  return `<dl class="activity-timeline-facts">${fields.map(([label, value]) =>
    `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;
}

function detailMarkup({ action, detail }) {
  if (!detail) return "";
  if (typeof detail === "string") {
    try {
      const parsed = JSON.parse(detail);
      if (parsed && typeof parsed === "object") detail = parsed;
    } catch { /* Older rows can contain plain text. */ }
    if (typeof detail === "string") return `<p class="activity-timeline-note">${esc(workspaceText(detail))}</p>`;
  }

  if (action === "Payment allocation saved" && Array.isArray(detail.parts)) {
    const fields = [["Payment type", paymentTypeLabel(detail.method) || detail.method], ...detail.parts.map(part => {
      const amount = money2(part.amount);
      const label = detail.parts.length === 1 && part.method === detail.method ? "Amount" : paymentTypeLabel(part.method) || part.method;
      return [label, part.reference ? `${amount} · Ref. ${part.reference}` : amount];
    })];
    if (detail.cashReceived != null) fields.push(["Cash received", money2(detail.cashReceived)], ["Change", money2(detail.cashChange ?? 0)]);
    if (detail.needsReview) fields.push(["Payment status", "Needs review"]);
    return detailFields(fields);
  }

  const entries = Object.entries(detail);
  const fields = entries.filter(([, value]) => value != null && value !== "" && typeof value !== "object").map(([key, value]) => {
    const formatted = typeof value === "boolean" ? (value ? "Yes" : "No")
      : typeof value === "number" && currencyFields.has(key) ? money2(value)
        : key === "method" ? paymentTypeLabel(value) || value : workspaceText(value);
    return [displayField(key), formatted];
  });
  const structured = entries.filter(([, value]) => value && typeof value === "object");
  return detailFields(fields) + (structured.length ? `<details class="activity-timeline-extra"><summary>Technical details</summary>
    <pre class="audit-json">${esc(workspaceText(JSON.stringify(Object.fromEntries(structured), null, 2)))}</pre></details>` : "");
}

export function activityTimeline(events, { compact = false, searchable = false, billOnly = false } = {}) {
  if (!events.length) return '<p class="muted activity-timeline-empty">No activity recorded yet.</p>';
  return `<ol class="activity-timeline${compact ? " is-compact" : ""}" role="list">${events.map(entry => {
    const event = billOnly || entry.bill_id ? billActivityForDisplay(entry) : entry;
    const tone = /cancel|return|reject|delet|revers|discard/i.test(event.action) ? "negative"
      : /flag|extend|expir/i.test(event.action) ? "attention"
        : /approv|post|receiv|cleared|generat/i.test(event.action) ? "positive" : "neutral";
    const actor = eventActor(event);
    const search = searchable ? ` data-text="${esc([event.bill_id, event.actor, JSON.stringify(event.detail)].join(" ").toLowerCase())}"` : "";
    return `<li class="activity-timeline-entry ${tone}" data-list-row${search}>
      <div class="activity-timeline-title">${esc(event.action)}</div>
      <div class="activity-timeline-meta">
        <time datetime="${esc(event.created_at)}">${fmtDateTime(event.created_at, !compact)}</time>
        ${actor ? `<span>${esc(actor)}</span>` : ""}
        ${event.bill_id ? `<span class="mono">${esc(event.bill_id)}</span>` : ""}
      </div>
      ${compact ? "" : detailMarkup(event)}
    </li>`;
  }).join("")}</ol>`;
}
