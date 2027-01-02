import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

test("ClearTax sandbox configuration and document workflow", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "sithee-cleartax-"));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const database = join(directory, "test.db");
  const server = spawn(process.execPath, ["--require", "./tests/fixtures/cleartax-sandbox.cjs", "server.js"], {
    cwd: new URL("../", import.meta.url), windowsHide: true,
    env: { ...process.env, NODE_ENV: "test", TZ: "America/Los_Angeles", PORT: String(port), HOST: "127.0.0.1",
      SITHEE_DB: database, SITHEE_MASTER_KEY_FILE: join(directory, "test.key") },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log += chunk; });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "exit");
      server.kill();
      await stopped;
    }
    await rm(directory, { recursive: true, force: true });
  });
  let ready = false;
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt++) {
    try { ready = (await fetch(base + "/api/health")).ok; } catch { /* Starting up. */ }
    if (ready) break;
    await delay(50);
  }
  assert.ok(ready, log);

  let cookie;
  async function request(path, method = "GET", body, status = 200) {
    const headers = { "content-type": "application/json", ...(cookie && { cookie }) };
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const setCookie = response.headers.getSetCookie()[0];
    if (setCookie) cookie = setCookie.split(";")[0];
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data?.error ?? data?.message ?? response.status));
    return data;
  }
  const login = username => request("/api/auth/login", "POST", { username, password: `${username}123` });
  const token = "sithee-mock-cleartax-token";
  const transporter = { name: "Sample Road Transport", vehicle: "TN01AB1234", distance: 70, mode: "1" };
  await login("main");
  await request("/api/settings/gst", "PUT", { mode: "cleartax", clearTaxEnvironment: "production", clearTaxToken: token }, 400);
  await request("/api/settings/gst", "PUT", { mode: "cleartax", clearTaxEnvironment: "sandbox" });
  assert.equal((await request("/api/settings/test", "POST")).ok, false);
  const saved = await request("/api/settings/gst", "PUT", { mode: "cleartax", clearTaxEnvironment: "sandbox", clearTaxToken: token });
  assert.equal(saved.settings.gst.hasClearTaxToken, true);
  assert.equal(JSON.stringify(saved).includes(token), false);
  assert.equal((await request("/api/settings/test", "POST")).ok, true);
  await login("prep");
  const meta = await request("/api/meta?scope=billing");
  assert.equal(meta.gstMode, "cleartax");
  assert.equal(meta.gstSandbox, true);
  const registered = meta.customers.find(customer => customer.gstin?.startsWith("33") && customer.pin);
  const unregistered = meta.customers.find(customer => !customer.gstin && customer.pin);
  async function draft(customerId, draftInvoiceNo) {
    const result = await request("/api/bills", "POST", {
      customerId, draftInvoiceNo, discount: 500,
      items: [{ description: "Sample Rice Noodles", qty: 1200, rate: 100, gstRate: 12, hsn: "19023090", unit: "PCS" }],
      paymentPlan: { method: "upi" }
    }, 201);
    const id = `/api/bills/${result.bill.id}`;
    await request(id + "/approve", "POST", {});
    return id;
  }

  const b2b = await draft(registered.id, "CT-TEST-B2B");
  await request(b2b + "/ewb", "POST", transporter, 400);
  const { bill: invoice } = await request(b2b + "/irn", "POST", {});
  assert.equal(invoice.irnSimulated, true);
  assert.equal(invoice.irnActive, true);
  assert.ok(invoice.signedQr.startsWith("LOCAL-CLEARTAX-MOCK."));
  assert.equal(invoice.irnPayload.BuyerDtls.Gstin, registered.gstin);
  assert.equal(invoice.irnPayload.DocDtls.Dt, invoice.invoiceDate.split("-").reverse().join("/"));
  const { bill: linked } = await request(b2b + "/ewb", "POST", transporter);
  assert.equal(linked.ewbSimulated, true);
  assert.equal(linked.ewbActive, true);
  assert.equal(linked.ewbPayload.fromTrdGSTIN, meta.company.gstin);
  assert.equal(linked.canPost, true);

  const b2c = await draft(unregistered.id, "CT-TEST-B2C");
  const { bill: standalone } = await request(b2c + "/ewb", "POST", transporter);
  assert.equal(standalone.irn, null);
  assert.equal(standalone.ewbActive, true);
  assert.equal(standalone.ewbPayload.toTrdGSTIN, "URP");

  const duplicate = await draft(registered.id, "CT-DUP-1");
  const duplicateResult = await request(duplicate + "/irn", "POST", {}, 502);
  assert.match(duplicateResult.error, /Check e-invoice/);
  await request(duplicate + "/irn", "POST", {}, 409);
  const incomplete = await draft(registered.id, "CT-NOACK-1");
  await request(incomplete + "/irn", "POST", {}, 502);
  await request(incomplete + "/irn", "POST", {}, 409);

  await login("main");
  await request(b2b + "/irn/cancel", "POST", { reason: "Cancellation test" }, 400);
  const { bill: canceledEwb } = await request(b2b + "/ewb/cancel", "POST", { reason: "Cancellation test" });
  assert.equal(canceledEwb.ewbStatus, "CNL");
  assert.equal(canceledEwb.ewbSimulated, true);
  const { bill: canceledIrn } = await request(b2b + "/irn/cancel", "POST", { reason: "Cancellation test" });
  assert.equal(canceledIrn.irnStatus, "CNL");

  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const settings = db.prepare("SELECT value FROM settings WHERE key='gst'").get();
    assert.match(JSON.parse(settings.value).clearTaxToken, /^enc:v1:/);
    assert.equal(settings.value.includes(token), false);
    const calls = db.prepare("SELECT mode, request, response, endpoint FROM api_log WHERE mode='cleartax-sandbox'").all();
    assert.ok(calls.some(call => call.endpoint.endsWith("/einv/v1/govt/api/einvewb/ewaybill")));
    assert.ok(calls.some(call => call.endpoint.endsWith("/einv/v3/ewaybill/generate")));
    assert.equal(JSON.stringify(calls).includes(token), false);
  } finally { db.close(); }
});
