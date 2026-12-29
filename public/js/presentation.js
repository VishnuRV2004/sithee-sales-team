/* Main records works with the final bill; preparation and owner views retain provenance. */
export const showRevisionDetails = role => role !== "l1";

// Present old annotations without changing the stored audit record.
export const workspaceText = value => String(value ?? '').replace(/\bLogin\s*([123])\b/gi,
  (_, number) => ({ 1: 'Main records', 2: 'Bill preparation', 3: 'Owner' })[number]);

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
