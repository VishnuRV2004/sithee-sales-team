"use strict";
/* Password hashing and cookie sessions. */

const crypto = require("node:crypto");
const { get, run, isoNow } = require("./db");

const COOKIE = "sithee_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { hash, salt };
}

function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  const test = crypto.scryptSync(String(password), salt, 64).toString("hex");
  const a = Buffer.from(test, "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  run("INSERT INTO sessions(token,user_id,created_at,expires_at) VALUES(?,?,?,?)",
    token, userId, now.toISOString(), expires.toISOString());
  return {
    token,
    cookie: `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}`
  };
}

function getSession(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const row = get(
    `SELECT s.token, s.expires_at, u.id, u.username, u.name, u.role, u.active
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
  if (!row) return null;
  if (!row.active) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run("DELETE FROM sessions WHERE token = ?", token);
    return null;
  }
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

function destroySession(req) {
  const token = parseCookies(req)[COOKIE];
  if (token) run("DELETE FROM sessions WHERE token = ?", token);
}

function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

function requireAuth(handler) {
  return (req, res, ctx) => {
    const user = getSession(req);
    if (!user) return { status: 401, body: { error: "Authentication required" } };
    ctx.user = user;
    return handler(req, res, ctx);
  };
}

function requireRole(...roles) {
  return (handler) => (req, res, ctx) => {
    const user = ctx.user;
    if (!user) return { status: 401, body: { error: "Authentication required" } };
    if (!roles.includes(user.role)) {
      return { status: 403, body: { error: "Your role does not permit this action" } };
    }
    return handler(req, res, ctx);
  };
}

module.exports = {
  COOKIE, hashPassword, verifyPassword, parseCookies, createSession, getSession,
  destroySession, clearCookie, requireAuth, requireRole
};
