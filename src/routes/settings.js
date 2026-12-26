"use strict";
/* Settings, GST integration and user management routes. */

const { HttpError } = require("../http");
const { get, all, run } = require("../db");
const { saveCompany, saveGst, publicSettings, getGst } = require("../settings");
const { hashPassword, verifyPassword } = require("../auth");
const { isoNow } = require("../util");
const { register } = require("./core");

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
    const url = gst.mode === "gsp" ? gst.gspGatewayUrl : gst.irpBaseUrl;
    if (!url) throw new HttpError(400, "No endpoint configured for this mode");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, {
        method: "GET", signal: controller.signal, redirect: "manual",
        headers: gst.mode === "gsp" ? { authorization: "Bearer " + (gst.gspToken || "") } : {}
      });
      return {
        status: 200,
        body: {
          ok: response.status < 500,
          mode: gst.mode,
          message: `Endpoint reachable — HTTP ${response.status}. Verify credentials by generating a document.`,
          checks: [{ name: "Endpoint", value: url, status: `HTTP ${response.status}` }]
        }
      };
    } catch (e) {
      return {
        status: 200,
        body: { ok: false, mode: gst.mode, message: "Connection failed: " + e.message, checks: [{ name: "Endpoint", value: url, status: "unreachable" }] }
      };
    } finally {
      clearTimeout(timer);
    }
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
    if (String(password || "").length < 8) throw new HttpError(400, "Password must be at least 8 characters");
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
    run("UPDATE users SET name=?, role=?, active=? WHERE id=?", nextName, nextRole, nextActive, id);
    if (password) {
      if (String(password).length < 8) throw new HttpError(400, "Password must be at least 8 characters");
      const { hash, salt } = hashPassword(password);
      run("UPDATE users SET password_hash=?, salt=? WHERE id=?", hash, salt, id);
    }
    return { status: 200, body: { ok: true, user: get("SELECT id, username, name, role, active, created_at FROM users WHERE id = ?", id) } };
  });

  register(router, "POST", "/api/users/:id/reset-password", ["l1"], (req, res, ctx) => {
    const id = Number(ctx.params.id);
    const existing = get("SELECT * FROM users WHERE id = ?", id);
    if (!existing) throw new HttpError(404, "User not found");
    if (String(ctx.body.password || "").length < 8) throw new HttpError(400, "Password must be at least 8 characters");
    const { hash, salt } = hashPassword(ctx.body.password);
    run("UPDATE users SET password_hash=?, salt=? WHERE id=?", hash, salt, id);
    run("INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(NULL,?,?,?,?,?)",
      ctx.user.username, ctx.user.role, "Password reset", existing.username, isoNow());
    return { status: 200, body: { ok: true, message: "Password reset" } };
  });
}

module.exports = { registerRoutes };
