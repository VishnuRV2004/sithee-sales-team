"use strict";
/* Sithee Noodles — GST sales, e-invoice and e-way bill system.
   Zero-dependency Node server with SQLite persistence. */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { getSession } = require("./src/auth");
const { readJson, sendJson, sendText, HttpError, parseQuery } = require("./src/http");
const { buildRouter } = require("./src/routes");
const { assertBillVisible } = require("./src/bills");
const seed = require("./src/seed");
const { createAppVersion } = require("./src/app-version");
const appVersion = createAppVersion(__dirname);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");
const router = buildRouter();

try {
  if (seed.seedIfEmpty()) console.log("Seeded demo data (main/main123, prep/prep123, owner/owner123)");
} catch (e) {
  console.error("Seed failed:", e.message);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
  ".pdf": "application/pdf"
};

function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { sendText(res, 403, "Forbidden"); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { sendText(res, 404, "Not found"); return; }
    const ext = path.extname(filePath);
    const cache = (ext === ".html" || rel.startsWith("/js/") || rel.startsWith("/css/")) ? "no-cache, no-store, must-revalidate" : "public, max-age=300";
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    });
    res.end(data);
  });
}

async function handleApi(req, res, pathname) {
  const query = parseQuery(req);
  let body = {};
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const ct = String(req.headers["content-type"] || "");
    if (ct && !ct.includes("application/json")) {
      sendJson(res, 415, { error: "Content-Type must be application/json" });
      return;
    }
    try {
      body = await readJson(req, 9 * 1024 * 1024);
    } catch (e) {
      sendJson(res, e.status || 400, { error: e.message });
      return;
    }
  }
  const ctx = { user: getSession(req), query, body };
  const match = router.match(req.method, pathname);
  if (!match) {
    sendJson(res, 404, { error: `No such API endpoint: ${req.method} ${pathname}` });
    return;
  }
  ctx.params = match.params;
  try {
    if (ctx.params.id && match.route.pattern.startsWith("/api/bills/:id")) assertBillVisible(ctx.params.id, ctx.user);
    const result = await match.route.handler(req, res, ctx);
    if (result) sendJson(res, result.status || 200, result.body, result.headers || {});
  } catch (e) {
    if (e instanceof HttpError) {
      sendJson(res, e.status, { error: e.message });
    } else {
      console.error(`API error ${req.method} ${pathname}:`, e);
      sendJson(res, 500, { error: "Internal server error", detail: process.env.NODE_ENV === "production" ? undefined : e.message });
    }
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Sithee-Instance", appVersion.build.instanceId);
  let pathname = "/";
  try {
    pathname = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch (_) {
    sendText(res, 400, "Bad request");
    return;
  }
  try {
    if (pathname === "/api/version" && ["GET", "HEAD"].includes(req.method)) {
      sendJson(res, 200, appVersion.current());
      return;
    }
    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname);
    } else if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(req, res, pathname);
    } else {
      sendText(res, 405, "Method not allowed");
    }
  } catch (e) {
    console.error("Request failed:", e);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Sithee GST sales system running on http://${HOST}:${PORT}`);
  console.log(`Version ${appVersion.build.version} · ${appVersion.build.commit?.slice(0, 7) || appVersion.build.sourceHash.slice(0, 7)}${appVersion.build.modified ? " + local edits" : ""}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
