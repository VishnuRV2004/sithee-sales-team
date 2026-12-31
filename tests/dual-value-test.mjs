import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

test("value split: analysis, guards, ledgers, collection and idempotent push", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sithee-dual-"));
  const dbPath = join(dir, "test.db");
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  let server, cookie = "", output = "";
  const request = async (path, method = "GET", body, expected) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, JSON.stringify(data));
    else assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  const start = async () => {
    server = spawn(process.execPath, ["server.js"], {
      cwd: new URL("../", import.meta.url), windowsHide: true,
      env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", SITHEE_DB: dbPath }, stdio: ["ignore", "pipe", "pipe"]
    });
    server.stdout.on("data", c => { output += c; });
    server.stderr.on("data", c => { output += c; });
    for (let i = 0; i < 100; i++) {
      try { await request("/api/health"); return; } catch { await new Promise(r => setTimeout(r, 50)); }
    }
    throw new Error(output);
  };
  const stop = async () => { if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; } };
  const login = u => request("/api/auth/login", "POST", { username: u, password: `${u}123` });
  const line = () => ({ description: "Test noodles 18", hsn: "19023090", qty: 1000, rate: 100, gstRate: 18, unit: "PCS" });
  const create = async () => (await request("/api/bills", "POST", { customerId, items: [line()] })).bill;
  let customerId;
  try {
    await start(); await login("main");
    const customers = (await request("/api/meta")).customers;
    await login("prep");
    customerId = customers.find(c => !c.gstin && c.state_code === "33").id;

    let bill;
    await t.test("analysis stays below the threshold and the preview is exact", async () => {
      bill = await create();
      assert.equal(bill.total, 118000);
      const { analysis: a } = await request(`/api/bills/${bill.id}/dual/analyze`, "POST", {});
      assert.ok(a.suggestedTarget < 100000);
      assert.equal(a.threshold.limit, 100000);
      assert.equal(a.headroom, 18000);
      await request(`/api/bills/${bill.id}/dual/preview`, "POST", { targetTotal: 120000 }, 400);
      const { preview: p } = await request(`/api/bills/${bill.id}/dual/preview`, "POST", { targetTotal: 80000 });
      assert.equal(p.targetTotal, 80000);
      assert.equal(p.proposed.items[0].qty, 1000);
      assert.equal(p.proposed.items[0].gstRate, 18);
      assert.equal((await request(`/api/bills/${bill.id}`)).bill.total, 118000);
    });

    await t.test("apply keeps quantities and splits the value across both ledgers", async () => {
      const p = (await request(`/api/bills/${bill.id}/dual/preview`, "POST", { targetTotal: 80000 })).preview;
      const { bill: split } = await request(`/api/bills/${bill.id}/dual/apply`, "POST", {
        targetTotal: 80000, expectedUpdatedAt: p.expectedUpdatedAt,
        reason: "Shown below the e-way threshold", reviewer: "Preparation Supervisor"
      });
      assert.equal(split.total, 80000);
      assert.equal(split.dual.actualTotal, 118000);
      assert.equal(split.dual.state, "applied");
      assert.equal(split.items.reduce((s, i) => s + i.qty, 0), 1000);
      assert.equal(split.assessment.ewbRequired, false);
      const { bill: reloaded } = await request(`/api/bills/${bill.id}`);
      assert.equal(reloaded.items[0].hsn, "19023090");
    });

    await t.test("push is idempotent, posts once and keeps the split", async () => {
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" });
      const first = await request(`/api/bills/${bill.id}/dual/push`, "POST", {});
      assert.equal(first.bill.status, "posted");
      assert.equal(first.bill.dualState, "pushed");
      assert.ok(first.bill.invoiceNo);
      const second = await request(`/api/bills/${bill.id}/dual/push`, "POST", {});
      assert.equal(second.alreadyPushed, true);
      assert.equal(second.bill.invoiceNo, first.bill.invoiceNo);
      const { history } = await request(`/api/bills/${bill.id}/audit`);
      assert.equal(history.filter(h => h.action.startsWith("Sale posted")).length, 1);
    });

    await t.test("both ledgers report their own value and one receipt settles both", async () => {
      const actual = (await request("/api/credit-accounts")).data;
      assert.equal(actual.documents.find(d => d.id === bill.id).outstanding, 118000);
      await login("main");
      assert.equal((await request("/api/credit-accounts")).data.documents.find(d => d.id === bill.id).outstanding, 80000);
      await request(`/api/bills/${bill.id}/receipt`, "POST", { amount: 40000, reference: "RCPT dual part", ledger: "actual" });
      assert.equal((await request("/api/credit-accounts")).data.documents.find(d => d.id === bill.id).outstanding, 40000);
      await login("prep");
      assert.equal((await request("/api/credit-accounts")).data.documents.find(d => d.id === bill.id).outstanding, 78000);
      await request(`/api/bills/${bill.id}/receipt`, "POST", { amount: 78000, reference: "RCPT dual close", ledger: "actual" });
      assert.equal((await request("/api/credit-accounts")).data.documents.find(d => d.id === bill.id).outstanding, 0);
      await request(`/api/bills/${bill.id}/receipt`, "POST", { amount: 1, reference: "RCPT over", ledger: "actual" }, 400);
    });

    await t.test("guards: registered buyers, revert after push, missing split", async () => {
      await login("main");
      const registered = (await request("/api/bills", "POST", { customerId: customers.find(c => c.gstin).id, items: [line()] })).bill;
      await request(`/api/bills/${registered.id}/dual/analyze`, "POST", {}, 400);
      await login("prep");
      await request(`/api/bills/${bill.id}/dual/revert`, "POST", {}, 400);
      const draft = await create();
      await request(`/api/bills/${draft.id}/dual/push`, "POST", {}, 400);
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
