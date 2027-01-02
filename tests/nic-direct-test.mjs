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

test("NIC direct authentication, IRN, linked and standalone e-way bills", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "sithee-nic-"));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const database = join(directory, "test.db");
  const server = spawn(process.execPath, ["--require", "./tests/fixtures/nic-sandbox.cjs", "server.js"], {
    cwd: new URL("../", import.meta.url), windowsHide: true,
    env: { ...process.env, NODE_ENV: "test", TZ: "America/Los_Angeles", PORT: String(port), HOST: "127.0.0.1",
      SITHEE_NIC_LOCAL_FIXTURE: "1", SITHEE_DB: database, SITHEE_MASTER_KEY_FILE: join(directory, "test.key") },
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
  const transporter = { name: "Sample Road Transport", vehicle: "TN01AB1234", distance: 70, mode: "1" };
  await login("main");
  const result = await request("/api/settings/test", "POST");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.checks.map(check => check.status), ["Authenticated", "Authenticated"]);
  const { settings } = await request("/api/settings");
  assert.equal(settings.gst.hasNicClientSecret, true);
  assert.equal(JSON.stringify(settings).includes("local-nic-secret"), false);
  await request("/api/settings/gst", "PUT", { mode: "nic", nicEnvironment: "production" }, 400);
  await request("/api/settings/gst", "PUT", { mode: "nic", nicEwbBaseUrl: "https://example.com" }, 400);
  await login("prep");
  const meta = await request("/api/meta?scope=billing");
  assert.equal(meta.gstMode, "nic");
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

  const b2b = await draft(registered.id, "NIC-EXPIRED");
  await request(b2b + "/ewb", "POST", transporter, 400);
  const { bill: invoice } = await request(b2b + "/irn", "POST", {});
  assert.equal(invoice.irnSimulated, true);
  assert.equal(invoice.irnActive, true);
  assert.ok(invoice.signedQr.startsWith("LOCAL-NIC-MOCK."));
  const { bill: linked } = await request(b2b + "/ewb", "POST", transporter);
  assert.equal(linked.ewbSimulated, true);
  assert.equal(linked.ewbActive, true);
  assert.equal(linked.canPost, true);

  const b2c = await draft(unregistered.id, "NIC-B2C");
  const { bill: standalone } = await request(b2c + "/ewb", "POST", transporter);
  assert.equal(standalone.irn, null);
  assert.equal(standalone.ewbActive, true);
  assert.equal(standalone.ewbSimulated, true);
  assert.ok(Date.parse(standalone.ewbValidTill) > Date.parse(standalone.ewbDt));

  const incomplete = await draft(registered.id, "NIC-NOACK");
  await request(incomplete + "/irn", "POST", {}, 502);
  await request(incomplete + "/irn", "POST", {}, 409);

  await login("main");
  await request(b2b + "/irn/cancel", "POST", { reason: "Sandbox cancellation" }, 400);
  await request(b2b + "/ewb/cancel", "POST", { reason: "Sandbox cancellation" });
  const { bill: canceled } = await request(b2b + "/irn/cancel", "POST", { reason: "Sandbox cancellation" });
  assert.equal(canceled.irnStatus, "CNL");

  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const stored = db.prepare("SELECT value FROM settings WHERE key='gst'").get();
    assert.match(JSON.parse(stored.value).nicPassword, /^enc:v1:/);
    const calls = db.prepare("SELECT endpoint, request, response FROM api_log WHERE mode='nic-sandbox' AND status='success'").all();
    assert.ok(calls.some(call => call.endpoint.endsWith("/eiewb/v1.03/ewaybill")));
    assert.ok(calls.some(call => call.endpoint.endsWith("/ewaybillapi/v1.03/ewayapi") && JSON.parse(call.request).toGstin === "URP"));
    assert.doesNotMatch(JSON.stringify(calls), /local-nic-(secret|session|password)/);
  } finally { db.close(); }
});
