import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const cwd = new URL("../", import.meta.url);
const run = (env, args, input) => spawnSync(process.execPath, args, { cwd, env, input, encoding: "utf8", timeout: 6000, windowsHide: true });

async function fixture(t, mode) {
  const dir = await mkdtemp(join(tmpdir(), "sithee-production-"));
  const portServer = createServer();
  await new Promise(resolve => portServer.listen(0, "127.0.0.1", resolve));
  const port = portServer.address().port;
  await new Promise(resolve => portServer.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, NODE_ENV: mode, HOST: "127.0.0.1", PORT: String(port),
    SITHEE_DB: join(dir, "test.db"), SITHEE_MASTER_KEY_FILE: join(dir, "test.key")
  };
  let server, output = "", cookie = "";
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  return {
    env, base, stop,
    start: async () => {
      server = spawn(process.execPath, ["server.js"], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { output += chunk; });
      for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) break;
        try { if ((await fetch(base + "/api/health")).ok) return; } catch { /* Server still starting. */ }
        await delay(40);
      }
      throw new Error(output);
    },
    request: async (path, method = "GET", body, expected = 200) => {
      const res = await fetch(base + path, {
        method, headers: { cookie, "content-type": "application/json" }, body: body && JSON.stringify(body)
      });
      const data = await res.json();
      assert.equal(res.status, expected, JSON.stringify(data));
      return data;
    },
    login: async (username, password) => {
      const res = await fetch(base + "/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password })
      });
      assert.equal(res.status, 200, await res.text());
      const cookies = res.headers.getSetCookie();
      cookie = cookies.map(item => item.split(";")[0]).join("; ");
      return { cookie, cookies };
    }
  };
}

test("production requires a provisioned database and keeps the simulator out of live billing", async t => {
  const app = await fixture(t, "production");
  const missing = run({ ...app.env, SITHEE_DB: "" }, ["server.js"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Set SITHEE_DB/);
  const empty = run(app.env, ["server.js"]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Create a Main records account/);

  const password = randomBytes(18).toString("base64url");
  const initialized = run(app.env, ["scripts/init-production.cjs", "clerk", "Billing Clerk"], password + "\n");
  assert.equal(initialized.status, 0, initialized.stderr);
  const wrongMode = run({ ...app.env, NODE_ENV: "test" }, ["server.js"]);
  assert.equal(wrongMode.status, 1);
  assert.match(wrongMode.stderr, /Use NODE_ENV=production/);

  await app.start();
  const loginPage = await (await fetch(app.base)).text();
  assert.doesNotMatch(loginPage, /Demo accounts|prep123|33AABCS1429P1Z8/);
  const firstSession = await app.login("clerk", password);
  for (const cookie of firstSession.cookies) assert.match(cookie, /; Secure/);
  const nextPassword = randomBytes(18).toString("base64url");
  await app.login(" CLERK ", password);
  await app.request("/api/auth/password", "POST", { current: password, next: nextPassword });
  const revoked = await fetch(app.base + "/api/auth/me", { headers: { cookie: firstSession.cookie } });
  assert.equal(revoked.status, 401);
  await app.request("/api/auth/me");
  await app.request("/api/users", "POST", { username: "seller", name: "Bill Preparer", role: "l2", password: "shortpass" }, 400);
  const company = (await app.request("/api/settings")).settings.company;
  const buyer = (await app.request("/api/customers", "POST", {
    name: "Production readiness fixture", gstin: "33AAECS9999F1ZR",
    city: "Chennai", billing_address: "1 Demo Street", pin: 600001
  }, 201)).customer;
  const bill = (await app.request("/api/bills", "POST", { customerId: buyer.id,
    items: [{ description: "Test line", hsn: "19023090", qty: 2, rate: 10, gstRate: 12 }],
    paymentPlan: { method: "upi" } }, 201)).bill;
  await app.request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 409);
  await app.request("/api/settings/company", "PUT", company);
  await app.request("/api/settings/gst", "PUT", { mode: "gsp", gspGatewayUrl: "http://localhost:8000" }, 400);
  await app.request(`/api/bills/${bill.id}/approve`, "POST", {});
  const result = await app.request(`/api/bills/${bill.id}/irn`, "POST", {}, 409);
  assert.match(result.error, /Configure the production GST provider/);
  assert.equal((await app.request(`/api/bills/${bill.id}`)).bill.irn, null);
});

