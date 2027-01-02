"use strict";
/* Auth, metadata, bill lifecycle, customers, products and AI-assist routes. */

const { sendJson, HttpError } = require("../http");
const { hashPassword, verifyPassword, validateNewPassword, passwordMinLength, createSession, destroySession, revokeUserSessions, clearCookie, workspaceCookie } = require("../auth");
const { get, all, run, transaction, UPLOAD_DIR } = require("../db");
const { getCompany, getGst, publicSettings, isGstSandbox } = require("../settings");
const { validateGstin, validatePan, isoNow } = require("../util");
const STATES = require("../util").STATES;
const bills = require("../bills");
const ai = require("../ai");
const regeneration = require("../regeneration");
const dualValue = require("../dual-value");
const accounts = require("../accounts");
const { normalizePaymentPlan } = require("../payment-plan");

const loginAttempts = new Map();
function rateLimit(ip, username) {
  const key = `${ip}:${username}`;
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (entry && now - entry.first < 5 * 60 * 1000 && entry.count >= 6) {
    throw new HttpError(429, "Too many sign-in attempts. Try again in a few minutes.");
  }
}
function noteFailure(ip, username) {
  const key = `${ip}:${username}`;
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (entry && now - entry.first < 5 * 60 * 1000) entry.count += 1;
  else loginAttempts.set(key, { first: now, count: 1 });
}
function clearFailures(ip, username) { loginAttempts.delete(`${ip}:${username}`); }

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role };
}

function register(router, method, path, roles, handler) {
  router.add(method, path, (req, res, ctx) => {
    const user = ctx.user;
    if (!user) throw new HttpError(401, "Authentication required");
    if (roles && !roles.includes(user.role) && user.role !== "admin") {
      throw new HttpError(403, "Your role does not permit this action");
    }
    return handler(req, res, ctx);
  });
}

