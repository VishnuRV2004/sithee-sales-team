"use strict";
/* Application settings, with secrets encrypted at rest (AES-256-GCM). */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DB_PATH, get, run, transaction } = require("./db");
const { HttpError } = require("./http");
const { validateGstin, STATES } = require("./util");
const { validateNicEnvironment, nicBase, publicKey } = require("./gst/nic-config");

const DATA_DIR = path.join(__dirname, "..", "data");
const KEY_PATH = path.resolve(process.env.SITHEE_MASTER_KEY_FILE ||
  path.join(process.env.NODE_ENV === "production" ? path.dirname(DB_PATH) : DATA_DIR, ".master-key"));

function masterKey(create = false) {
  if (create && !fs.existsSync(KEY_PATH)) {
    fs.mkdirSync(path.dirname(KEY_PATH), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(KEY_PATH, crypto.randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  let value;
  try { value = fs.readFileSync(KEY_PATH, "utf8").trim(); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("GST credentials need their original master key. Restore SITHEE_MASTER_KEY_FILE.");
    throw error;
  }
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error("GST master key must contain 64 hexadecimal characters");
  return Buffer.from(value, "hex");
}

function encrypt(plain) {
  if (plain == null || plain === "") return "";
  const key = masterKey(true);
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

const NIC_SECRETS = ["nicClientSecret", "nicPassword", "nicEwbClientSecret", "nicEwbPassword"];
const SECRET_KEYS = ["clientSecret", "password", "appKey", "privateKeyPem", "gspToken", "ewbAuthToken", "clearTaxToken", ...NIC_SECRETS];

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
    mode: "sandbox", // sandbox | gsp | nic | cleartax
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
    clearTaxEnvironment: "sandbox",
    clearTaxToken: "",
    ewbAuthToken: "",
    nicEnvironment: "sandbox",
    nicIrpBaseUrl: "",
    nicEwbBaseUrl: "",
    nicClientId: "",
    nicClientSecret: "",
    nicUsername: "",
    nicPassword: "",
    nicIrpPublicKey: "",
    nicEwbPublicKey: "",
    nicEwbClientId: "",
    nicEwbClientSecret: "",
    nicEwbUsername: "",
    nicEwbPassword: "",
    nicEwbCredentials: "shared",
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

function isGstSandbox(gst) {
  return gst.mode === "sandbox" || (gst.mode === "cleartax" && gst.clearTaxEnvironment === "sandbox") ||
    (gst.mode === "nic" && gst.nicEnvironment === "sandbox");
}

function assertProductionCompany() {
  if (process.env.NODE_ENV === "production" && !get("SELECT 1 FROM settings WHERE key='company'")) {
    throw new HttpError(409, "Save the verified company profile in Main records before issuing sales");
  }
}

function assertProductionGst(gst) {
  if (gst.mode === "nic") validateNicEnvironment(gst);
  if (process.env.NODE_ENV !== "production") return;
  assertProductionCompany();
  if (!["gsp", "nic", "cleartax"].includes(gst.mode)) {
    throw new HttpError(409, "Configure the production GST provider in Main records before generating documents");
  }
  if (!isGstSandbox(gst) && get("SELECT 1 FROM api_log WHERE mode IN ('cleartax-sandbox', 'nic-sandbox') AND status='success' LIMIT 1")) {
    throw new HttpError(409, "This database contains provider sandbox documents. Use a separate database for live GST.");
  }
  if (gst.mode === "cleartax" || gst.mode === "nic") return; // Each adapter validates its provider endpoints.
  const endpoints = [gst.gspGatewayUrl];
  for (const endpoint of endpoints) {
    let url;
    try { url = new URL(endpoint); } catch { /* Validation below. */ }
    if (url?.protocol !== "https:" || url.username || url.password) {
      throw new HttpError(400, "Production GST provider endpoints must use HTTPS without credentials in the URL");
    }
  }
}

function saveCompany(input) {
  const current = getCompany();
  const company = { ...current };
  for (const k of Object.keys(DEFAULTS.company)) {
    if (input[k] !== undefined) company[k] = typeof DEFAULTS.company[k] === "boolean" ? !!input[k] : String(input[k]).trim();
  }
  const gstin = validateGstin(company.gstin);
  if (!gstin.ok) throw new HttpError(400, gstin.error);
  if (process.env.NODE_ENV === "production" && (!company.legalName || !company.address1 || !company.city || !/^\d{6}$/.test(company.pin))) {
    throw new HttpError(400, "Enter the legal name, address, city and six-digit PIN before saving the production company");
  }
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
  if (!["sandbox", "gsp", "nic", "cleartax"].includes(next.mode)) next.mode = "sandbox";
  if (next.mode === "cleartax") {
    if (!["sandbox", "production"].includes(next.clearTaxEnvironment)) throw new HttpError(400, "Choose a ClearTax environment");
    if (next.clearTaxEnvironment === "production" && process.env.NODE_ENV !== "production") {
      throw new HttpError(400, "ClearTax production is available on the production Sithee server");
    }
    if (next.clearTaxEnvironment !== current.clearTaxEnvironment && current.clearTaxToken && !String(input.clearTaxToken || "").trim()) {
      throw new HttpError(400, "Enter the token for the selected ClearTax environment");
    }
  }
  if (next.mode === "nic") {
    validateNicEnvironment(next);
    if (!["shared", "separate"].includes(next.nicEwbCredentials)) throw new HttpError(400, "Choose how NIC e-way bill credentials are supplied");
    if (next.nicEnvironment !== current.nicEnvironment) {
      for (const key of NIC_SECRETS) {
        if (current[key] && !String(input[key] || "").trim()) {
          throw new HttpError(400, "Enter the NIC credentials for the selected environment");
        }
      }
    }
    nicBase(next, "irp");
    if (next.nicEwbBaseUrl) nicBase(next, "ewb");
    if (next.nicIrpPublicKey) publicKey(next.nicIrpPublicKey, "e-invoice");
    if (next.nicEwbPublicKey) publicKey(next.nicEwbPublicKey, "e-way bill");
  }
  next.reviewThreshold = Number(next.reviewThreshold) || 100000;
  next.ewbThreshold = Number(next.ewbThreshold) || 50000;
  next.tnIntraEwbThreshold = Number(next.tnIntraEwbThreshold) || 100000;
  next.irnCancelHours = Number(next.irnCancelHours) || 24;
  if (next.mode !== "sandbox" && process.env.NODE_ENV === "production") assertProductionGst(next);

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
      clearTaxEnvironment: gst.clearTaxEnvironment,
      hasClearTaxToken: !!gst.clearTaxToken,
      reviewThreshold: gst.reviewThreshold,
      ewbThreshold: gst.ewbThreshold,
      tnIntraEwbThreshold: gst.tnIntraEwbThreshold,
      irnCancelHours: gst.irnCancelHours,
      hasClientSecret: !!gst.clientSecret,
      hasPassword: !!gst.password,
      hasAppKey: !!gst.appKey,
      hasPrivateKey: !!gst.privateKeyPem,
      hasGspToken: !!gst.gspToken,
      nicEnvironment: gst.nicEnvironment,
      nicLocalFixture: process.env.NODE_ENV !== "production" && process.env.SITHEE_NIC_LOCAL_FIXTURE === "1",
      nicIrpBaseUrl: gst.nicIrpBaseUrl,
      nicEwbBaseUrl: gst.nicEwbBaseUrl,
      nicClientId: gst.nicClientId,
      nicUsername: gst.nicUsername,
      nicIrpPublicKey: gst.nicIrpPublicKey,
      nicEwbPublicKey: gst.nicEwbPublicKey,
      nicEwbClientId: gst.nicEwbClientId,
      nicEwbUsername: gst.nicEwbUsername,
      nicEwbCredentials: gst.nicEwbCredentials,
      hasNicClientSecret: !!gst.nicClientSecret,
      hasNicPassword: !!gst.nicPassword,
      hasNicEwbClientSecret: !!gst.nicEwbClientSecret,
      hasNicEwbPassword: !!gst.nicEwbPassword
    },
    transporter: getTransporter()
  };
}

module.exports = {
  DEFAULTS, getCompany, getGst, getTransporter, saveCompany, saveGst, publicSettings, isGstSandbox, assertProductionCompany, assertProductionGst,
  encrypt, decrypt
};
