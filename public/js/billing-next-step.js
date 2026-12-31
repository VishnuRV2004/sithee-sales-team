import { post } from "./api.js";

export function canContinueIssuing(bill, role) {
  return role === "l1" && !bill.deletedAt && (
    bill.status === "awaiting" || bill.status === "preparing" && bill.createdRole === role &&
    bill.paymentPlan && !bill.paymentPlan.needsReview
  );
}

export function continuesToDocuments(bill) {
  return Boolean(bill.assessment?.einvRequired || bill.assessment?.ewbRequired);
}

export async function continueIssuing(bill, note = "Continued to issuing") {
  const result = await post(`/api/bills/${encodeURIComponent(bill.id)}/approve`, {
    note,
    expectedUpdatedAt: bill.updatedAt,
  });
  return result.bill;
}
