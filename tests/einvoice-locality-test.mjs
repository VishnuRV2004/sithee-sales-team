import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const require = createRequire(import.meta.url);
const { buildIrnPayload, buildEwbPayload, validateIrnPayload, buyerDtls } = require("../src/gst/payload.js");

test("locality mapping supports existing addresses and explicit cities", () => {
  const bill = { customer_address: "Vairapalayalam, Erode.", customer_city: "" };
  assert.equal(buyerDtls(bill).Loc, "Erode");
  assert.equal(buyerDtls({ ...bill, customer_address: "41, Market Road, Kochi, Kerala" }).Loc, "Kochi");
  assert.equal(buyerDtls({ ...bill, customer_city: "Explicit city" }).Loc, "Explicit city");
  assert.equal(buyerDtls({ customer_address: "Street only" }).Loc, "");
  const payload = buildIrnPayload({ ...bill, items: [] }, { city: "Chennai" });
  assert.equal(payload.ShipDtls.Loc, "Erode");
  assert.equal(buildEwbPayload({ ...bill, items: [] }, {}).toTrdAddr.Loc, "Erode");
  assert.ok(validateIrnPayload(buildIrnPayload({ customer_address: "Street only", items: [] }, {}))
    .errors.some(error => error.includes("Buyer city / locality is required")));
});

test("both preparation roles can create bills, preserve city and generate approved sandbox IRNs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sithee-locality-"));
  const { createServer } = await import("node:net");
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("../", import.meta.url), windowsHide: true,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SITHEE_DB: join(dir, "test.db") },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let cookie = "";
  let output = "";
  server.stdout.on("data", chunk => { output += chunk; });
  server.stderr.on("data", chunk => { output += chunk; });
  const request = async (path, method = "GET", body, expectedStatus) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const data = await response.json();
    if (expectedStatus !== undefined) assert.equal(response.status, expectedStatus, JSON.stringify(data));
    else assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await request("/api/health"); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(ready, output);
    await request("/api/auth/login", "POST", { username: "prep", password: "prep123" });
    const meta = await request("/api/meta");
    const gstin = meta.customers.find(c => c.gstin).gstin;
    for (const city of ["", "Erode"]) {
      const operator = city ? "main" : "prep";
      await request("/api/auth/login", "POST", { username: operator, password: `${operator}123` });
      const created = await request("/api/customers", "POST", {
        name: city ? "Explicit locality buyer" : "Legacy address buyer", gstin,
        billing_address: "Vairapalayalam, Erode.", city, state_code: "33", pin: 638001
      });
      assert.equal(created.customer.city, city);
      await request(`/api/customers/${created.customer.id}`, "PUT", { phone: "9000000000" });
      const customers = await request("/api/customers");
      assert.equal(customers.customers.find(c => c.id === created.customer.id).city, city);
      const { bill } = await request("/api/bills", "POST", {
        customerId: created.customer.id,
        items: [{ description: "Locality regression item", hsn: "19023090", unit: "PCS", qty: 1000, rate: 100, gstRate: 12 }]
      });
      assert.equal(bill.customerCity, city);
      assert.equal(bill.createdBy, operator);
      const updated = await request(`/api/bills/${bill.id}`, "PUT", { notes: "Original bill checked", discount: 1000 });
      assert.equal(updated.bill.total, 110880);
      assert.equal(updated.bill.sourceValue, 100000);
      await request("/api/auth/login", "POST", { username: "owner", password: "owner123" });
      await request("/api/bills", "POST", {}, 403);
      await request(`/api/bills/${bill.id}`, "PUT", { discount: 5000 }, 403);
      await request(`/api/bills/${bill.id}/submit`, "POST", {}, 403);
      await request("/api/auth/login", "POST", { username: operator, password: `${operator}123` });
      await request(`/api/bills/${bill.id}/submit`, "POST");
      await request(`/api/bills/${bill.id}`, "PUT", { discount: 5000 }, 400);
      if (operator === "prep") await request(`/api/bills/${bill.id}/approve`, "POST", {}, 403);
      await request("/api/auth/login", "POST", { username: "main", password: "main123" });
      await request(`/api/bills/${bill.id}/approve`, "POST");
      const preview = await request(`/api/bills/${bill.id}/irn-payload`);
      assert.equal(preview.validation.ok, true);
      assert.equal(preview.payload.BuyerDtls.Loc, "Erode");
      const generated = await request(`/api/bills/${bill.id}/irn`, "POST");
      assert.match(generated.bill.irn, /^[a-f0-9]{64}$/);
      assert.equal(generated.bill.total, 110880);
      assert.equal(generated.bill.irnStatus, "ACT");
      await request("/api/auth/login", "POST", { username: "prep", password: "prep123" });
    }
  } finally {
    const exited = once(server, "exit");
    server.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
