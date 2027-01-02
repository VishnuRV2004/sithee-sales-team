/* Post a bill with confirmed payment and any required documents. */
import { post } from "./api.js";

export function savesSaleOnPrint(bill, role) {
  return bill.createdRole === role && !bill.preparationOnly && !bill.deletedAt &&
    ["preparing", "awaiting", "approved"].includes(bill.status) && !!bill.paymentPlan && !bill.paymentPlan.needsReview;
}

export function missingInvoiceDocuments(bill) {
  return [
    bill.assessment?.einvRequired && !bill.irnActive ? "e-invoice" : "",
    bill.assessment?.ewbRequired && (!bill.ewbActive || bill.ewbExpired) ? "valid e-way bill" : ""
  ].filter(Boolean);
}

export async function postPendingSale(bill, role) {
  if (!savesSaleOnPrint(bill, role)) return bill;
  const missing = missingInvoiceDocuments(bill);
  if (missing.length) throw new Error(`Generate ${missing.join(" and ")} before posting this sale`);
  return (await post(`/api/bills/${encodeURIComponent(bill.id)}/add-to-sales`, { expectedUpdatedAt: bill.updatedAt })).bill;
}
