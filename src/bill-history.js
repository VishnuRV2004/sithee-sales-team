"use strict";
/* Append-only edit snapshots. Undo branches and deleted bills are retained. */
const { all, get, run, transaction } = require("./db");
const { HttpError } = require("./http");
const { isoNow } = require("./util");
const { pendingDocumentMessage } = require("./gst/issue-lock");

const editableFields = `invoice_date fy customer_id customer_name customer_gstin customer_state customer_address customer_pan customer_pin customer_city customer_phone customer_email place_of_supply items discount subtotal taxable cgst sgst igst cess round_off total ship_to dispatch_from payment_terms notes original_file payment_plan ai_revised ai_reason ai_reviewer ai_analysis active_regeneration_id draft_invoice_no`.split(" ");
const bills = () => require("./bills");

function checkpoint(before, after, user, action) {
  run("UPDATE bill_versions SET superseded_at=? WHERE bill_id=? AND session=? AND undone_at IS NOT NULL AND superseded_at IS NULL", isoNow(), before.id, before.edit_session || 0);
  run(`INSERT INTO bill_versions(bill_id,session,action,before_snapshot,after_snapshot,actor,created_at) VALUES(?,?,?,?,?,?,?)`,
    before.id, before.edit_session || 0, action, JSON.stringify(before), JSON.stringify(after), user.username, isoNow());
}

function scope(row, user) {
  bills().assertBillingOwner(row, user);
}

function checkVersion(row, input) {
  if (!input.expectedUpdatedAt || input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "This bill changed. Reload it before continuing");
}

function documentLock(row) {
  const pending = pendingDocumentMessage(row.id);
  if (pending) return pending;
  if (row.irn) return "An issued IRN needs an official correction; this invoice cannot be overwritten";
  if (row.ewb_no && row.ewb_status !== "CNL") return "Cancel the existing e-way bill before editing or deleting this bill";
  if (get("SELECT id FROM credit_notes WHERE bill_id=? LIMIT 1", row.id)) return "This bill has linked credit notes; use the recorded adjustment workflow";
  if (get("SELECT id FROM customer_receipts WHERE bill_id=? LIMIT 1", row.id)) return "This bill has recorded account receipts; use the recorded adjustment workflow";
  if (get(`SELECT p.id FROM account_allocations a JOIN account_payments p ON p.id=a.payment_id
    WHERE a.bill_id=? AND p.party_type='customer' AND p.state IN ('confirmed','pending') LIMIT 1`, row.id)) {
    return "This bill has account payments or pending cheques; reverse them before changing the bill";
  }
  return null;
}

function canRenumber(row) {
  return !!row.invoice_no && !!row.posted_at && row.created_role === "l2" && !row.customer_gstin && !row.deleted_at &&
    row.edit_session > 0 && ["preparing", "awaiting"].includes(row.status);
}

function capabilities(row) {
  const origin = row.created_role || get("SELECT role FROM users WHERE username=?", row.created_by)?.role;
  const eligible = ["l1", "l2"].includes(origin) && !row.deleted_at;
  const lock = documentLock(row);
  return {
    editBlockedReason: lock,
    canReopen: eligible && row.status !== "preparing" && !lock,
    canRenumber: !lock && row.status === "preparing" && canRenumber(row),
    canDelete: eligible && !lock,
    canUndo: eligible && row.status === "preparing" && !!get("SELECT id FROM bill_versions WHERE bill_id=? AND session=? AND undone_at IS NULL AND superseded_at IS NULL LIMIT 1", row.id, row.edit_session || 0),
    canRedo: eligible && row.status === "preparing" && !!get("SELECT id FROM bill_versions WHERE bill_id=? AND session=? AND undone_at IS NOT NULL AND superseded_at IS NULL LIMIT 1", row.id, row.edit_session || 0)
  };
}

function versions(id, user) {
  const row = bills().getBill(id, { includeDeleted: true }); scope(row, user);
  return all("SELECT * FROM bill_versions WHERE bill_id=? ORDER BY id DESC", id).map(v => ({
    id: v.id, session: v.session, action: v.action, actor: v.actor, createdAt: v.created_at,
    undoneAt: v.undone_at, supersededAt: v.superseded_at,
    before: JSON.parse(v.before_snapshot), after: JSON.parse(v.after_snapshot)
  }));
}

