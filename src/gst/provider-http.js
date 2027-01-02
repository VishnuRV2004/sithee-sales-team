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

function portalTimestamp(value) {
  let text = String(value ?? "").trim();
  const date = text.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}(?::\d{2})?)$/);
  if (date) text = `${date[3]}-${date[2]}-${date[1]}T${date[4]}+05:30`;
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(text)) text = text.replace(" ", "T") + "+05:30";
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

module.exports = { requestJson, portalTimestamp };
