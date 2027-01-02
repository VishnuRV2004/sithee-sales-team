"use strict";

const fs = require("node:fs");

function initialize() {
  if (process.env.NODE_ENV !== "production") throw new Error("Set NODE_ENV=production and SITHEE_DB before initializing");
  if (process.stdin.isTTY) throw new Error("Pass the initial password over standard input from a protected secret file");
  const [usernameArg, displayNameArg] = process.argv.slice(2);
  const username = String(usernameArg || "").trim().toLowerCase();
  const displayName = String(displayNameArg || "").trim();
  if (!/^[a-z0-9._-]{3,30}$/.test(username) || displayName.length < 3 || displayName.length > 120) {
    throw new Error('Usage: npm run init:production -- username "Display name" with the password on standard input');
  }
  const password = fs.readFileSync(0, "utf8").replace(/\r?\n$/, "");
  const { hashPassword, validateNewPassword } = require("../src/auth");
  const { get, run, transaction } = require("../src/db");
  validateNewPassword(password);
  if (/[\r\n]/.test(password)) throw new Error("Provide exactly one password line");
  transaction(() => {
    if (get("SELECT 1 FROM users LIMIT 1") || get("SELECT 1 FROM bills LIMIT 1") ||
        get("SELECT 1 FROM customers LIMIT 1") || get("SELECT 1 FROM settings WHERE key='sandbox_seeded'")) {
      throw new Error("Initialize Main records on a fresh production database");
    }
    const { hash, salt } = hashPassword(password);
    run("INSERT INTO users(username,name,role,password_hash,salt,created_at) VALUES(?,?,'l1',?,?,?)",
      username, displayName, hash, salt, new Date().toISOString());
    run("INSERT INTO settings(key,value) VALUES('production_initialized','true')");
    run("INSERT INTO audit(actor,role,action,created_at) VALUES(?,'l1','Initial Main records account created',?)",
      username, new Date().toISOString());
  });
  console.log("Main records account created. Start the server to configure the company and GST integration.");
}

try { initialize(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
