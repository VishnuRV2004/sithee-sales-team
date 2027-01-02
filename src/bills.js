"use strict";
/* Bill lifecycle and document services. */

const { get, all, run, nextCounter, transaction, UPLOAD_DIR } = require("./db");
const { HttpError } = require("./http");
const { computeInvoice, assess, ewbValidityDays } = require("./gst/tax");
const { validateGstin, isoDate, ddmmyyyy, fiscalYear, isoNow, round2, pad, displayDateTime } = require("./util");
const { getCompany, getGst, assertProductionCompany } = require("./settings");
const irp = require("./gst/irp");
const ewb = require("./gst/ewb");
const { portalTimestamp } = require("./gst/provider-http");
const { issueDocument, assertNoDocumentIssue } = require("./gst/issue-lock");
const { normalizePaymentPlan, repricePaymentPlan } = require("./payment-plan");

const BILL_FIELDS = `id, invoice_no, draft_invoice_no, invoice_date, customer_id, customer_name, customer_gstin, customer_state,
  customer_address, customer_pan, customer_pin, customer_city, customer_phone, customer_email, place_of_supply,
  items, discount, subtotal, taxable, cgst, sgst, igst, cess, round_off, total, source_value,
  ai_revised, ai_reason, ai_reviewer, ai_analysis, status, approved, approval_note, reviewed_by, reviewed_at,
  return_reason, irn, ack_no, ack_dt, irn_status, signed_invoice, signed_qr, irn_payload, irn_response,
  ewb_no, ewb_dt, ewb_valid_till, ewb_payload, ewb_response, ewb_status, transporter, dispatch_from, ship_to,
  payment_terms, notes, original_file, fy, created_by, created_at, updated_at, posted_at,
  created_role, original_snapshot, active_regeneration_id, payment_plan, edit_session, deleted_at, deleted_by, deletion_reason, deleted_stock_ref, dual_state, preparation_only`;

const REGENERATION_THRESHOLD = 100000;

function regenerationBlock(row, createdRole) {
  if (createdRole !== "l2") return "Regeneration is available only for bills created in Bill preparation";
  if (row.status !== "preparing" || row.deleted_at) return "Only a bill in preparation can be regenerated";
  if (row.invoice_no || row.posted_at || row.irn || row.ewb_no) return "An already numbered or documented invoice cannot be regenerated";
  if (row.active_regeneration_id) return "Discard the current regenerated draft before making another proposal";
  if (!(row.total >= REGENERATION_THRESHOLD)) return "Regeneration requires an invoice total of ₹1,00,000 or more (including GST)";
  return null;
}

const parseJson = (v, fallback = null) => {
  if (v == null) return fallback;
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch (_) { return fallback; }
};

function getBill(id, { includeDeleted = false } = {}) {
  const row = get(`SELECT ${BILL_FIELDS} FROM bills WHERE id = ?`, id);
  if (!row) throw new HttpError(404, `Bill ${id} not found`);
  if (row.deleted_at && !includeDeleted) throw new HttpError(410, "This bill is deleted. Restore it from History → Deleted before making changes");
  return row;
}

function assertLogin2Bill(row) {
  const origin = row.created_role || get("SELECT role FROM users WHERE username=?", row.created_by)?.role;
  if (origin !== "l2") throw new HttpError(403, "Bill preparation can manage only bills created in its workspace");
}

function assertUnregisteredPrepBill(row) {
  assertLogin2Bill(row);
  const customer = get("SELECT gstin, is_registered FROM customers WHERE id=?", row.customer_id);
  if (row.customer_gstin || customer?.gstin || customer?.is_registered) {
    throw new HttpError(403, "This action is available only for unregistered-customer bills");
  }
}

function assertBillingOwner(row, user) {
  const origin = row.created_role || get("SELECT role FROM users WHERE username=?", row.created_by)?.role;
  if (!["l1", "l2"].includes(user.role) || origin !== user.role) throw new HttpError(403, "Open this bill in the workspace that created it to make billing changes");
  if (user.role === "l2") assertLogin2Bill(row);
}

function requireReviewedPayment(row) {
  const plan = parseJson(row.payment_plan);
  if (!plan || plan.needsReview) throw new HttpError(400, "Confirm the current payment allocation before approval or posting");
  normalizePaymentPlan(plan, row.total, row.customer_id);
}