test("production startup rejects a sandbox database", async t => {
  const app = await fixture(t, "production");
  const seeded = run({ ...app.env, NODE_ENV: "test" }, ["-e", "require('./src/seed').seed()"]);
  assert.equal(seeded.status, 0, seeded.stderr);
  const start = run(app.env, ["server.js"]);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /contains sandbox records/);
});

test("GST generation allows one request and holds ambiguous failures for reconciliation", { timeout: 20000 }, async t => {
  const app = await fixture(t, "test");
  let calls = 0;
  let arrive, respond;
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Consume the request before replying. */ }
    calls++;
    arrive?.();
    await new Promise(resolve => { respond = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      resolve();
    }; });
  });
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  await app.start();
  await app.login("main", "main123");
  await app.request("/api/settings/gst", "PUT", {
    mode: "gsp", gspGatewayUrl: `http://127.0.0.1:${provider.address().port}`, gspToken: "test-provider-token"
  });
  await app.login("prep", "prep123");
  const buyer = (await app.request("/api/meta?scope=billing")).customers.find(customer => customer.gstin?.startsWith("33"));
  const createBill = async () => {
    const draft = (await app.request("/api/bills", "POST", { customerId: buyer.id,
      items: [{ description: "Test noodles", hsn: "19023090", qty: 2, rate: 100, gstRate: 12 }],
      paymentPlan: { method: "upi" } }, 201)).bill;
    await app.request(`/api/bills/${draft.id}/approve`, "POST", {});
    return `/api/bills/${draft.id}`;
  };
  const path = await createBill();
  let requestArrived = new Promise(resolve => { arrive = resolve; });
  const first = app.request(path + "/irn", "POST", {});
  await requestArrived;
  await app.request(path + "/irn", "POST", {}, 409);
  await app.request(path + "/add-to-sales", "POST", {}, 409);
  respond(200, { data: { Irn: "a".repeat(64), AckNo: "1234567890123", AckDt: "2026-12-29 12:30:00", SignedQRCode: "fixture-signed-qr" } });
  const issued = (await first).bill;
  assert.equal(issued.ackDt, "2026-12-29T07:00:00.000Z");
  assert.equal(calls, 1);
  assert.equal((await app.request(path + "/add-to-sales", "POST", {})).bill.status, "posted");

  const uncertain = await createBill();
  requestArrived = new Promise(resolve => { arrive = resolve; });
  const failed = app.request(uncertain + "/irn", "POST", {}, 502);
  await requestArrived;
  respond(503, { error: "Temporary provider failure" });
  assert.match((await failed).error, /Check e-invoice .* with the GST provider/);
  await app.stop();
  await app.start();
  await app.login("prep", "prep123");
  await app.request(uncertain + "/irn", "POST", {}, 409);
  assert.equal(calls, 2);
  const released = run(app.env, ["scripts/reconcile-gst.cjs", uncertain.split("/").at(-1), "main", "Provider case 123 confirmed no IRN issued"]);
  assert.equal(released.status, 0, released.stderr);
  requestArrived = new Promise(resolve => { arrive = resolve; });
  const retry = app.request(uncertain + "/irn", "POST", {}, 502);
  await requestArrived;
  respond(200, { data: {} });
  assert.match((await retry).error, /Check e-invoice .* with the GST provider/);
  assert.equal((await app.request(uncertain)).bill.irn, null);
});
