"use strict";
/* Shared helpers: GST state list, GSTIN checksum, money, dates, ids. */

const crypto = require("node:crypto");

const STATES = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
  "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan",
  "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura",
  "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "25": "Daman & Diu", "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra",
  "28": "Andhra Pradesh (before division)", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep",
  "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman & Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
  "97": "Other Territory"
};
/* Canonical NIC/GST state codes; do not alias one state to another. */
const STATE_NAME_TO_CODE = (() => {
  const map = {};
  for (const [code, name] of Object.entries(STATES)) {
    map[name.toUpperCase()] = code;
  }
  return map;
})();

const BASE36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const IST_TZ = "Asia/Calcutta";

function gstinCharValue(ch) {
  return BASE36.indexOf(ch.toUpperCase());
}

/** GSTIN format + checksum validation (15 chars: 2-digit state, PAN, entity code, Z, check digit). */
function validateGstin(gstin) {
  if (!gstin) return { ok: false, error: "GSTIN is required" };
  const g = String(gstin).trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z][A-Z0-9]$/.test(g)) {
    return { ok: false, error: "GSTIN must be 15 characters in the format 22AAAAA0000A1Z5" };
  }
  if (g.length !== 15) return { ok: false, error: "GSTIN must be 15 characters" };
  const state = g.slice(0, 2);
  if (!STATES[state] && state !== "97") return { ok: false, error: `Unknown state code ${state}` };
  if (!validatePan(g.slice(2, 12))) return { ok: false, error: "PAN embedded in GSTIN is invalid" };
  if (g[13] !== "Z") return { ok: false, error: "GSTIN character 14 must be Z" };
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = gstinCharValue(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  const check = (36 - (sum % 36)) % 36;
  const expected = BASE36[check];
  if (g[14] !== expected) {
    return { ok: false, error: `GSTIN check digit invalid (expected ${expected})` };
  }
  return { ok: true, gstin: g, stateCode: state, state: STATES[state] || "Other Territory", pan: g.slice(2, 12) };
}

function validatePan(pan) {
  return /^[A-Z]{5}\d{4}[A-Z]$/.test(String(pan || "").toUpperCase());
}

function makeGstin(stateCode, pan, entity = "1") {
  const body = stateCode + pan.toUpperCase() + entity + "Z";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = gstinCharValue(body[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return body + BASE36[(36 - (sum % 36)) % 36];
}

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const money = n => {
  const v = Math.round(Number(n) || 0);
  return "₹" + v.toLocaleString("en-IN");
};

const money2 = n => {
  const v = round2(n);
  return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const num = n => round2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const esc = s => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const pad = (n, len = 2) => String(n).padStart(len, "0");

function isoDate(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  return new Intl.DateTimeFormat("en-CA", { timeZone: IST_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
}

function displayDate(d) {
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return String(d || "");
  return x.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TZ });
}

function displayDateTime(d) {
  let value = d;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)) {
    value = value.replace(" ", "T") + "+05:30";
  }
  const x = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(x.getTime())) return String(d || "");
  return x.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TZ }) +
    ", " + x.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: IST_TZ });
}

/** dd/mm/yyyy as expected by the e-way bill API. */
function ddmmyyyy(d) {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  }
  const x = d instanceof Date ? d : new Date(d);
  return `${pad(x.getDate())}/${pad(x.getMonth() + 1)}/${x.getFullYear()}`;
}

/** yyyy-MM-dd HH:mm:ss as returned in the IRP AckDt. */
function nicDateTime(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  const ist = new Date(x.getTime() + 330 * 60 * 1000); // fixed +05:30, no DST
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`;
}

function fiscalYear(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  const ist = isoDate(x);
  const y = Number(ist.slice(0, 4));
  const month = Number(ist.slice(5, 7));
  const start = month >= 4 ? y : y - 1; // April start
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

function isoNow() { return new Date().toISOString(); }

const uid = (len = 12) => crypto.randomBytes(Math.ceil(len / 2)).toString("hex").slice(0, len);

/** Indian amount in words: crore / lakh / thousand / hundred / paise. */
function amountInWords(amount) {
  const n = Math.round(Number(amount) * 100) / 100;
  const whole = Math.floor(Math.abs(n));
  const paise = Math.round((Math.abs(n) - whole) * 100);
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = x => x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : "");
  const three = x => x > 99 ? ones[Math.floor(x / 100)] + " Hundred" + (x % 100 ? " " + two(x % 100) : "") : two(x);
  const parts = [];
  const crore = Math.floor(whole / 10000000);
  const lakh = Math.floor((whole % 10000000) / 100000);
  const thousand = Math.floor((whole % 100000) / 1000);
  const hundred = whole % 1000;
  if (crore) parts.push(three(crore) + " Crore");
  if (lakh) parts.push(two(lakh) + " Lakh");
  if (thousand) parts.push(two(thousand) + " Thousand");
  if (hundred) parts.push(three(hundred));
  let out = parts.length ? parts.join(" ") : "Zero";
  if (paise) out += " and " + two(paise) + " Paise";
  out += " Rupees Only";
  return (n < 0 ? "Minus " : "") + out;
}

function parseBool(v, def = false) {
  if (v === true || v === "true" || v === 1 || v === "1") return true;
  if (v === false || v === "false" || v === 0 || v === "0") return false;
  return def;
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || 0));

module.exports = {
  STATES, STATE_NAME_TO_CODE, validateGstin, validatePan, makeGstin,
  round2, money, money2, num, esc, pad, isoDate, displayDate, displayDateTime,
  ddmmyyyy, nicDateTime, fiscalYear, isoNow, uid, amountInWords, parseBool, clamp, IST_TZ
};
