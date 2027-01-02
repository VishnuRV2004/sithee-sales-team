"use strict";
/* Settings, GST integration and user management routes. */

const { HttpError } = require("../http");
const { get, all, run, transaction } = require("../db");
const { saveCompany, saveGst, publicSettings, getGst, getCompany } = require("../settings");
const { hashPassword, validateNewPassword, revokeUserSessions } = require("../auth");
const { isoNow } = require("../util");
const { register } = require("./core");
const { host: clearTaxHost } = require("../gst/cleartax");
const { testConnections: testNicConnections } = require("../gst/nic-session");

function registerRoutes(router) {
  register(router, "GET", "/api/settings", ["l1"], (req, res, ctx) => {
    const users = all("SELECT id, username, name, role, active, created_at FROM users ORDER BY id");
    return { status: 200, body: { ok: true, settings: publicSettings(), users } };
  });

  register(router, "PUT", "/api/settings/company", ["l1"], (req, res, ctx) => {
    const company = saveCompany(ctx.body);
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      ctx.user.username, ctx.user.role, "Company profile updated", null, isoNow());
    return { status: 200, body: { ok: true, company, message: "Company profile saved" } };
  });

  register(router, "PUT", "/api/settings/gst", ["l1"], (req, res, ctx) => {
    const gst = saveGst(ctx.body);
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      ctx.user.username, ctx.user.role, "GST integration settings updated", `mode: ${gst.mode}`, isoNow());
    return { status: 200, body: { ok: true, settings: publicSettings(), message: "GST settings saved — secrets are encrypted at rest" } };
  });

  register(router, "POST", "/api/settings/test", ["l1"], async (req, res, ctx) => {
    const gst = getGst();
    if (gst.mode === "sandbox") {
      if (process.env.NODE_ENV === "production") {
        return { status: 200, body: { ok: false, mode: gst.mode, message: "Production document generation requires a configured GST provider.", checks: [] } };
      }
      return {
        status: 200,
        body: {
          ok: true,
          mode: "sandbox",
          message: "Sandbox simulator active. Documents are generated locally using the NIC payload schema; no live call is made.",
          checks: [
            { name: "IRP endpoint", value: gst.irpBaseUrl + gst.irnPath, status: "simulated" },
            { name: "E-way bill endpoint", value: gst.ewbBaseUrl + gst.generateEwbPath, status: "simulated" }
          ]
        }
      };
    }
    if (gst.mode === "nic") {
      const checks = await testNicConnections(gst, getCompany());
      const ok = checks.every(check => check.ok);
      return { status: 200, body: {
        ok, mode: gst.mode, checks,
        message: ok ? "Both NIC services accepted the saved credentials. No documents were issued."
          : "Check the settings and API access for each NIC service below."
      } };
    }
    if (gst.mode === "cleartax" && !gst.clearTaxToken) {
      return { status: 200, body: { ok: false, mode: gst.mode, message: "Save the ClearTax workspace token first.", checks: [] } };
    }
    const endpoints = gst.mode === "gsp"
      ? [["GSP gateway", gst.gspGatewayUrl]]
      : [["ClearTax " + gst.clearTaxEnvironment, clearTaxHost(gst)]];
    const headers = gst.mode === "gsp" && gst.gspToken ? { authorization: "Bearer " + gst.gspToken } : {};
    const results = await Promise.all(endpoints.map(async ([name, value]) => {
      if (!value) return { name, value: "No URL", status: "Not configured", reachable: false };
      try {
        const response = await fetch(value, {
          method: "GET", signal: AbortSignal.timeout(8000), redirect: "manual", headers
        });
        return { name, value, status: `HTTP ${response.status}`, reachable: response.status < 500 };
      } catch (error) {
        return { name, value, status: error.name === "TimeoutError" ? "Timed out" : "Unreachable", reachable: false };
      }
    }));
    const ok = results.every(check => check.reachable);
    return {
      status: 200,
      body: {
        ok, mode: gst.mode,
        message: ok ? "The saved endpoints replied. This check only measures reachability."
          : "One or more saved endpoints could not be reached or returned a server error.",
        checks: results.map(({ name, value, status }) => ({ name, value, status }))
      }
    };
  });

  register(router, "GET", "/api/users", ["l1"], (req, res, ctx) => {
    return { status: 200, body: { ok: true, users: all("SELECT id, username, name, role, active, created_at FROM users ORDER BY id") } };
  });

  register(router, "POST", "/api/users", ["l1"], (req, res, ctx) => {
    const { username, name, role, password } = ctx.body;
    const u = String(username || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(u)) throw new HttpError(400, "Username must be 3-30 characters (letters, numbers, . _ -)");
    if (!["l1", "l2", "l3"].includes(role)) throw new HttpError(400, "Role must be l1, l2 or l3");
    if (String(name || "").trim().length < 3) throw new HttpError(400, "Display name is required");
    validateNewPassword(password);
    if (get("SELECT id FROM users WHERE username = ?", u)) throw new HttpError(400, "Username already exists");
    const { hash, salt } = hashPassword(password);
    const inserted = run("INSERT INTO users(username,name,role,password_hash,salt,active,created_at) VALUES(?,?,?,?,?,?,?)",
      u, String(name).trim(), role, hash, salt, 1, isoNow());
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      ctx.user.username, ctx.user.role, "User created", u, isoNow());
    return { status: 201, body: { ok: true, user: get("SELECT id, username, name, role, active, created_at FROM users WHERE id = ?", inserted.lastInsertRowid) } };
  });

  register(router, "PUT", "/api/users/:id", ["l1"], (req, res, ctx) => {
    const id = Number(ctx.params.id);
    const existing = get("SELECT * FROM users WHERE id = ?", id);
    if (!existing) throw new HttpError(404, "User not found");
    const { name, role, active, password } = ctx.body;
    if (role && !["l1", "l2", "l3"].includes(role)) throw new HttpError(400, "Role must be l1, l2 or l3");
    if (id === ctx.user.id && (active === 0 || active === false)) throw new HttpError(400, "You cannot deactivate your own account");
    if (id === ctx.user.id && role && role !== ctx.user.role) throw new HttpError(400, "You cannot change your own role");
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    if (nextName.length < 3) throw new HttpError(400, "Display name is required");
    const nextRole = role || existing.role;
    const nextActive = active === undefined ? existing.active : (active ? 1 : 0);
    if (password) validateNewPassword(password);
    const credentials = password ? hashPassword(password) : null;
    transaction(() => {
      run("UPDATE users SET name=?, role=?, active=? WHERE id=?", nextName, nextRole, nextActive, id);
      if (credentials) run("UPDATE users SET password_hash=?, salt=? WHERE id=?", credentials.hash, credentials.salt, id);
      if (credentials || nextRole !== existing.role || !nextActive) revokeUserSessions(id, id === ctx.user.id ? req : null);
    });
    return { status: 200, body: { ok: true, user: get("SELECT id, username, name, role, active, created_at FROM users WHERE id = ?", id) } };
  });

  register(router, "POST", "/api/users/:id/reset-password", ["l1"], (req, res, ctx) => {
    const id = Number(ctx.params.id);
    const existing = get("SELECT * FROM users WHERE id = ?", id);
    if (!existing) throw new HttpError(404, "User not found");
    validateNewPassword(ctx.body.password);
    const { hash, salt } = hashPassword(ctx.body.password);
    transaction(() => {
      run("UPDATE users SET password_hash=?, salt=? WHERE id=?", hash, salt, id);
      revokeUserSessions(id, id === ctx.user.id ? req : null);
    });
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      ctx.user.username, ctx.user.role, "Password reset", existing.username, isoNow());
    return { status: 200, body: { ok: true, message: "Password reset" } };
  });
}

module.exports = { registerRoutes };
