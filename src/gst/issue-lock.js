"use strict";

const { get, run, transaction } = require("../db");
const { HttpError } = require("../http");

const reviewDelay = 120000;

function pendingDocumentMessage(id) {
  const attempt = get("SELECT * FROM gst_document_issues WHERE bill_id=?", id);
  if (!attempt) return null;
  if (attempt.needs_review || Date.now() - Date.parse(attempt.started_at) >= reviewDelay) {
    return `Check ${attempt.document_type} ${attempt.reference} with the GST provider before retrying.`;
  }
  return `Generation of ${attempt.document_type} ${attempt.reference} is in progress.`;
}

function assertNoDocumentIssue(id) {
  const message = pendingDocumentMessage(id);
  if (message) throw new HttpError(409, message);
}

async function issueDocument({ bill, type, reference = bill.invoice_no, gst, submit, save }) {
  if (!reference) throw new HttpError(400, "Assign an invoice number before generating a GST document");
  transaction(() => {
    assertNoDocumentIssue(bill.id);
    const current = get("SELECT updated_at,irn,ewb_no FROM bills WHERE id=?", bill.id);
    if (!current || current.updated_at !== bill.updated_at || current.irn !== bill.irn || current.ewb_no !== bill.ewb_no) {
      throw new HttpError(409, "This bill changed. Reload it before generating a document.");
    }
    run("INSERT INTO gst_document_issues(bill_id,document_type,reference,started_at) VALUES(?,?,?,?)",
      bill.id, type, reference, new Date().toISOString());
  });

  let rejected = false;
  try {
    const result = await submit();
    if (!result.ok) {
      const providerMessage = [result.error, JSON.stringify(result.response)].join(" ");
      rejected = !result.uncertain && !/duplicate|already (generated|exists|issued)/i.test(providerMessage);
      throw new HttpError(502, typeof result.error === "string" ? result.error : "GST provider rejected the request");
    }
    return transaction(() => {
      run("DELETE FROM gst_document_issues WHERE bill_id=?", bill.id);
      return save(result);
    });
  } catch (error) {
    if (rejected || gst.mode === "sandbox" || (error instanceof HttpError && error.status < 500)) {
      run("DELETE FROM gst_document_issues WHERE bill_id=?", bill.id);
      throw error;
    }
    // The provider may have issued the document even if we could not save a confirmed result.
    run("UPDATE gst_document_issues SET needs_review=1 WHERE bill_id=?", bill.id);
    throw new HttpError(502, pendingDocumentMessage(bill.id));
  }
}

function releaseUnconfirmedIssue(id, username, reason) {
  if (reason.length < 12 || reason.length > 300) throw new Error("Enter a 12–300 character portal verification reference or reason");
  return transaction(() => {
    const user = get("SELECT username,role FROM users WHERE username=? AND role='l1' AND active=1", username);
    if (!user) throw new Error("The operator must be an active Main records user");
    const attempt = get("SELECT * FROM gst_document_issues WHERE bill_id=?", id);
    if (!attempt) throw new Error("No pending GST document to reconcile for that bill");
    if (!attempt.needs_review && Date.now() - Date.parse(attempt.started_at) < reviewDelay) {
      throw new Error("Document generation is still in progress");
    }
    run("DELETE FROM gst_document_issues WHERE bill_id=?", id);
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(?,?,?,?,?,?)",
      id, user.username, user.role, "GST document retry released after portal verification",
      JSON.stringify({ type: attempt.document_type, reference: attempt.reference, reason }), new Date().toISOString());
  });
}

module.exports = { issueDocument, assertNoDocumentIssue, pendingDocumentMessage, releaseUnconfirmedIssue };