function reopen(id, input, user) {
  return transaction(() => {
    const row = bills().getBill(id); scope(row, user); checkVersion(row, input);
    const lock = documentLock(row); if (lock) throw new HttpError(400, lock);
    if (row.status === "preparing") return bills().serialize(row);
    if (row.status === "posted") require("./inventory").reverseSaleMovements(row, user);
    const plan = row.payment_plan ? { ...JSON.parse(row.payment_plan), needsReview: true } : null;
    const postedAt = row.posted_at || (row.status === "posted" ? row.created_at : null);
    run(`UPDATE bills SET status='preparing', approved=0, posted_at=?, reviewed_by=NULL, reviewed_at=NULL,
      approval_note=NULL, edit_session=edit_session+1, payment_plan=?, updated_at=? WHERE id=?`, postedAt, plan ? JSON.stringify(plan) : null, isoNow(), id);
    const after = bills().getBill(id);
    checkpoint(row, after, user, "Reopened for editing");
    bills().appendAudit(id, user.username, user.role, "Bill reopened for editing — previous approved/posted record preserved", JSON.stringify({ before: row, after }));
    return bills().serialize(after);
  });
}

function move(id, direction, input, user) {
  return transaction(() => {
    const row = bills().getBill(id); scope(row, user); checkVersion(row, input);
    if (row.status !== "preparing" || documentLock(row)) throw new HttpError(400, "Reopen the bill for editing before undo or redo");
    const undo = direction === "undo";
    const v = get(`SELECT * FROM bill_versions WHERE bill_id=? AND session=? AND superseded_at IS NULL AND undone_at IS ${undo ? "NULL" : "NOT NULL"} ORDER BY id ${undo ? "DESC" : "ASC"} LIMIT 1`, id, row.edit_session || 0);
    if (!v) throw new HttpError(400, `No saved change to ${direction}`);
    const snapshot = JSON.parse(undo ? v.before_snapshot : v.after_snapshot);
    if (row.posted_at) {
      snapshot.invoice_date = row.invoice_date;
      snapshot.fy = row.fy;
    }
    if (row.invoice_no && !canRenumber(row)) snapshot.draft_invoice_no = null;
    bills().assertInvoiceNumberAvailable(snapshot.draft_invoice_no, id);
    run(`UPDATE bills SET ${editableFields.map(f => `${f}=?`).join(",")}, updated_at=? WHERE id=?`, ...editableFields.map(f => snapshot[f] ?? null), isoNow(), id);
    if (snapshot.active_regeneration_id) run("UPDATE bill_regenerations SET discarded_at=NULL WHERE id=? AND bill_id=?", snapshot.active_regeneration_id, id);
    run("UPDATE bill_versions SET undone_at=? WHERE id=?", undo ? isoNow() : null, v.id);
    bills().appendAudit(id, user.username, user.role, `${undo ? "Undo" : "Redo"}: ${v.action}`, JSON.stringify({ versionId: v.id }));
    return bills().serialize(bills().getBill(id));
  });
}

function remove(id, input, user) {
  return transaction(() => {
    const row = bills().getBill(id); scope(row, user); checkVersion(row, input);
    const lock = documentLock(row); if (lock) throw new HttpError(400, lock);
    const reason = String(input.reason || "").trim();
    if (reason.length < 5 || reason.length > 300) throw new HttpError(400, "Enter a deletion reason of 5–300 characters");
    const stockRef = row.status === "posted" ? require("./inventory").reverseSaleMovements(row, user) : null;
    run("UPDATE bills SET deleted_at=?, deleted_by=?, deletion_reason=?, deleted_stock_ref=?, updated_at=? WHERE id=?", isoNow(), user.username, reason, stockRef, isoNow(), id);
    bills().appendAudit(id, user.username, user.role, "Bill deleted — recoverable record retained", JSON.stringify({ reason, snapshot: row }));
    return bills().serialize(bills().getBill(id, { includeDeleted: true }));
  });
}

function restore(id, input, user) {
  return transaction(() => {
    const row = bills().getBill(id, { includeDeleted: true }); scope(row, user); checkVersion(row, input);
    if (!row.deleted_at) throw new HttpError(400, "This bill is not deleted");
    if (row.status === "posted") require("./inventory").restoreSaleMovements(row, user);
    run("UPDATE bills SET deleted_at=NULL, deleted_by=NULL, deletion_reason=NULL, deleted_stock_ref=NULL, updated_at=? WHERE id=?", isoNow(), id);
    bills().appendAudit(id, user.username, user.role, "Deleted bill restored", JSON.stringify({ deletedAt: row.deleted_at, deletedBy: row.deleted_by, reason: row.deletion_reason }));
    return bills().serialize(bills().getBill(id));
  });
}

module.exports = { checkpoint, capabilities, canRenumber, documentLock, versions, reopen, move, remove, restore };
