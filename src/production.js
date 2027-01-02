"use strict";

const { all, get } = require("./db");
const { verifyPassword } = require("./auth");
const { getGst } = require("./settings");

function checkProductionStartup() {
  if (get("SELECT 1 FROM settings WHERE key='sandbox_seeded'") ||
      get("SELECT 1 FROM api_log WHERE mode='sandbox' OR (mode='nic-sandbox' AND status='success') LIMIT 1") ||
      get(`SELECT 1 FROM bills WHERE
        (id='TXN-1042' AND invoice_no='SN2627-0012' AND created_at='2026-12-16T04:30:00.000Z')
        OR (id='TXN-1046' AND invoice_no='SN2627-0013' AND created_at='2026-12-17T04:30:00.000Z') LIMIT 1`)) {
    throw new Error("The selected database contains sandbox records. Use a separate production database.");
  }
  const users = all("SELECT username,role,password_hash,salt FROM users WHERE active=1");
  if (users.some(user => ["main", "prep", "owner"].includes(user.username.toLowerCase()) &&
      verifyPassword(user.username.toLowerCase() + "123", user.password_hash, user.salt))) {
    throw new Error("Replace active demo credentials before starting production");
  }
  if (!users.some(user => user.role === "l1")) {
    throw new Error("Create a Main records account with npm run init:production before starting production");
  }
  // Fail at startup if persisted credentials cannot be read with the configured key.
  getGst();
}

module.exports = { checkProductionStartup };