function registerRoutes(router) {
  /* ---------- authentication ---------- */
  router.post("/api/auth/login", async (req, res, ctx) => {
    const { username: input, password } = ctx.body || {};
    const username = String(input || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(username) || typeof password !== "string" || password.length > 256) {
      throw new HttpError(401, "Invalid username or password");
    }
    const ip = req.socket.remoteAddress || "local";
    rateLimit(ip, username);
    const row = get("SELECT * FROM users WHERE username = ?", username);
    if (!row || !row.active || !verifyPassword(password, row.password_hash, row.salt)) {
      noteFailure(ip, username);
      throw new HttpError(401, "Invalid username or password");
    }
    clearFailures(ip, username);
    const session = createSession(row.id);
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      row.username, row.role, "Signed in", null, isoNow());
    sendJson(res, 200, { ok: true, user: publicUser(row) }, { "Set-Cookie": session.cookie });
    return null;
  });

  router.post("/api/auth/logout", (req, res, ctx) => {
    const cookies = clearCookie(req);
    destroySession(req);
    sendJson(res, 200, { ok: true }, { "Set-Cookie": cookies });
    return null;
  });

  router.get("/api/auth/me", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const row = get("SELECT * FROM users WHERE id = ?", ctx.user.id);
    if (!row || !row.active) throw new HttpError(401, "Session is no longer valid");
    const gst = getGst();
    return {
      status: 200,
      headers: req.headers['x-sithee-user'] === undefined ? {} : { 'Set-Cookie': workspaceCookie(req, row.id) },
      body: {
        ok: true,
        user: publicUser(row),
        company: getCompany(),
        gstMode: gst.mode,
        gstSandbox: isGstSandbox(gst),
        passwordMinLength,
        serverTime: new Date().toISOString()
      }
    };
  });

  register(router, "POST", "/api/auth/password", null, (req, res, ctx) => {
    const { current, next } = ctx.body;
    const row = get("SELECT * FROM users WHERE id = ?", ctx.user.id);
    if (!verifyPassword(current, row.password_hash, row.salt)) throw new HttpError(400, "Current password is incorrect");
    validateNewPassword(next);
    const { hash, salt } = hashPassword(next);
    transaction(() => {
      run("UPDATE users SET password_hash=?, salt=? WHERE id=?", hash, salt, row.id);
      revokeUserSessions(row.id, req);
    });
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      row.username, row.role, "Password changed", null, isoNow());
    return { status: 200, body: { ok: true, message: "Password changed" } };
  });

  /* ---------- metadata ---------- */
  router.get("/api/meta", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const company = getCompany();
    const settings = publicSettings();
    const gst = settings.gst;
    const d = new Date();
    const y = d.getFullYear();
    const fy = `${String(d.getMonth() >= 3 ? y : y - 1).slice(2)}-${String(d.getMonth() >= 3 ? y + 1 : y).slice(2)}`;
    return {
      status: 200,
      body: {
        ok: true,
        company,
        gstMode: gst.mode,
        gstSandbox: isGstSandbox(gst),
        thresholds: { review: gst.reviewThreshold, ewb: gst.ewbThreshold, ewbTamilNadu: gst.tnIntraEwbThreshold, irnCancelHours: gst.irnCancelHours },
        fiscalYear: fy,
        products: all("SELECT * FROM products WHERE active = 1 ORDER BY id"),
        customers: all("SELECT * FROM customers ORDER BY name").filter(c =>
          ctx.user.role !== "l2" || ctx.query.scope === "billing" || (!c.gstin && !c.is_registered)),
        states: STATES,
        transporter: settings.transporter,
        gstRates: [0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28],
        counts: {
          pending: get("SELECT COUNT(*) c FROM bills WHERE deleted_at IS NULL AND status = 'awaiting'").c,
          preparing: get("SELECT COUNT(*) c FROM bills WHERE deleted_at IS NULL AND status = 'preparing' AND (preparation_only=0 OR ?='l2')", ctx.user.role).c,
          approved: get("SELECT COUNT(*) c FROM bills WHERE deleted_at IS NULL AND status = 'approved'").c,
          posted: get("SELECT COUNT(*) c FROM bills WHERE deleted_at IS NULL AND status = 'posted'").c
        }
      }
    };
  });

  /* ---------- bills ---------- */
  router.get("/api/bills", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const rows = bills.listBills({ status: ctx.query.status, q: ctx.query.q, deleted: ctx.query.deleted, role: ctx.user.role });
    const data = bills.serializeList(rows, { company: getCompany(), gst: getGst() });
    return { status: 200, body: { ok: true, bills: data, count: data.length } };
  });

  router.get("/api/bills/:id", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const row = bills.getBill(ctx.params.id, { includeDeleted: true });
    const bill = bills.serialize(row, { company: getCompany(), gst: getGst() });
    return { status: 200, body: { ok: true, bill, history: bills.history(ctx.params.id) } };
  });

  register(router, "POST", "/api/bills", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.createBill(ctx.body, ctx.user);
    return { status: 201, body: { ok: true, bill, message: `${bill.id} created as a draft` } };
  });

  register(router, "PUT", "/api/bills/:id", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.updateBill(ctx.params.id, ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "Draft updated — GST recomputed" } };
  });

  const billHistory = require("../bill-history");
  for (const action of ["reopen", "undo", "redo", "delete", "restore"]) {
    register(router, "POST", `/api/bills/:id/${action}`, ["l1", "l2"], (req, res, ctx) => {
      const bill = ["undo", "redo"].includes(action)
        ? billHistory.move(ctx.params.id, action, ctx.body, ctx.user)
        : billHistory[action === "delete" ? "remove" : action](ctx.params.id, ctx.body, ctx.user);
      return { status: 200, body: { ok: true, bill } };
    });
  }
  register(router, "GET", "/api/bills/:id/versions", ["l1", "l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, versions: billHistory.versions(ctx.params.id, ctx.user) }
  }));

  register(router, "POST", "/api/bills/:id/submit", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.submitBill(ctx.params.id, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "Draft submitted to main records for review" } };
  });

  register(router, "POST", "/api/bills/:id/approve", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.approveBill(ctx.params.id, ctx.body.note, ctx.user, ctx.body.expectedUpdatedAt);
    return { status: 200, body: { ok: true, bill, message: `Approved — invoice number ${bill.invoiceNo} reserved` } };
  });

  register(router, "POST", "/api/bills/:id/return", ["l1"], (req, res, ctx) => {
    const bill = bills.returnBill(ctx.params.id, ctx.body.reason, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "Bill returned to bill preparation" } };
  });

  register(router, "POST", "/api/bills/:id/post", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.postBill(ctx.params.id, ctx.user);
    return { status: 200, body: { ok: true, bill, message: `${bill.invoiceNo} posted as an official sale` } };
  });

  register(router, "POST", "/api/bills/:id/add-to-sales", ["l1", "l2"], (req, res, ctx) => {
    const bill = bills.addToSales(ctx.params.id, ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "Sale added successfully" } };
  });

  register(router, "POST", "/api/bills/:id/preparation-destination", ["l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, bill: bills.setPreparationDestination(ctx.params.id, ctx.body, ctx.user) }
  }));

  register(router, "POST", "/api/bills/:id/credit-note", ["l1"], (req, res, ctx) => {
    const cn = bills.addCreditNote(ctx.params.id, ctx.body, ctx.user);
    return { status: 201, body: { ok: true, creditNote: cn, message: `Credit note ${cn.cnNo} linked` } };
  });

  register(router, "POST", "/api/bills/:id/credit-note/:cnId/irn", ["l1"], async (req, res, ctx) => {
    const cn = await bills.generateCreditNoteIrn(ctx.params.id, ctx.params.cnId, ctx.user);
    return { status: 200, body: { ok: true, creditNote: cn, message: "Credit note IRN generated" } };
  });

  router.get("/api/bills/:id/audit", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    return { status: 200, body: { ok: true, history: bills.history(ctx.params.id) } };
  });

  /* ---------- QR and original file ---------- */
  router.get("/api/bills/:id/eway-qr.svg", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const svg = require("../eway-print").ewayQrSvg(bills.getBill(ctx.params.id));
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    res.end(svg);
  });

  router.get("/api/bills/:id/qr.svg", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const row = bills.getBill(ctx.params.id);
    const token = row.signed_qr || (row.irn ? `IRN:${row.irn}` : "");
    if (!token) throw new HttpError(404, "No signed QR code for this invoice");
    const svg = require("../gst/irp").makeQrSvg(token, 4);
    res.writeHead(200, {
      "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(svg);
    return null;
  });

  router.get("/api/bills/:id/file", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    const row = bills.getBill(ctx.params.id, { includeDeleted: true });
    if (!row.original_file) throw new HttpError(404, "No original file attached to this bill");
    const fs = require("node:fs");
    const path = require("node:path");
    if (row.original_file !== path.basename(row.original_file)) throw new HttpError(403, "Forbidden");
    const filePath = path.join(UPLOAD_DIR, row.original_file);
    if (!fs.existsSync(filePath)) throw new HttpError(404, "File not found");
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath);
    const type = ext === ".pdf" ? "application/pdf" : ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    res.writeHead(200, {
      "Content-Type": type, "Content-Length": data.length,
      "Content-Disposition": `inline; filename="${row.original_file}"`,
      "X-Content-Type-Options": "nosniff"
    });
    res.end(data);
    return null;
  });

  /* ---------- AI assist ---------- */
  register(router, "PUT", "/api/bills/:id/payment", ["l1", "l2"], (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    if (row.status === "posted") throw new HttpError(400, "Posted invoice payment allocations are locked");
    const origin = row.created_role || get("SELECT role FROM users WHERE username=?", row.created_by)?.role;
    if (ctx.user.role === "l2" && origin !== "l2") throw new HttpError(403, "You cannot change payment allocation for this bill");
    if (ctx.user.role === "l2") bills.assertLogin2Bill(row);
    const input = ctx.body ?? {};
    const clear = input.clear === true;
    if (clear) bills.assertBillingOwner(row, ctx.user);
    if ((clear || input.expectedUpdatedAt) && input.expectedUpdatedAt !== row.updated_at) {
      throw new HttpError(409, "This bill changed. Reload it before updating payment");
    }
    const plan = clear ? null : normalizePaymentPlan(input, row.total, row.customer_id);
    if (!clear && !plan) throw new HttpError(400, "Choose a payment option");
    const stored = plan ? JSON.stringify(plan) : null;
    const action = clear ? "Payment allocation cleared" : "Payment allocation saved";
    if (stored === row.payment_plan) return { status: 200, body: { ok: true, bill: bills.serialize(row) } };
    transaction(() => {
      run("UPDATE bills SET payment_plan=?, updated_at=? WHERE id=?", stored, isoNow(), row.id);
      billHistory.checkpoint(row, bills.getBill(row.id), ctx.user, action);
      bills.appendAudit(row.id, ctx.user.username, ctx.user.role, action, stored);
    });
    return { status: 200, body: { ok: true, bill: bills.serialize(bills.getBill(row.id)) } };
  });
  register(router, "POST", "/api/bills/:id/regeneration/preview", ["l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, preview: regeneration.preview(ctx.params.id, ctx.body, ctx.user) }
  }));
  register(router, "POST", "/api/bills/:id/regeneration/accept", ["l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, bill: regeneration.accept(ctx.params.id, ctx.body, ctx.user) }
  }));
  register(router, "POST", "/api/bills/:id/regeneration/discard", ["l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, bill: regeneration.discard(ctx.params.id, ctx.user) }
  }));

  /* ---------- value split ---------- */
  register(router, "GET", "/api/bills/:id/dual", ["l1", "l2", "l3"], (req, res, ctx) => ({
    status: 200, body: { ok: true, dual: dualValue.summary(bills.getBill(ctx.params.id, { includeDeleted: true })) }
  }));
  register(router, "POST", "/api/bills/:id/dual/analyze", ["l1", "l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, analysis: dualValue.analyse(ctx.params.id, ctx.user) }
  }));
  register(router, "POST", "/api/bills/:id/dual/preview", ["l1", "l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, preview: dualValue.preview(ctx.params.id, ctx.body.targetTotal, ctx.user) }
  }));
  register(router, "POST", "/api/bills/:id/dual/apply", ["l1", "l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, bill: dualValue.apply(ctx.params.id, ctx.body, ctx.user), message: "Value split applied — both copies can be printed" }
  }));
  register(router, "POST", "/api/bills/:id/dual/push", ["l1", "l2"], (req, res, ctx) => {
    const result = dualValue.push(ctx.params.id, ctx.user);
    return { status: 200, body: { ok: true, ...result, message: result.alreadyPushed ? "Already added to main" : "Sales added to main" } };
  });
  register(router, "POST", "/api/bills/:id/dual/revert", ["l1", "l2"], (req, res, ctx) => ({
    status: 200, body: { ok: true, bill: dualValue.revert(ctx.params.id, ctx.user), message: "Value split undone" }
  }));
  register(router, "GET", "/api/credit-accounts", ["l1", "l2", "l3"], (req, res, ctx) => {
    const ledger = ctx.user.role === "l2" ? "actual" : "official";
    return { status: 200, body: { ok: true, ledger, data: accounts.overview("customer", ledger, ctx.user) } };
  });
  register(router, "POST", "/api/bills/:id/receipt", ["l1", "l2"], (req, res, ctx) => ({
    status: 201, body: { ok: true, receipt: accounts.receipt(ctx.params.id, ctx.body, ctx.user), message: "Receipt recorded" }
  }));

  register(router, "POST", "/api/bills/:id/ai-analyze", ["l2"], (req, res, ctx) => {
    const row = bills.getBill(ctx.params.id);
    bills.assertUnregisteredPrepBill(row);
    if (row.status !== "preparing") throw new HttpError(400, "AI assist is available only on a bill in preparation");
    return { status: 200, body: { ok: true, analysis: ai.analyze(ctx.params.id) } };
  });

  register(router, "POST", "/api/bills/:id/ai-apply", ["l2"], (req, res, ctx) => {
    bills.assertUnregisteredPrepBill(bills.getBill(ctx.params.id));
    const bill = ai.apply(ctx.params.id, ctx.body, ctx.user);
    return { status: 200, body: { ok: true, bill, message: "AI-assist draft accepted — submit it for review" } };
  });

  /* ---------- customers ---------- */
  router.get("/api/customers", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    let rows = all(`SELECT c.*, (SELECT COUNT(*) FROM bills b WHERE b.deleted_at IS NULL AND b.customer_id = c.id AND (b.preparation_only=0 OR ?='l2')) AS bill_count,
      (SELECT COALESCE(SUM(total),0) FROM bills b WHERE b.deleted_at IS NULL AND b.customer_id = c.id AND b.status = 'posted') AS posted_value
      FROM customers c ORDER BY c.name`, ctx.user.role);
    if (ctx.query.registered === "1") rows = rows.filter(r => r.is_registered);
    if (ctx.user.role === "l2") rows = rows.filter(r => !r.gstin && !r.is_registered);
    return { status: 200, body: { ok: true, customers: rows } };
  });

  function validateCustomerInput(input) {
    const name = String(input.name || "").trim();
    if (name.length < 3) throw new HttpError(400, "Customer name must be at least 3 characters");
    const gstin = String(input.gstin || "").trim().toUpperCase();
    // An explicit null leaves the optional PAN empty. Other callers can omit it to derive it from GSTIN.
    let pan = input.pan === null ? null : String(input.pan || "").trim().toUpperCase();
    if (gstin) {
      const v = validateGstin(gstin);
      if (!v.ok) throw new HttpError(400, "GSTIN: " + v.error);
      if (pan === "") pan = v.pan;
    }
    if (pan && !validatePan(pan)) throw new HttpError(400, "PAN format is invalid (AAAAA0000A)");
    const stateCode = String(input.state_code || "33");
    if (!STATES[stateCode] && stateCode !== "97") throw new HttpError(400, "Unknown state code");
    const pin = Number(input.pin) || 0;
    if (pin && !/^\d{6}$/.test(String(pin))) throw new HttpError(400, "PIN code must be 6 digits");
    return {
      name, legal_name: String(input.legal_name || name).slice(0, 120), gstin, pan,
      billing_address: String(input.billing_address || "").slice(0, 300),
      shipping_address: String(input.shipping_address || input.billing_address || "").slice(0, 300),
      state_code: stateCode, pin, phone: String(input.phone || "").slice(0, 20),
      email: String(input.email || "").slice(0, 120), city: String(input.city || "").trim().slice(0, 50), is_registered: gstin ? 1 : 0
    };
  }

  register(router, "POST", "/api/customers", ["l1", "l2"], (req, res, ctx) => {
    const c = validateCustomerInput(ctx.body);
    if (ctx.user.role === "l2" && c.gstin) throw new HttpError(400, "Bill preparation customers must be unregistered");
    if (get("SELECT id FROM customers WHERE lower(name) = lower(?)", c.name)) throw new HttpError(400, "A customer with this name already exists");
    const inserted = run(`INSERT INTO customers(name,legal_name,gstin,pan,billing_address,shipping_address,state_code,pin,phone,email,city,is_registered,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.name, c.legal_name, c.gstin, c.pan, c.billing_address, c.shipping_address, c.state_code, c.pin, c.phone, c.email, c.city, c.is_registered, isoNow());
    return { status: 201, body: { ok: true, customer: get("SELECT * FROM customers WHERE id = ?", inserted.lastInsertRowid) } };
  });

  register(router, "PUT", "/api/customers/:id", ["l1", "l2"], (req, res, ctx) => {
    const existing = get("SELECT * FROM customers WHERE id = ?", ctx.params.id);
    if (!existing) throw new HttpError(404, "Customer not found");
    const c = validateCustomerInput({ ...existing, ...ctx.body });
    if (ctx.user.role === "l2" && (existing.gstin || existing.is_registered || c.gstin)) throw new HttpError(403, "Bill preparation can edit only unregistered customers");
    run(`UPDATE customers SET name=?, legal_name=?, gstin=?, pan=?, billing_address=?, shipping_address=?,
      state_code=?, pin=?, phone=?, email=?, city=?, is_registered=? WHERE id=?`,
      c.name, c.legal_name, c.gstin, c.pan, c.billing_address, c.shipping_address,
      c.state_code, c.pin, c.phone, c.email, c.city, c.is_registered, ctx.params.id);
    return { status: 200, body: { ok: true, customer: get("SELECT * FROM customers WHERE id = ?", ctx.params.id) } };
  });

  /* ---------- products ---------- */
  router.get("/api/products", (req, res, ctx) => {
    if (!ctx.user) throw new HttpError(401, "Authentication required");
    return { status: 200, body: { ok: true, products: all("SELECT * FROM products WHERE active = 1 ORDER BY name") } };
  });

  register(router, "PUT", "/api/products/:id", ["l1"], (req, res, ctx) => {
    const existing = get("SELECT * FROM products WHERE id = ?", ctx.params.id);
    if (!existing) throw new HttpError(404, "Product not found");
    const stock = require('../inventory');
    const p = stock.validateProduct({ ...ctx.body, barcode: ctx.body.barcode === undefined ? existing.barcode : ctx.body.barcode,
      item_code: ctx.body.item_code === undefined ? existing.item_code : ctx.body.item_code });
    if (p.unit !== existing.unit && get('SELECT product_id FROM inventory_accounts WHERE product_id=?', existing.id)) throw new HttpError(409, 'A tracked product’s stock unit cannot be changed');
    if (get('SELECT id FROM products WHERE lower(name)=lower(?) AND id<>?', p.name, existing.id)) throw new HttpError(409, 'A product with this name already exists');
    if (p.barcode && get('SELECT id FROM products WHERE barcode=? AND id<>?', p.barcode, existing.id)) throw new HttpError(409, 'This barcode is already assigned to another product');
    if (p.itemCode && get('SELECT id FROM products WHERE item_code=? COLLATE NOCASE AND id<>?', p.itemCode, existing.id)) throw new HttpError(409, 'This item code is already assigned to another product');
    transaction(() => {
      run(`UPDATE products SET name=?, description=?, hsn=?, unit=?, rate=?, gst_rate=?, barcode=?, item_code=?, inclusive_rate=? WHERE id=?`,
        p.name, p.description, p.hsn, p.unit, p.rate, p.gstRate, p.barcode, p.itemCode, p.inclusiveRate, ctx.params.id);
      if (ctx.body.trackStock !== undefined) stock.startTracking(existing.id, ctx.body, ctx.user);
      stock.audit(ctx.user, 'Product updated', { productId: existing.id, name: p.name });
    });
    return { status: 200, body: { ok: true, product: get("SELECT * FROM products WHERE id = ?", ctx.params.id) } };
  });
}

module.exports = { registerRoutes, register };
