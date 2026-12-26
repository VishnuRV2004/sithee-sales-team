/* Login 1 works with the final bill; preparation and owner views retain provenance. */
export const showRevisionDetails = role => role !== "l1";

export function historyForRole(events, role) {
  if (showRevisionDetails(role)) return events;
  return events.filter(event => !/regenerat|AI[ -]?(assist|draft)|AI.*revis/i.test(event.action))
    .map(event => /original bill uploaded/i.test(event.action)
      ? { ...event, action: "Bill prepared", detail: null }
      : event);
}
