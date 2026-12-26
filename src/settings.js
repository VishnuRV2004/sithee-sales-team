"use strict";
/* Application settings, with secrets encrypted at rest (AES-256-GCM). */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { get, run, transaction } = require("./db");
const { validateGstin, STATES } = require("./util");

const DATA_DIR = path.join(__dirname, "..", "data");
const KEY_PATH = path.join(DATA_DIR, ".master-key");

function masterKey() {
  if (!fs.existsSync(KEY_PATH)) {
    fs.mkdirSync(path.dirname(KEY_PATH), { recursive: true, mode: 0o700 });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(KEY_PATH, key.toString("hex"), { mode: 0o600 });
    return key;
  }
  return Buffer.from(fs.readFileSync(KEY_PATH, "utf8").trim(), "hex");
}

function encrypt(plain) {
  if (plain == null || plain === "") return "";
  const key = masterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

function decrypt(value) {
  if (!value) return "";
  if (!String(value).startsWith("enc:v1:")) return String(value); // legacy/plain values
  const [, , ivB64, tagB64, dataB64] = String(value).split(":");
  const key = masterKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

const SECRET_KEYS = ["clientSecret", "password", "appKey", "privateKeyPem", "gspToken", "ewbAuthToken"];

const DEFAULTS = {
  company: {
    legalName: "Sithee Foods Private Limited",
    tradeName: "Sithee Noodles",
    gstin: "33AABCS1429P1Z8",
    address1: "No. 14, SIDCO Industrial Estate",
    address2: "Ambattur",
    city: "Chennai",
    stateCode: "33",
    state: "Tamil Nadu",
    pin: "600098",
    phone: "04426548890",
    email: "gst@sithee.in",
    bankName: "HDFC Bank Ltd.",
    accountNo: "50100234876512",
    ifsc: "HDFC0000123",
    invoicePrefix: "SN",
    turnoverOver5Cr: true
  },
  gst: {
    mode: "sandbox", // sandbox | gsp | nic
    irpBaseUrl: "https://einv1.gst.gov.in/einvoice",
    irnPath: "/v1.03/Invoice",
    cancelIrnPath: "/v1.03/CancelIRN",
    ewbBaseUrl: "https://ewb1.gst.gov.in/ewaybillapi",
    generateEwbPath: "/ewayapi/v1.03/genEwayBill",
    cancelEwbPath: "/ewayapi/v1.03/cancelEwayBill",
    extendEwbPath: "/ewayapi/v1.03/extendEwayBill",
    updateTransporterPath: "/ewayapi/v1.03/updateTransporter",
    clientId: "",
    clientSecret: "",
    gstinUsername: "",
    password: "",
    appKey: "",
    privateKeyPem: "",
    gspGatewayUrl: "",
    gspToken: "",
    ewbAuthToken: "",
    reviewThreshold: 100000,
    ewbThreshold: 50000,
    tnIntraEwbThreshold: 100000,
    irnCancelHours: 24
  },
  transporter: {
    name: "Sri Venkateswara Transport",
    gstin: "33AAECS4871F1ZE",
    mode: "1",
    vehicle: "TN01AB1234",
    distance: 120
  }
};

function readJson(key, fallback) {
  const row = get("SELECT value FROM settings WHERE key = ?", key);
  if (!row) return JSON.parse(JSON.stringify(fallback));
  try { return JSON.parse(row.value); } catch (_) { return JSON.parse(JSON.stringify(fallback)); }
}

function writeJson(key, value) {
  run(`INSERT INTO settings(key,value) VALUES(?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, JSON.stringify(value));
}

function getCompany() { return readJson("company", DEFAULTS.company); }

function getGst() {
  const raw = readJson("gst", DEFAULTS.gst);
  const out = { ...DEFAULTS.gst, ...raw };
  for (const k of SECRET_KEYS) out[k] = decrypt(out[k]);
  return out;
}

function getTransporter() { return readJson("transporter", DEFAULTS.transporter); }

function saveCompany(input) {
  const current = getCompany();
  const company = { ...current };
  for (const k of Object.keys(DEFAULTS.company)) {
    if (input[k] !== undefined) company[k] = typeof DEFAULTS.company[k] === "boolean" ? !!input[k] : String(input[k]).trim();
  }
  const gstin = validateGstin(company.gstin);
  if (!gstin.ok) throw Object.assign(new Error(gstin.error), { status: 400 });
  company.gstin = gstin.gstin;
  company.stateCode = gstin.stateCode;
  company.state = STATES[gstin.stateCode] || company.state;
  writeJson("company", company);
  return company;
}

function saveGst(input) {
  const current = getGst();
  const next = { ...current };
  for (const k of Object.keys(DEFAULTS.gst)) {
    if (input[k] === undefined) continue;
    next[k] = typeof DEFAULTS.gst[k] === "number" ? Number(input[k]) : String(input[k]).trim();
  }
  if (!["sandbox", "gsp", "nic"].includes(next.mode)) next.mode = "sandbox";
  next.reviewThreshold = Number(next.reviewThreshold) || 100000;
  next.ewbThreshold = Number(next.ewbThreshold) || 50000;
  next.tnIntraEwbThreshold = Number(next.tnIntraEwbThreshold) || 100000;
  next.irnCancelHours = Number(next.irnCancelHours) || 24;

  const stored = { ...next };
  for (const k of SECRET_KEYS) {
    stored[k] = input[k] === undefined ? encrypt(current[k] || "") : encrypt(String(input[k] || ""));
  }
  transaction(() => {
    writeJson("gst", stored);
    writeJson("transporter", { ...getTransporter(), ...(input.transporter || {}) });
  });
  return { ...next, transporter: getTransporter() };
}

/** Public shape: never return secrets, only whether they exist. */
function publicSettings() {
  const company = getCompany();
  const gst = getGst();
  return {
    company,
    gst: {
      mode: gst.mode,
      irpBaseUrl: gst.irpBaseUrl,
      irnPath: gst.irnPath,
      cancelIrnPath: gst.cancelIrnPath,
      ewbBaseUrl: gst.ewbBaseUrl,
      generateEwbPath: gst.generateEwbPath,
      cancelEwbPath: gst.cancelEwbPath,
      extendEwbPath: gst.extendEwbPath,
      updateTransporterPath: gst.updateTransporterPath,
      clientId: gst.clientId,
      gstinUsername: gst.gstinUsername,
      gspGatewayUrl: gst.gspGatewayUrl,
      reviewThreshold: gst.reviewThreshold,
      ewbThreshold: gst.ewbThreshold,
      tnIntraEwbThreshold: gst.tnIntraEwbThreshold,
      irnCancelHours: gst.irnCancelHours,
      hasClientSecret: !!gst.clientSecret,
      hasPassword: !!gst.password,
      hasAppKey: !!gst.appKey,
      hasPrivateKey: !!gst.privateKeyPem,
      hasGspToken: !!gst.gspToken,
      hasEwbAuthToken: !!gst.ewbAuthToken
    },
    transporter: getTransporter()
  };
}

module.exports = {
  DEFAULTS, getCompany, getGst, getTransporter, saveCompany, saveGst, publicSettings,
  encrypt, decrypt
};
