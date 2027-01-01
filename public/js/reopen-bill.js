import { post } from "./api.js";
import { confirmDialog, esc } from "./ui.js";

export function canEditFinishedBill(bill, role) {
  return role === "l2" && bill.createdRole === "l2" && !bill.registered &&
    bill.status === "posted" && bill.canReopen;
}

export async function editFinishedBill(bill) {
  const from = location.hash;
  const confirmed = await confirmDialog({
    title: "Edit finished bill?",
    message: `Bill ${esc(bill.invoiceNo || bill.id)} will return to draft. The previous version stays in Bill history. Confirm payment again and post the corrected bill to update Main records.`,
    confirmLabel: "Reopen for editing",
  });
  if (!confirmed || location.hash !== from) return false;
  const { bill: reopened } = await post(`/api/bills/${encodeURIComponent(bill.id)}/reopen`, {
    expectedUpdatedAt: bill.updatedAt,
  });
  if (location.hash === from) location.hash = "#/new-bill?id=" + encodeURIComponent(reopened.id);
  return true;
}
