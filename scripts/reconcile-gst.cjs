"use strict";

const [billId, operator, reason = ""] = process.argv.slice(2);
try {
  if (!billId || !operator) {
    throw new Error('Usage: npm run reconcile:gst -- BILL_ID MAIN_USERNAME "Provider confirmed that no document was issued"');
  }
  require("../src/gst/issue-lock").releaseUnconfirmedIssue(billId, operator.trim().toLowerCase(), reason.trim());
  console.log("GST document generation can be retried for this bill");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