function listBills({ status, q, role, deleted } = {}) {
  let sql = `SELECT ${BILL_FIELDS} FROM bills`;
  const where = [], params = [];
  where.push(deleted === "1" ? "deleted_at IS NOT NULL" : deleted === "all" ? "1=1" : "deleted_at IS NULL");
  if (role === "l2") where.push("COALESCE(created_role,(SELECT role FROM users WHERE username=bills.created_by))='l2'");
  else if (role) where.push("preparation_only = 0");
  if (status === "pending") where.push("status IN ('preparing','awaiting','approved')");
  else if (status) where.push("status = ?", params.push(status));
  if (q) {
    where.push("(id LIKE ? OR customer_name LIKE ? OR invoice_no LIKE ? OR draft_invoice_no LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY COALESCE(posted_at, created_at) DESC, invoice_date DESC, id DESC";
  return all(sql, ...params);
}

function assertBillVisible(id, user) {
  if (user && user.role !== "l2" && get("SELECT id FROM bills WHERE id=? AND preparation_only=1", id)) {
    throw new HttpError(404, "Bill not found");
  }
}

function requireSharedBill(row) {
  if (row.preparation_only) throw new HttpError(400, "Share this draft with Main records before issuing or posting it");
}

function setPreparationDestination(id, input, user) {
  if (user.role !== "l2") throw new HttpError(403, "Only Bill preparation can change this draft's destination");
  if (!["prep", "main"].includes(input.destination)) throw new HttpError(400, "Choose where to save the revised draft");
  return transaction(() => {
    const row = getBill(id);
    assertLogin2Bill(row);
    if (row.status !== "preparing" || row.invoice_no || row.posted_at || row.irn || row.ewb_no ||
      (!row.active_regeneration_id && !row.preparation_only)) {
      throw new HttpError(400, "Change the destination on an unissued revised draft");
    }
    const preparationOnly = Number(input.destination === "prep");
    if (row.preparation_only === preparationOnly) return serialize(row);
    if (input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "This draft changed. Reload it before changing the destination");
    run("UPDATE bills SET preparation_only=?, updated_at=? WHERE id=?", preparationOnly, isoNow(), id);
    appendAudit(id, user.username, user.role, preparationOnly ? "Revised draft kept in Bill Preparation" : "Preparation draft shared with Main records", null);
    return serialize(getBill(id));
  });
}

function appendAudit(billId, actor, role, action, detail) {
  run(`INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(?,?,?,?,?,?)`,
    billId, actor, role, action, detail || null, isoNow());
}

function invoiceNumberInUse(number, billId = "") {
  return !!get(`SELECT id FROM bills WHERE id <> ? AND
    (invoice_no = ? COLLATE NOCASE OR draft_invoice_no = ? COLLATE NOCASE)
    UNION ALL SELECT bill_id FROM bill_versions WHERE action='Bill number corrected'
      AND json_extract(before_snapshot, '$.invoice_no') = ? COLLATE NOCASE LIMIT 1`, billId, number, number, number);
}

function assertInvoiceNumberAvailable(number, billId) {
  if (number && invoiceNumberInUse(number, billId)) throw new HttpError(409, "This bill number is already in use. Enter a different number.");
}

function normalizeDraftInvoiceNumber(value) {
  const number = String(value ?? "").trim();
  if (number && !/^[A-Za-z0-9/-]{1,16}$/.test(number)) {
    throw new HttpError(400, "Bill number must be up to 16 characters using letters, numbers, hyphens or slashes.");
  }
  return number || null;
}

function nextInvoiceNo(prefix, fy) {
  let number;
  do {
    const n = nextCounter(`invoice:${fy}`);
    number = `${prefix}${fy.replace("-", "")}-${pad(n, 4)}`;
  } while (invoiceNumberInUse(number));
  return number;
}

function nextCnNo(fy) {
  const n = nextCounter(`cn:${fy}`);
  return `CN${fy.replace("-", "")}-${pad(n, 4)}`;
}

function creditNotes(billId) {
  return all(`SELECT * FROM credit_notes WHERE bill_id = ? ORDER BY created_at`, billId);
}

function history(billId) {
  return all(`SELECT actor, role, action, detail, created_at FROM audit WHERE bill_id = ? ORDER BY created_at, id`, billId)
    .map(h => ({ ...h, detail: parseJson(h.detail, h.detail) }));
}

function serialize(row, ctx = {}) {
  const company = ctx.company || getCompany();
  const gst = ctx.gst || getGst();
  const items = parseJson(row.items, []);
  const transporter = parseJson(row.transporter, null);
  const cns = creditNotes(row.id);
  const cnTotal = cns.reduce((a, c) => a + Number(c.amount), 0);
  const assessment = assess(row, company, gst);
  const irnResponse = parseJson(row.irn_response);
  const ewbResponse = parseJson(row.ewb_response);
  const now = Date.now();
  const ewbExpired = row.ewb_no && !(Date.parse(row.ewb_valid_till) > now);
  const irnActive = row.irn && row.irn_status === "ACT";
  const ewbActive = row.ewb_no && row.ewb_status === "ACT" && !ewbExpired;
  const createdRole = row.created_role || get("SELECT role FROM users WHERE username = ?", row.created_by)?.role;
  const regenerations = all("SELECT id, target_total, reason, reviewer, before_snapshot, after_snapshot, created_by, created_at, discarded_at FROM bill_regenerations WHERE bill_id = ? ORDER BY id", row.id)
    .map(r => ({ ...r, before: parseJson(r.before_snapshot), after: parseJson(r.after_snapshot), before_snapshot: undefined, after_snapshot: undefined }));

  return {
    id: row.id,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
    deletionReason: row.deletion_reason,
    ...require("./bill-history").capabilities(row),
    preparationOnly: Boolean(row.preparation_only),
    invoiceNo: row.invoice_no,
    draftInvoiceNo: row.draft_invoice_no ?? null,
    invoiceDate: row.invoice_date,
    fiscalYear: row.fy,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerGstin: row.customer_gstin,
    customerState: row.customer_state,
    customerAddress: row.customer_address,
    customerPan: row.customer_pan,
    customerPin: row.customer_pin,
    customerCity: row.customer_city,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    placeOfSupply: row.place_of_supply,
    registered: !!row.customer_gstin,
    items,
    discount: row.discount,
    subtotal: row.subtotal,
    taxable: row.taxable,
    cgst: row.cgst,
    sgst: row.sgst,
    igst: row.igst,
    cess: row.cess,
    taxTotal: round2(row.cgst + row.sgst + row.igst + row.cess),
    roundOff: row.round_off,
    total: row.total,
    sourceValue: row.source_value,
    originalBill: parseJson(row.original_snapshot),
    createdRole,
    activeRegenerationId: row.active_regeneration_id,
    regenerations,
    regenerationThreshold: REGENERATION_THRESHOLD,
    canRegenerate: !regenerationBlock(row, createdRole),
    dual: require("./dual-value").summary(row),
        dualState: row.dual_state || null,
    canSplitValue: createdRole === "l2" && !row.customer_gstin && ["preparing", "posted"].includes(row.status) &&
      !row.irn && !(row.ewb_no && row.ewb_status !== "CNL") && !row.deleted_at &&
      !get("SELECT id FROM credit_notes WHERE bill_id=? LIMIT 1", row.id),
    aiRevised: !!row.ai_revised,
    aiReason: row.ai_reason,
    aiReviewer: row.ai_reviewer,
    aiAnalysis: parseJson(row.ai_analysis, null),
    status: row.status,
    approved: !!row.approved,
    approvalNote: row.approval_note,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    returnReason: row.return_reason,
    irn: row.irn,
    ackNo: row.ack_no,
    ackDt: row.ack_dt,
    irnStatus: row.irn_status,
    irnActive,
    signedQr: row.signed_qr,
    irnSimulated: irnResponse?.simulated === true,
    irnPayload: parseJson(row.irn_payload, null),
    ewbNo: row.ewb_no,
    ewbDt: row.ewb_dt,
    ewbValidTill: row.ewb_valid_till,
    ewbStatus: row.ewb_status,
    ewbPayload: parseJson(row.ewb_payload, null),
    ewbSimulated: ewbResponse?.simulated === true || ewbResponse?.alert === "Generated via sandbox simulator",
    ewbManagedInClearTax: Boolean(ewbResponse?.clearTaxEnvironment),
    ewbActive,
    ewbExpired: !!ewbExpired,
    transporter,
    dispatchFrom: row.dispatch_from,
    shipTo: row.ship_to,
    paymentTerms: row.payment_terms,
    paymentPlan: parseJson(row.payment_plan),
    notes: row.notes,
    originalFile: row.original_file,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    postedAt: row.posted_at,
    creditNotes: cns,
    creditNoteTotal: round2(cnTotal),
    netTotal: round2(row.total - cnTotal),
    assessment,
    canPost: row.status === "approved" && !!row.approved &&
      (!assessment.einvRequired || irnActive) &&
      (!assessment.ewbRequired || ewbActive),
    canGenerateIrn: row.approved && assessment.einvRequired && !irnActive && row.status !== "posted",
    canGenerateEwb: row.approved && !ewbActive && row.status !== "posted" &&
      (gst.mode !== "cleartax" || !assessment.einvRequired || irnActive),
    ewbValidityDays: transporter ? ewbValidityDays(transporter.distance) : null
  };
}

function serializeList(rows, ctx) {
  return rows.map(r => {
    const s = serialize(r, ctx);
    return {
      id: s.id, invoiceNo: s.invoiceNo, draftInvoiceNo: s.draftInvoiceNo, invoiceDate: s.invoiceDate, customerName: s.customerName,
      customerId: s.customerId, customerState: s.customerState, customerPhone: s.customerPhone, customerCity: s.customerCity,
      createdAt: s.createdAt, createdBy: s.createdBy, paymentPlan: s.paymentPlan,
      deletedAt: s.deletedAt, deletedBy: s.deletedBy, deletionReason: s.deletionReason,
      canReopen: s.canReopen, canDelete: s.canDelete, editBlockedReason: s.editBlockedReason,
      customerGstin: s.customerGstin, registered: s.registered, placeOfSupply: s.placeOfSupply,
      items: s.items, discount: s.discount, taxable: s.taxable, cgst: s.cgst, sgst: s.sgst, igst: s.igst,
      taxTotal: s.taxTotal, roundOff: s.roundOff, total: s.total, sourceValue: s.sourceValue,
      sourceTotal: s.originalBill?.total ?? s.total, createdRole: s.createdRole,
      canRegenerate: s.canRegenerate, activeRegenerationId: s.activeRegenerationId, preparationOnly: s.preparationOnly,
      aiRevised: s.aiRevised,
      dualState: s.dual?.state || null, pushedAt: s.dual?.pushedAt || null,
      status: s.status, approved: s.approved, returnReason: s.returnReason,
      irn: s.irn, irnStatus: s.irnStatus, hasSignedQr: Boolean(s.signedQr), ewbNo: s.ewbNo, ewbStatus: s.ewbStatus, ewbValidTill: s.ewbValidTill, ewbExpired: s.ewbExpired,
      creditNoteTotal: s.creditNoteTotal, netTotal: s.netTotal, assessment: s.assessment,
      canPost: s.canPost, canGenerateIrn: s.canGenerateIrn, canGenerateEwb: s.canGenerateEwb,
      updatedAt: s.updatedAt, postedAt: s.postedAt, paymentTerms: s.paymentTerms
    };
  });
}

function assertDraftEditable(row, role) {
  if (!["l1", "l2"].includes(role)) throw new HttpError(403, "Only main records or bill preparation can edit a draft");
  if (row.status !== "preparing") throw new HttpError(400, "Only a bill in preparation can be edited");
  const lock = require("./bill-history").documentLock(row);
  if (lock) throw new HttpError(400, lock);
}

function validateItems(inputItems) {
  if (!Array.isArray(inputItems) || !inputItems.length) throw new HttpError(400, "At least one item is required");
  if (inputItems.length > 50) throw new HttpError(400, "An invoice cannot have more than 50 lines");
  const allowedGst = [0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28];
  const seen = new Set();
  return inputItems.map((it, i) => {
    const description = String(it.description || "").trim();
    if (description.length < 3) throw new HttpError(400, `Item ${i + 1}: description must be at least 3 characters`);
    if (description.length > 100) throw new HttpError(400, `Item ${i + 1}: description is too long`);
    const hsn = String(it.hsn || "").replace(/\D/g, "");
    if (!/^\d{4,8}$/.test(hsn)) throw new HttpError(400, `Item ${i + 1}: HSN code must be 4-8 digits`);
    const qty = Number(it.qty);
    const gstRate = Number(it.gstRate);
    const inclusiveRate = it.inclusiveRate == null ? null : Number(it.inclusiveRate);
    const rate = inclusiveRate === null ? Number(it.rate) : inclusiveRate / (1 + gstRate / 100);
    if (!(qty > 0) || qty > 1000000) throw new HttpError(400, `Item ${i + 1}: quantity must be between 0 and 10,00,000`);
    if (!(rate >= 0) || rate > 10000000) throw new HttpError(400, `Item ${i + 1}: rate is invalid`);
    if (!allowedGst.includes(gstRate)) throw new HttpError(400, `Item ${i + 1}: GST rate must be one of ${allowedGst.join(", ")}%`);
    if (inclusiveRate !== null && (it.inclusiveRate === "" || !(inclusiveRate >= 0) || inclusiveRate > 10000000 || round2(inclusiveRate) !== inclusiveRate)) {
      throw new HttpError(400, `Item ${i + 1}: GST-inclusive unit price is invalid`);
    }
    if (seen.has(description)) throw new HttpError(400, `Item ${i + 1}: duplicate description`);
    seen.add(description);
    const unit = String(it.unit || "PCS").toUpperCase().slice(0, 5);
    const product = it.productId ? get('SELECT * FROM products WHERE id=? AND active=1', Number(it.productId))
      : get('SELECT * FROM products WHERE name=? COLLATE NOCASE AND unit=? AND active=1', description, unit);
    if (it.productId && !product) throw new HttpError(400, `Item ${i + 1}: product not found`);
    if (product && product.unit !== unit) throw new HttpError(400, `Item ${i + 1}: unit must match the product stock unit`);
    return { ...(product ? { productId: product.id } : {}), description, hsn, unit, qty, rate, gstRate,
      ...(inclusiveRate === null ? {} : { inclusiveRate }) };
  });
}

function validateCustomerSnapshot(c) {
  const gstin = (c.customer_gstin || c.gstin || "").trim().toUpperCase();
  if (gstin) {
    const v = validateGstin(gstin);
    if (!v.ok) throw new HttpError(400, "Customer GSTIN: " + v.error);
    return { gstin: v.gstin, stateCode: v.stateCode, pan: v.pan };
  }
  return { gstin: "", stateCode: c.customer_state || c.state_code || "33", pan: c.customer_pan || "" };
}

function customerFromId(id) {
  const c = get("SELECT * FROM customers WHERE id = ?", id);
  if (!c) throw new HttpError(400, "Unknown customer");
  return c;
}

function resolveCustomer(input) {
  let c;
  if (input.customerId) c = customerFromId(input.customerId);
  else {
    const name = String(input.customerName || "").trim();
    if (!name) throw new HttpError(400, "Customer name is required");
    c = {
      id: null, name, legal_name: name, gstin: input.customerGstin || "",
      pan: input.customerPan || "", billing_address: input.customerAddress || "",
      shipping_address: input.shipTo || input.customerAddress || "",
      state_code: input.customerState || "33", pin: input.customerPin || null,
      phone: input.customerPhone || "", email: input.customerEmail || "",
      city: input.customerCity || ""
    };
  }
  const v = validateCustomerSnapshot({
    customer_gstin: c.gstin, customer_state: c.state_code, customer_pan: c.pan
  });
  return {
    id: c.id, name: c.name, gstin: v.gstin, stateCode: v.stateCode, pan: v.pan || c.pan || null,
    address: c.billing_address || c.shipping_address || "", pin: c.pin, phone: c.phone, email: c.email,
    city: c.city || "", shipping: c.shipping_address || c.billing_address || ""
  };
}

function createBill(input, user) {
  if (!["l1", "l2"].includes(user.role)) throw new HttpError(403, "Only main records or bill preparation can create a bill");
  const company = getCompany();
  const gst = getGst();
  const customer = resolveCustomer(input);
  if (user.role === "l2" && customer.gstin && !customer.id) throw new HttpError(400, "Select a saved GST-registered customer");
  const items = validateItems(input.items);
  const invoiceDate = input.invoiceDate ? isoDate(input.invoiceDate) : isoDate();
  const today = isoDate();
  if (invoiceDate > today) throw new HttpError(400, "Invoice date cannot be in the future");
  const fy = fiscalYear(new Date(invoiceDate + "T00:00:00+05:30"));
  const discount = Math.max(0, Number(input.discount) || 0);
  const computed = computeInvoice(items, {
    discount, supplierStateCode: company.stateCode, placeOfSupply: customer.stateCode
  });
  if (discount >= computed.subtotal) throw new HttpError(400, "Discount cannot equal or exceed the bill value");
  const paymentPlan = normalizePaymentPlan(input.paymentPlan, computed.total, customer.id);
  const draftInvoiceNo = normalizeDraftInvoiceNumber(input.draftInvoiceNo);
  return transaction(() => {
    assertInvoiceNumberAvailable(draftInvoiceNo);
    const id = "TXN-" + nextCounter("txn");
    const now = isoNow();
    const originalFile = saveUpload(input.originalFile, id);
    const row = {
      id, invoice_no: null, draft_invoice_no: draftInvoiceNo, invoice_date: invoiceDate, customer_id: customer.id,
      customer_name: customer.name, customer_gstin: customer.gstin, customer_state: customer.stateCode,
      customer_address: customer.address, customer_pan: customer.pan, customer_pin: customer.pin,
      customer_city: customer.city, customer_phone: customer.phone, customer_email: customer.email,
      place_of_supply: customer.stateCode, items: JSON.stringify(computed.items), discount: computed.discount,
      subtotal: computed.subtotal, taxable: computed.taxable, cgst: computed.cgst, sgst: computed.sgst,
      igst: computed.igst, cess: computed.cess, round_off: computed.roundOff, total: computed.total,
      source_value: computed.taxable, ai_revised: 0, ai_reason: null, ai_reviewer: null, ai_analysis: null,
      status: "preparing", approved: 0, approval_note: null, reviewed_by: null, reviewed_at: null,
      return_reason: null, irn: null, ack_no: null, ack_dt: null, irn_status: null,
      signed_invoice: null, signed_qr: null, irn_payload: null, irn_response: null,
      ewb_no: null, ewb_dt: null, ewb_valid_till: null, ewb_payload: null, ewb_response: null, ewb_status: null,
      transporter: null, dispatch_from: company.address1, ship_to: customer.shipping,
      payment_terms: String(input.paymentTerms || "30 days").slice(0, 60),
      notes: String(input.notes || "").slice(0, 300), original_file: originalFile,
      fy, created_by: user.username, created_role: user.role, created_at: now, updated_at: now, posted_at: null,
      payment_plan: paymentPlan ? JSON.stringify(paymentPlan) : null
    };
    row.original_snapshot = JSON.stringify(row);
    const keys = Object.keys(row);
    const sql = `INSERT INTO bills(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`;
    run(sql, ...keys.map(k => row[k]));
    appendAudit(id, user.username, user.role, `Original bill uploaded (₹${Math.round(computed.taxable).toLocaleString("en-IN")})`, null);
    if (row.payment_plan) appendAudit(id, user.username, user.role, "Payment allocation saved", row.payment_plan);
    return serialize(getBill(id), { company, gst });
  });
}

function updateBill(id, input, user) {
  return transaction(() => {
    const row = getBill(id);
    if (input.expectedUpdatedAt && input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "This bill changed. Reload it before saving");
    if (user.role === "l2") assertLogin2Bill(row);
    assertDraftEditable(row, user.role);
    const number = Object.hasOwn(input, "draftInvoiceNo") ? String(input.draftInvoiceNo ?? "").trim() : null;
    const draftInvoiceNo = number === null ? row.draft_invoice_no
      : number.toLowerCase() === row.invoice_no?.toLowerCase() ? null : normalizeDraftInvoiceNumber(number);
    if (draftInvoiceNo !== row.draft_invoice_no) {
      assertBillingOwner(row, user);
      if (row.invoice_no && (user.role !== "l2" || !require("./bill-history").canRenumber(row))) {
        throw new HttpError(400, "The bill number is already assigned and cannot be changed.");
      }
    }
    const company = getCompany();
    const gst = getGst();
    const customer = input.customerId || input.customerName ? resolveCustomer(input) : {
      id: row.customer_id, name: row.customer_name, gstin: row.customer_gstin,
      stateCode: row.place_of_supply, pan: row.customer_pan, address: row.customer_address,
      pin: row.customer_pin, phone: row.customer_phone, email: row.customer_email,
      city: row.customer_city, shipping: row.ship_to
    };
    if (user.role === "l2" && customer.gstin && !customer.id) throw new HttpError(400, "Select a saved GST-registered customer");
    if (customer.gstin && !row.customer_gstin && (row.ai_revised || row.active_regeneration_id || row.dual_state || row.preparation_only)) {
      throw new HttpError(400, "Undo the bill revision and share the draft before selecting a GST-registered customer");
    }
    const items = validateItems(input.items || parseJson(row.items));
    const discount = input.discount !== undefined ? Math.max(0, Number(input.discount) || 0) : row.discount;
    const computed = computeInvoice(items, {
      discount, supplierStateCode: company.stateCode, placeOfSupply: customer.stateCode
    });
    if (discount >= computed.subtotal) throw new HttpError(400, "Discount cannot equal or exceed the bill value");
    const invoiceDate = input.invoiceDate ? isoDate(input.invoiceDate) : row.invoice_date;
    if (row.posted_at && invoiceDate !== row.invoice_date) throw new HttpError(400, "A posted bill keeps its original invoice date.");
    if (invoiceDate > isoDate()) throw new HttpError(400, "Invoice date cannot be in the future");
    const fy = fiscalYear(new Date(invoiceDate + "T00:00:00+05:30"));
    const paymentPlan = input.paymentPlan ? normalizePaymentPlan(input.paymentPlan, computed.total, customer.id) : repricePaymentPlan(row.payment_plan, computed.total, customer.id);
    if (paymentPlan && !input.paymentPlan && customer.id !== row.customer_id) paymentPlan.needsReview = true;
    const storedPayment = paymentPlan ? JSON.stringify(paymentPlan) : null;
    assertInvoiceNumberAvailable(draftInvoiceNo, id);
    const newFile = input.originalFile ? saveUpload(input.originalFile, id) : row.original_file;
    run(`UPDATE bills SET invoice_date=?, fy=?, customer_id=?, customer_name=?, customer_gstin=?, customer_state=?,
      customer_address=?, customer_pan=?, customer_pin=?, customer_city=?, customer_phone=?, customer_email=?,
      place_of_supply=?, items=?, discount=?, subtotal=?, taxable=?, cgst=?, sgst=?, igst=?, cess=?,
      round_off=?, total=?, ship_to=?, payment_terms=?, notes=?, original_file=?, draft_invoice_no=?,
      ai_revised=0, ai_reason=NULL, ai_reviewer=NULL, ai_analysis=NULL, active_regeneration_id=NULL, payment_plan=?, updated_at=? WHERE id=?`,
      invoiceDate, fy, customer.id, customer.name, customer.gstin, customer.stateCode,
      customer.address, customer.pan, customer.pin, customer.city, customer.phone, customer.email,
      customer.stateCode, JSON.stringify(computed.items), computed.discount, computed.subtotal,
      computed.taxable, computed.cgst, computed.sgst, computed.igst, computed.cess, computed.roundOff,
      computed.total, customer.shipping, String(input.paymentTerms || row.payment_terms).slice(0, 60),
      String(input.notes || row.notes || "").slice(0, 300), newFile, draftInvoiceNo, storedPayment, isoNow(), id);
    appendAudit(id, user.username, user.role, "Draft updated (items and GST recomputed)", null);
    if (input.paymentPlan && storedPayment !== row.payment_plan) appendAudit(id, user.username, user.role, "Payment allocation saved", storedPayment);
    require("./bill-history").checkpoint(row, getBill(id), user, "Bill details saved");
    return serialize(getBill(id), { company, gst });
  });
}

function saveUpload(dataUrl, billId) {
  if (!dataUrl) return null;
  const match = /^data:(image\/(?:png|jpeg|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!match) throw new HttpError(400, "Original bill must be a PDF, PNG, JPG or WebP file");
  const buf = Buffer.from(match[2], "base64");
  if (buf.length > 4 * 1024 * 1024) throw new HttpError(400, "Original bill file must be under 4 MB");
  const ext = match[1] === "application/pdf" ? "pdf" : match[1] === "image/png" ? "png" : match[1] === "image/webp" ? "webp" : "jpg";
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = UPLOAD_DIR;
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const name = `${billId}-${require("node:crypto").randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(dir, name), buf, { mode: 0o640 });
  return name;
}

function submitBill(id, user) {
  const row = getBill(id);
  requireSharedBill(row);
  if (user.role === "l2") throw new HttpError(400, "Approve this bill in Bill preparation; submission to Main records is not required");
  if (!["l1", "l2"].includes(user.role)) throw new HttpError(403, "Only main records or bill preparation can submit a draft");
  if (row.status !== "preparing") throw new HttpError(400, "Only a bill in preparation can be submitted");
  if (row.customer_gstin) {
    const v = validateGstin(row.customer_gstin);
    if (!v.ok) throw new HttpError(400, "Customer GSTIN: " + v.error);
  }
  run("UPDATE bills SET status='awaiting', updated_at=? WHERE id=?", isoNow(), id);
  appendAudit(id, user.username, user.role, "Draft submitted for review", null);
  return serialize(getBill(id));
}

function approveBill(id, note, user, expectedUpdatedAt) {
  return transaction(() => {
    const row = getBill(id);
    requireSharedBill(row);
    if (expectedUpdatedAt && expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "This bill changed. Reload it before continuing");
    if (user.role === "l2") {
      assertLogin2Bill(row);
      requireReviewedPayment(row);
      if (!["preparing", "awaiting"].includes(row.status)) throw new HttpError(400, "Only a draft or awaiting bill can be approved");
    } else {
      if (user.role !== "l1") throw new HttpError(403, "Your role cannot approve this bill");
      if (row.status === "preparing") { assertBillingOwner(row, user); requireReviewedPayment(row); }
      else if (row.status !== "awaiting") throw new HttpError(400, "Only a draft or a bill awaiting review can be approved");
    }
    if (row.customer_gstin) {
      const v = validateGstin(row.customer_gstin);
      if (!v.ok) throw new HttpError(400, "Customer GSTIN: " + v.error);
    }
    const company = getCompany();
    const gst = getGst();
    const items = parseJson(row.items, []);
    const recomputed = computeInvoice(items, {
      discount: row.discount, supplierStateCode: company.stateCode, placeOfSupply: row.place_of_supply
    });
    if (Math.abs(recomputed.total - row.total) > 0.05) {
      throw new HttpError(400, "Bill totals do not reconcile; the draft must be corrected before approval");
    }
    const history = require("./bill-history");
    const renumbering = Boolean(row.invoice_no && row.draft_invoice_no);
    if (renumbering) {
      const lock = history.documentLock(row);
      if (lock) throw new HttpError(400, lock);
      if (!history.canRenumber(row)) throw new HttpError(400, "The bill number is already assigned and cannot be changed.");
    }
    assertInvoiceNumberAvailable(row.draft_invoice_no, id);
    const invoiceNo = row.draft_invoice_no || row.invoice_no || nextInvoiceNo(company.invoicePrefix || "SN", row.fy);
    run(`UPDATE bills SET status='approved', approved=1, approval_note=?, reviewed_by=?, reviewed_at=?,
         invoice_no=?, draft_invoice_no=NULL, updated_at=? WHERE id=?`,
      String(note || "Approved").slice(0, 200), user.username, isoNow(), invoiceNo, isoNow(), id);
    appendAudit(id, user.username, user.role, `Draft approved — invoice number ${invoiceNo} reserved`, null);
    if (renumbering) {
      run("UPDATE bill_dual_values SET main_invoice_no=? WHERE bill_id=? AND state='pushed'", invoiceNo, id);
      history.checkpoint(row, getBill(id), user, "Bill number corrected");
      appendAudit(id, user.username, user.role, `Bill number corrected from ${row.invoice_no} to ${invoiceNo}`, null);
    }
    return serialize(getBill(id), { company, gst });
  });
}

function returnBill(id, reason, user) {
  return transaction(() => {
    const row = getBill(id);
    if (user.role !== "l1") throw new HttpError(403, "Only main records can return a bill");
    if (!["awaiting", "approved"].includes(row.status)) throw new HttpError(400, "Only a bill in review can be returned");
    assertNoDocumentIssue(id);
    const lock = require("./bill-history").documentLock(row);
    if (lock) throw new HttpError(400, lock);
    if (!String(reason || "").trim() || String(reason).trim().length < 5) {
      throw new HttpError(400, "A return reason of at least 5 characters is required");
    }
    run("UPDATE bills SET status='preparing', approved=0, return_reason=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?",
      String(reason).slice(0, 300), user.username, isoNow(), isoNow(), id);
    appendAudit(id, user.username, user.role, "Returned to bill preparation — " + String(reason).slice(0, 120), null);
    return serialize(getBill(id));
  });
}

function validatedIrn(result) {
  const ackDt = portalTimestamp(result.ackDt);
  if (!/^[0-9a-f]{64}$/i.test(result.irn) || !/^\d{12,}$/.test(result.ackNo) || !ackDt ||
      typeof result.signedQr !== "string" || !result.signedQr.trim() || result.status === "CNL") {
    throw new HttpError(502, "The GST provider returned an incomplete e-invoice");
  }
  return ackDt;
}

async function generateIrnFor(id, user) {
  const row = getBill(id);
  requireSharedBill(row);
  if (user.role === "l2") assertLogin2Bill(row);
  else if (user.role !== "l1") throw new HttpError(403, "You cannot generate documents for this bill");
  if (!row.approved) throw new HttpError(400, "Approve the draft before generating an e-invoice");
  if (user.role === "l2" && row.status !== "approved") throw new HttpError(400, "Bill preparation can generate documents only for an approved, unposted bill");
  if (row.irn && row.irn_status === "ACT") throw new HttpError(400, "An active IRN already exists for this invoice");
  const company = getCompany();
  const gst = getGst();
  const a = assess(row, company, gst);
  if (!a.einvRequired) throw new HttpError(400, a.einvReason);
  return issueDocument({ bill: row, type: "e-invoice", gst,
    submit: () => irp.generateIrn({ bill: row, company, gst }),
    save: result => {
      const ackDt = validatedIrn(result);
      run(`UPDATE bills SET irn=?, ack_no=?, ack_dt=?, irn_status='ACT', signed_invoice=?, signed_qr=?,
           irn_payload=?, irn_response=?, updated_at=? WHERE id=?`,
        result.irn, String(result.ackNo), ackDt, result.signedInvoice || "", result.signedQr,
        JSON.stringify(result.payload), JSON.stringify(result.simulated ? { ...result.response, simulated: true } : result.response), isoNow(), id);
      appendAudit(id, user.username, user.role, `E-invoice generated — IRN ${result.irn.slice(0, 16)}…, Ack ${result.ackNo}`, null);
      return serialize(getBill(id), { company, gst });
    }
  });
}

async function generateEwbFor(id, input, user) {
  const row = getBill(id);
  requireSharedBill(row);
  if (user.role === "l2") assertLogin2Bill(row);
  else if (user.role !== "l1") throw new HttpError(403, "You cannot generate documents for this bill");
  if (!row.approved) throw new HttpError(400, "Approve the draft before generating an e-way bill");
  if (user.role === "l2" && row.status !== "approved") throw new HttpError(400, "Bill preparation can generate documents only for an approved, unposted bill");
  if (row.ewb_no && row.ewb_status === "ACT" && new Date(row.ewb_valid_till) > new Date()) {
    throw new HttpError(400, "An active e-way bill already exists for this invoice");
  }
  const transporter = validateTransporter(input || {});
  const company = getCompany();
  const gst = getGst();
  const assessment = assess(row, company, gst);
  if (user.role === "l2" && !assessment.ewbRequired) throw new HttpError(400, "An e-way bill is not required for this consignment value");
  if (gst.mode === "cleartax" || gst.mode === "nic") {
    const provider = gst.mode === "nic" ? "NIC" : "ClearTax";
    if (assessment.einvRequired && !(row.irn && row.irn_status === "ACT")) {
      throw new HttpError(400, "Generate the e-invoice before generating the " + provider + " e-way bill");
    }
    if (row.irn && row.irn_status === "ACT") {
      const document = parseJson(row.irn_response);
      assertGstDocumentEnvironment(document, gst);
      if (document?.simulated && !document.clearTaxEnvironment && !document.nicEnvironment) {
        throw new HttpError(400, "This IRN was created by the built-in simulator. Use a new draft for " + provider + " testing.");
      }
    }
  }
  return issueDocument({ bill: row, type: "e-way bill", gst,
    submit: () => ewb.generateEwb({ bill: row, company, gst, transporter }),
    save: result => {
      const issuedAt = portalTimestamp(result.ewbDt);
      const validTill = portalTimestamp(result.validTill);
      if (!/^\d{12}$/.test(result.ewbNo) || !issuedAt || !validTill || validTill <= issuedAt) {
        throw new HttpError(502, "The GST provider returned an incomplete e-way bill");
      }
      run(`UPDATE bills SET ewb_no=?, ewb_dt=?, ewb_valid_till=?, ewb_payload=?, ewb_response=?,
           ewb_status='ACT', transporter=?, updated_at=? WHERE id=?`,
        String(result.ewbNo), issuedAt, validTill, JSON.stringify(result.payload),
        JSON.stringify(result.response), JSON.stringify(transporter), isoNow(), id);
      appendAudit(id, user.username, user.role, `E-way bill generated — ${result.ewbNo}, valid till ${displayDateTime(validTill)}`, null);
      return serialize(getBill(id), { company, gst });
    }
  });
}

function validateTransporter(input) {
  const name = String(input.name || "").trim();
  const vehicle = String(input.vehicle || "").trim().toUpperCase().replace(/\s+/g, "");
  const distance = Math.round(Number(input.distance) || 0);
  if (name.length < 3) throw new HttpError(400, "Transporter name is required");
  if (!vehicle || vehicle.length < 5) throw new HttpError(400, "Vehicle number is required");
  if (distance < 1 || distance > 5000) throw new HttpError(400, "Distance must be between 1 and 5,000 km");
  let gstin = String(input.gstin || "").trim().toUpperCase();
  if (gstin) {
    const v = validateGstin(gstin);
    if (!v.ok) throw new HttpError(400, "Transporter GSTIN: " + v.error);
    gstin = v.gstin;
  }
  const mode = ["1", "2", "3", "4"].includes(String(input.mode)) ? String(input.mode) : "1";
  return {
    name: name.slice(0, 60), gstin, mode, vehicle: vehicle.slice(0, 15),
    distance, docNo: String(input.docNo || "").slice(0, 20),
    docDate: input.docDate ? isoDate(input.docDate) : "",
    docType: input.docType || ""
  };
}

function assertGstDocumentEnvironment(document, gst) {
  if (document?.clearTaxEnvironment && (gst.mode !== "cleartax" || document.clearTaxEnvironment !== gst.clearTaxEnvironment)) {
    throw new HttpError(409, "Use the ClearTax environment that issued this document");
  }
  if (document?.nicEnvironment && (gst.mode !== "nic" || document.nicEnvironment !== gst.nicEnvironment)) {
    throw new HttpError(409, "Use the NIC environment that issued this document");
  }
}

async function cancelIrnFor(id, reason, user) {
  const row = getBill(id);
  assertNoDocumentIssue(id);
  if (user.role !== "l1") throw new HttpError(403, "Only main records can cancel an IRN");
  if (!row.irn || row.irn_status !== "ACT") throw new HttpError(400, "No active IRN to cancel");
  const gst = getGst();
  const company = getCompany();
  assertGstDocumentEnvironment(parseJson(row.irn_response), gst);
  if ((gst.mode === "cleartax" || gst.mode === "nic") && row.ewb_no && row.ewb_status === "ACT") {
    throw new HttpError(400, "Cancel the linked e-way bill before cancelling the IRN");
  }
  const ackTime = new Date(row.ack_dt || row.updated_at).getTime();
  const hours = Number(gst.irnCancelHours) || 24;
  if (Date.now() - ackTime > hours * 3600 * 1000) {
    throw new HttpError(400, `IRN can only be cancelled within ${hours} hours of generation; issue a credit note instead`);
  }
  if (!String(reason || "").trim() || String(reason).trim().length < 5) throw new HttpError(400, "A cancellation reason of at least 5 characters is required");
  const result = await irp.cancelIrn({ bill: row, company, gst, reason });
  if (!result.ok) throw new HttpError(502, result.error);
  run("UPDATE bills SET irn_status='CNL', irn_response=?, updated_at=? WHERE id=?", JSON.stringify(result.response), isoNow(), id);
  appendAudit(id, user.username, user.role, `IRN cancelled — ${String(reason).slice(0, 100)}`, null);
  // The portal cancels the linked e-way bill with the IRN.
  if (row.ewb_no && row.ewb_status === "ACT") {
    run("UPDATE bills SET ewb_status='CNL' WHERE id=?", id);
    appendAudit(id, "system", "system", "E-way bill cancelled automatically with the IRN", null);
  }
  return serialize(getBill(id), { company, gst });
}

async function cancelEwbFor(id, reason, user) {
  const row = getBill(id);
  assertNoDocumentIssue(id);
  if (user.role === "l2") assertLogin2Bill(row);
  else if (user.role !== "l1") throw new HttpError(403, "Your role cannot cancel an e-way bill");
  if (!row.ewb_no || row.ewb_status !== "ACT") throw new HttpError(400, "No active e-way bill to cancel");
  if (new Date(row.ewb_valid_till) < new Date()) throw new HttpError(400, "An expired e-way bill cannot be cancelled");
  if (Date.now() - new Date(row.ewb_dt).getTime() > 24 * 3600 * 1000) throw new HttpError(400, "This e-way bill is outside the 24-hour cancellation window; use the official correction process");
  if (!String(reason || "").trim() || String(reason).trim().length < 5) throw new HttpError(400, "A cancellation reason of at least 5 characters is required");
  const gst = getGst();
  assertGstDocumentEnvironment(parseJson(row.ewb_response), gst);
  const result = await ewb.cancelEwb({ bill: row, company: getCompany(), gst, reason });
  if (!result.ok) throw new HttpError(502, result.error);
  run("UPDATE bills SET ewb_status='CNL', ewb_response=?, updated_at=? WHERE id=?", JSON.stringify(result.response), isoNow(), id);
  appendAudit(id, user.username, user.role, `E-way bill cancelled — ${String(reason).slice(0, 100)}`, null);
  return serialize(getBill(id));
}

async function extendEwbFor(id, input, user) {
  const row = getBill(id);
  assertNoDocumentIssue(id);
  if (user.role !== "l1") throw new HttpError(403, "Only main records can extend an e-way bill");
  if (!row.ewb_no || row.ewb_status !== "ACT") throw new HttpError(400, "No active e-way bill to extend");
  const gst = getGst();
  assertGstDocumentEnvironment(parseJson(row.ewb_response), gst);
  const hours = Math.round(Number(input.hours) || 0);
  if (hours < 1 || hours > 720) throw new HttpError(400, "Extension must be between 1 and 720 hours");
  if (!String(input.reason || "").trim() || String(input.reason).trim().length < 5) throw new HttpError(400, "An extension reason of at least 5 characters is required");
  const validTill = new Date(row.ewb_valid_till).getTime();
  const now = Date.now();
  if (now < validTill - 8 * 3600 * 1000 || now > validTill + 8 * 3600 * 1000) {
    throw new HttpError(400, "An e-way bill can be extended only within 8 hours before or after expiry");
  }
  const result = await ewb.extendEwb({ bill: row, company: getCompany(), gst, hours, reason: input.reason });
  if (!result.ok) throw new HttpError(502, result.error);
  const nextExpiry = portalTimestamp(result.validTill);
  if (!nextExpiry || Date.parse(nextExpiry) <= Math.max(validTill, now)) {
    throw new HttpError(502, "The provider did not confirm a new e-way bill expiry. Check the portal before retrying.");
  }
  run("UPDATE bills SET ewb_valid_till=?, ewb_response=?, updated_at=? WHERE id=?", nextExpiry, JSON.stringify(result.response), isoNow(), id);
  appendAudit(id, user.username, user.role, `E-way bill extended by ${hours} hours — valid till ${displayDateTime(nextExpiry)}`, null);
  return serialize(getBill(id));
}

async function updateTransporterFor(id, input, user) {
  const row = getBill(id);
  assertNoDocumentIssue(id);
  if (user.role !== "l1") throw new HttpError(403, "Only main records can update a transporter");
  if (!row.ewb_no || row.ewb_status !== "ACT") throw new HttpError(400, "No active e-way bill to update");
  const gst = getGst();
  assertGstDocumentEnvironment(parseJson(row.ewb_response), gst);
  if (new Date(row.ewb_valid_till) < new Date()) throw new HttpError(400, "An expired e-way bill cannot be updated");
  const transporter = validateTransporter(input || {});
  const result = await ewb.updateTransporter({ bill: row, company: getCompany(), gst, transporter });
  if (!result.ok) throw new HttpError(502, result.error);
  const savedTransporter = gst.mode === "nic"
    ? { ...(parseJson(row.transporter) || {}), name: transporter.name, gstin: transporter.gstin }
    : transporter;
  run("UPDATE bills SET transporter=?, updated_at=? WHERE id=?", JSON.stringify(savedTransporter), isoNow(), id);
  appendAudit(id, user.username, user.role, `Transporter updated — ${transporter.name}, vehicle ${transporter.vehicle}`, null);
  return serialize(getBill(id));
}

function postBill(id, user) {
  return transaction(() => {
    const row = getBill(id);
    requireSharedBill(row);
    assertNoDocumentIssue(id);
    assertProductionCompany();
    if (user.role === "l2") { assertLogin2Bill(row); requireReviewedPayment(row); }
    else if (user.role !== "l1") throw new HttpError(403, "Your role cannot post this sale");
    if (row.status !== "approved" || !row.approved) throw new HttpError(400, "Only an approved bill can be posted");
    const company = getCompany();
    const gst = getGst();
    const a = assess(row, company, gst);
    if (a.einvRequired && !(row.irn && row.irn_status === "ACT")) {
      throw new HttpError(400, "Generate the e-invoice (IRN) before posting this sale");
    }
    if (a.ewbRequired) {
      if (!row.ewb_no || row.ewb_status !== "ACT") throw new HttpError(400, "Generate the e-way bill before posting this sale");
      if (!(Date.parse(row.ewb_valid_till) > Date.now())) throw new HttpError(400, "The e-way bill has expired; extend it before posting");
    }
    require('./inventory').saleMovements(row, user);
    const now = isoNow();
    run("UPDATE bills SET status='posted', posted_at=COALESCE(posted_at, ?), updated_at=? WHERE id=?", now, now, id);
    appendAudit(id, user.username, user.role, `Sale posted — ${row.invoice_no} locked as an issued record`, null);
    return serialize(getBill(id), { company, gst });
  });
}

function addToSales(id, input, user) {
  return transaction(() => {
    const row = getBill(id);
    assertBillingOwner(row, user);
    requireSharedBill(row);
    // A retried request returns the same sale without posting stock or payment twice.
    if (row.status === "posted") return serialize(row);
    requireReviewedPayment(row);
    if (input.expectedUpdatedAt && input.expectedUpdatedAt !== row.updated_at) throw new HttpError(409, "This bill changed. Reload it before adding it to sales");
    if (["preparing", "awaiting"].includes(row.status)) approveBill(id, "Approved for shared sales", user);
    return postBill(id, user);
  });
}

function addCreditNote(id, input, user) {
  return transaction(() => {
    const row = getBill(id);
    if (user.role !== "l1") throw new HttpError(403, "Only main records can link a credit note");
    if (row.status !== "posted") throw new HttpError(400, "Credit notes apply only to posted sales");
    const amount = round2(Number(input.amount));
    const reason = String(input.reason || "").trim();
    if (!(amount > 0)) throw new HttpError(400, "Credit note amount must be positive");
    if (amount > row.total - creditNotes(id).reduce((a, c) => a + c.amount, 0)) {
      throw new HttpError(400, "Credit note cannot exceed the remaining invoice value");
    }
    if (reason.length < 5) throw new HttpError(400, "A reason of at least 5 characters is required");
    const cnId = "CN-" + nextCounter("cnid");
    const cnNo = nextCnNo(row.fy);
    const now = isoNow();
    run(`INSERT INTO credit_notes(id,bill_id,cn_no,amount,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)`,
      cnId, id, cnNo, amount, reason.slice(0, 300), user.username, now);
    appendAudit(id, user.username, user.role, `Credit note ${cnNo} linked (−₹${Math.round(amount).toLocaleString("en-IN")}) — ${reason.slice(0, 80)}`, null);
    return { id: cnId, billId: id, cnNo, amount, reason, createdAt: now, irn: null, irnStatus: null };
  });
}

async function generateCreditNoteIrn(billId, cnId, user) {
  const row = getBill(billId);
  if (user.role !== "l1") throw new HttpError(403, "Only main records can generate a credit note IRN");
  const cn = get("SELECT * FROM credit_notes WHERE id = ? AND bill_id = ?", cnId, billId);
  if (!cn) throw new HttpError(404, "Credit note not found");
  if (cn.irn && cn.irn_status === "ACT") throw new HttpError(400, "This credit note already has an active IRN");
  const company = getCompany();
  const gst = getGst();
  const a = assess(row, company, gst);
  if (!a.einvRequired) throw new HttpError(400, "IRN not required for an unregistered buyer");
  const items = parseJson(row.items, []);
  const first = items[0] || { hsn: "19023090", gstRate: 12 };
  const rate = Number(first.gstRate) || 0;
  const taxable = round2(cn.amount / (1 + rate / 100));
  const tax = round2(cn.amount - taxable);
  const intra = row.place_of_supply === company.stateCode;
  const cnItems = [{
    description: `Credit note against invoice ${row.invoice_no}`,
    hsn: first.hsn, unit: "PCS", qty: 1, rate: taxable, gstRate: rate,
    gross: taxable, discount: 0, taxable,
    cgstRate: intra ? rate / 2 : 0, sgstRate: intra ? rate / 2 : 0, igstRate: intra ? 0 : rate,
    cgstAmount: intra ? round2(tax / 2) : 0, sgstAmount: intra ? round2(tax - round2(tax / 2)) : 0,
    igstAmount: intra ? 0 : tax, cessRate: 0, cessAmount: 0, amount: cn.amount
  }];
  const cnBill = {
    ...row, invoice_no: cn.cn_no, invoice_date: isoDate(cn.created_at),
    precedingInvoice: { InvNo: row.invoice_no, InvDt: ddmmyyyy(row.invoice_date) },
    items: cnItems, taxable, cgst: intra ? round2(tax / 2) : 0,
    sgst: intra ? round2(tax - round2(tax / 2)) : 0, igst: intra ? 0 : tax,
    cess: 0, round_off: 0, total: cn.amount, payment_terms: "Credit note"
  };
  return issueDocument({ bill: row, type: "credit note IRN", reference: cn.cn_no, gst,
    submit: () => irp.generateIrn({ bill: cnBill, company, gst, docType: "CRN" }),
    save: result => {
      validatedIrn(result);
      run("UPDATE credit_notes SET irn=?, irn_status='ACT' WHERE id=?", result.irn, cnId);
      run("UPDATE bills SET updated_at=? WHERE id=?", isoNow(), billId);
      appendAudit(billId, user.username, user.role, `Credit note IRN generated — ${result.irn.slice(0, 16)}…`, null);
      return { ...cn, irn: result.irn, irnStatus: "ACT" };
    }
  });
}

module.exports = {
  REGENERATION_THRESHOLD, regenerationBlock,
  getBill, listBills, serialize, serializeList, appendAudit, nextInvoiceNo, assertInvoiceNumberAvailable,
  createBill, updateBill, submitBill, approveBill, returnBill, assertLogin2Bill, assertUnregisteredPrepBill, assertBillingOwner, assertBillVisible, setPreparationDestination,
  generateIrnFor, generateEwbFor, cancelIrnFor, cancelEwbFor, extendEwbFor, updateTransporterFor,
  postBill, addToSales, addCreditNote, generateCreditNoteIrn, creditNotes, history,
  validateTransporter, requireReviewedPayment
};
