"use strict";
/* Password hashing and cookie sessions. */

const crypto = require("node:crypto");
const { get, run, isoNow } = require("./db");
const { HttpError } = require("./http");

const COOKIE = "sithee_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const passwordMinLength = process.env.NODE_ENV === "production" ? 12 : 8;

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

function validateNewPassword(password) {
  if (typeof password !== "string" || password.length < passwordMinLength || password.length > 256) {
    throw new HttpError(400, `Password must be ${passwordMinLength}–256 characters`);
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = Object.create(null);
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      try { out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim()); }
      catch { /* Ignore a malformed cookie. */ }
    }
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
    cookie: [sessionCookie(COOKIE, token), sessionCookie(`${COOKIE}_${userId}`, token)]
  };
}

const sessionCookie = (name, token, maxAge = SESSION_TTL_MS / 1000) =>
  `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;

function selectedUser(req) {
  const id = req.headers['x-sithee-user'];
  return typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) ? id : null;
}

function sessionToken(req) {
  const cookies = parseCookies(req);
  if (req.headers['x-sithee-user'] === undefined) return cookies[COOKIE];
  const id = selectedUser(req);
  return id ? cookies[`${COOKIE}_${id}`] || cookies[COOKIE] : null;
}

function getSession(req) {
  const token = sessionToken(req);
  if (!token) return null;
  const row = get(
    `SELECT s.token, s.expires_at, u.id, u.username, u.name, u.role, u.active
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
  if (!row) return null;
  // An account selector chooses a cookie; it never grants that account's authority.
  if (req.headers['x-sithee-user'] !== undefined && String(row.id) !== selectedUser(req)) return null;
  if (!row.active) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run("DELETE FROM sessions WHERE token = ?", token);
    return null;
  }
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

function destroySession(req) {
  if (!getSession(req)) return;
  const token = sessionToken(req);
  if (token) run("DELETE FROM sessions WHERE token = ?", token);
}

function revokeUserSessions(userId, keepRequest) {
  run("DELETE FROM sessions WHERE user_id=? AND token<>?", userId, (keepRequest && sessionToken(keepRequest)) || "");
}

function clearCookie(req) {
  const user = getSession(req);
  const id = selectedUser(req) || user?.id;
  const clearDefault = req.headers['x-sithee-user'] === undefined || user && parseCookies(req)[COOKIE] === sessionToken(req);
  return [...(clearDefault ? [sessionCookie(COOKIE, '', 0)] : []), ...(id ? [sessionCookie(`${COOKIE}_${id}`, '', 0)] : [])];
}

function workspaceCookie(req, userId) {
  return sessionCookie(`${COOKIE}_${userId}`, sessionToken(req));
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
  COOKIE, passwordMinLength, hashPassword, verifyPassword, validateNewPassword, parseCookies, createSession, getSession,
  destroySession, revokeUserSessions, clearCookie, workspaceCookie, requireAuth, requireRole
};
