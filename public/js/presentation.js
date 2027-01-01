/* Main records works with the final bill; preparation and owner views show revisions. */
export const showRevisionDetails = role => role !== "l1";

// Present old annotations without changing the stored audit record.
export const workspaceText = value => String(value ?? '').replace(/\bLogin\s*([123])\b/gi,
  (_, number) => ({ 1: 'Main records', 2: 'Bill preparation', 3: 'Owner' })[number]);

const billActorFields = new Set([
  "actor", "role", "username", "createdby", "createdrole", "reviewedby", "reviewer", "aireviewer",
  "appliedby", "deletedby", "discardedby", "approvedby", "postedby", "preparedby"
]);

function billActivityText(text) {
  return text.replace(/^Returned to (?:bill preparation|Login\s*2)\b/i, "Returned for correction")
    .replace(/^(?:Draft )?submitted to (?:main records|Login\s*1)\b/i, "Draft submitted for review")
    .replace(/^Approved in (?:bill preparation|main records|Login\s*[12])$/i, "Draft approved");
}

function readAuditDetail(detail) {
  if (typeof detail === "string") {
    try {
      const parsed = JSON.parse(detail);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* Older events can have free text detail. */ }
  }
  return detail;
}

export function billActivityForDisplay(event) {
  let detail = readAuditDetail(event.detail);
  if (detail && typeof detail === "object") {
    detail = JSON.parse(JSON.stringify(detail, (key, value) => {
      const field = key.replace(/_/g, "").toLowerCase();
      if (billActorFields.has(field)) return undefined;
      if (field === "originalsnapshot" || field === "aianalysis") {
        const snapshot = readAuditDetail(value);
        return typeof snapshot === "object" ? snapshot : undefined;
      }
      return field === "approvalnote" && typeof value === "string" ? billActivityText(value) : value;
    }));
  } else if (typeof detail === "string") {
    detail = /^Reviewed by\s/i.test(detail) ? null : billActivityText(detail);
  }
  return { ...event, actor: null, role: null, action: billActivityText(event.action), detail };
}

export function historyForRole(events, role) {
  const visible = showRevisionDetails(role) ? events : events.filter(event => !/regenerat|AI[ -]?(assist|draft)|AI.*revis/i.test(event.action))
    .map(event => /original bill uploaded/i.test(event.action)
      ? { ...event, action: "Bill prepared", detail: null }
      : event);
  let changed = false;
  const displayed = visible.map(event => {
    const action = workspaceText(event.action);
    const detail = typeof event.detail === 'string' ? workspaceText(event.detail) : event.detail;
    if (action === event.action && detail === event.detail) return event;
    changed = true;
    return { ...event, action, detail };
  });
  return changed ? displayed : visible;
}
