"use strict";

async function requestJson(url, options) {
  const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(12000) });
  if (response.status >= 500 || response.status === 408) {
    await response.body?.cancel();
    throw new Error(`GST provider returned HTTP ${response.status}`);
  }
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (response.ok && (!body || typeof body !== "object" || Array.isArray(body))) {
    throw new Error("GST provider did not return a document response");
  }
  return { status: response.status, body };
}

function logApi(provider, mode, endpoint, request, response, status) {
  try {
    const { run } = require("../db");
    const logText = value => (typeof value === "string" ? value : JSON.stringify(value ?? null)).slice(0, 12000);
    run(`INSERT INTO api_log(provider,mode,endpoint,request,response,status,created_at) VALUES(?,?,?,?,?,?,?)`,
      provider, mode, endpoint, logText(request), logText(response), status, new Date().toISOString());
  } catch { /* Logging must never break a document call. */ }
}

function portalTimestamp(value) {
  let text = String(value ?? "").trim();
  const meridiem = text.match(/^(\d{2}\/\d{2}\/\d{4}) (\d{1,2})[.:](\d{2}):(\d{2})\s*(AM|PM)$/i);
  if (meridiem) {
    const [, day, hour, minute, second, period] = meridiem;
    if (Number(hour) < 1 || Number(hour) > 12) return null;
    text = day + " " + String(Number(hour) % 12 + (period.toUpperCase() === "PM" ? 12 : 0)).padStart(2, "0") +
      ":" + minute + ":" + second;
  }
  const date = text.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}(?::\d{2})?)$/);
  if (date) text = `${date[3]}-${date[2]}-${date[1]}T${date[4]}+05:30`;
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(text)) text = text.replace(" ", "T") + "+05:30";
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

module.exports = { requestJson, logApi, portalTimestamp };
