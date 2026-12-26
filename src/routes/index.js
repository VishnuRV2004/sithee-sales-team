"use strict";
/* Aggregate API routes. */

const { Router } = require("../http");
const core = require("./core");
const documents = require("./documents");
const reports = require("./reports");
const settings = require("./settings");
const operations = require("./operations");

function buildRouter() {
  const router = new Router();
  router.get("/api/health", () => ({
    status: 200,
    body: { ok: true, service: "sithee-sales-gst", version: "2.0.0", time: new Date().toISOString() }
  }));
  core.registerRoutes(router);
  documents.registerRoutes(router);
  reports.registerRoutes(router);
  settings.registerRoutes(router);
  operations.registerRoutes(router);
  return router;
}

module.exports = { buildRouter };
