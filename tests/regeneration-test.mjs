import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";

test("regeneration: preview, source retention, discard, permissions, persistence and posting", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sithee-regeneration-"));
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
    server.stdout.on("data", chunk => { output += chunk; });
    server.stderr.on("data", chunk => { output += chunk; });
    for (let i = 0; i < 100; i++) {
      try { await request("/api/health"); return; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    throw new Error(output);
  };
  const stop = async () => { if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; } };
  const login = username => request("/api/auth/login", "POST", { username, password: `${username}123` });
  let customerId;
  const create = async (items, discount = 0) => (await request("/api/bills", "POST", { customerId, items, discount })).bill;
  const line = (gstRate = 12, rate = 150) => ({ description: `Test item ${gstRate}`, hsn: "19023090", qty: 1000, rate, gstRate, unit: "PCS" });
  const preview = (bill, targetTotal) => request(`/api/bills/${bill.id}/regeneration/preview`, "POST", { targetTotal });
  const acceptBody = p => ({ targetTotal: p.targetTotal, expectedUpdatedAt: p.expectedUpdatedAt, reason: "Volume discount agreed with buyer, PO-42", reviewer: "Preparation Supervisor" });
  try {
    await start(); await login("prep");
    customerId = (await request("/api/meta")).customers.find(c => c.gstin).id;
    let bill;
    await t.test("only Login 2 originals above 114000 qualify", async () => {
      const boundary = await create([line(0, 114)]);
      assert.equal(boundary.total, 114000); assert.equal(boundary.canRegenerate, false);
      await request(`/api/bills/${boundary.id}/regeneration/preview`, "POST", { targetTotal: 100000 }, 400);
      const below = await create([line(12, 100)]);
      assert.equal(below.canRegenerate, false);
      await login("main"); const mainBill = await create([line()]);
      assert.equal(mainBill.canRegenerate, false);
      await request(`/api/bills/${mainBill.id}/regeneration/preview`, "POST", { targetTotal: 100000 }, 403);
      await login("owner");
      await request(`/api/bills/${mainBill.id}/regeneration/preview`, "POST", { targetTotal: 100000 }, 403);
      await login("prep");
      await request(`/api/bills/${mainBill.id}/regeneration/preview`, "POST", { targetTotal: 100000 }, 400);
      bill = await create([line()]); assert.equal(bill.canRegenerate, true);
    });
    await t.test("targets validated and previews do not change the database", async () => {
      for (const targetTotal of [null, 0, -5, 99.5, bill.total, bill.total + 1]) {
        await request(`/api/bills/${bill.id}/regeneration/preview`, "POST", { targetTotal }, 400);
      }
      const { preview: p } = await preview(bill, 100000);
      assert.equal(p.proposed.total, 100000); assert.ok(p.proposed.discount > 0);
      assert.equal(p.proposed.items[0].qty, bill.items[0].qty);
      assert.equal(p.proposed.items[0].rate, bill.items[0].rate);
      assert.equal(p.proposed.items[0].gstRate, 12);
      assert.equal((await request(`/api/bills/${bill.id}`)).bill.total, bill.total);
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), reason: "" }, 400);
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), reviewer: "" }, 400);
      await request(`/api/bills/${bill.id}`, "PUT", { notes: "Changed after preview" });
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", acceptBody(p), 409);
    });
    await t.test("accept persists snapshots and survives restart", async () => {
      const { preview: p } = await preview(bill, 100000);
      const result = await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", acceptBody(p));
      assert.equal(result.bill.total, 100000); assert.equal(result.bill.status, "preparing");
      assert.equal(result.bill.originalBill.total, bill.total);
      assert.equal(result.bill.sourceValue, bill.sourceValue);
      assert.equal(result.bill.regenerations.length, 1);
      assert.equal(result.bill.regenerations[0].before.total, bill.total);
      assert.equal(result.bill.assessment.einvRequired, true);
      assert.equal(result.bill.assessment.ewbRequired, true);
      await request(`/api/bills/${bill.id}`, "PUT", { discount: 100 }, 400);
      await request(`/api/bills/${bill.id}/ai-apply`, "POST", { reason: "Overwrite", reviewer: "Tester" }, 400);
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", acceptBody(p), 400);
      await stop(); await start();
      const saved = (await request(`/api/bills/${bill.id}`)).bill;
      assert.equal(saved.total, 100000); assert.equal(saved.originalBill.total, bill.total);
      assert.equal(saved.regenerations[0].reason, acceptBody(p).reason);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(db.prepare("SELECT COUNT(*) c FROM bill_regenerations WHERE bill_id=?").get(bill.id).c, 1);
      db.close();
    });
    await t.test("discard restores original values and retains the revision history", async () => {
      await login("main");
      await request(`/api/bills/${bill.id}/regeneration/discard`, "POST", {}, 403);
      await login("prep");
      const restored = (await request(`/api/bills/${bill.id}/regeneration/discard`, "POST", {})).bill;
      assert.equal(restored.total, bill.total); assert.equal(restored.discount, bill.discount);
      assert.deepEqual(restored.items, bill.items); assert.equal(restored.activeRegenerationId, null);
      assert.ok(restored.regenerations[0].discarded_at); assert.equal(restored.canRegenerate, true);
    });
    await t.test("mixed rates and prior discounts reach the chosen tax-inclusive amount", async () => {
      const mixed = await create([line(12, 100), line(18, 100)], 3500);
      for (const target of [150000, 99999, 1]) {
        const { preview: p } = await preview(mixed, target);
        assert.equal(p.proposed.total, target);
        assert.deepEqual(p.proposed.items.map(i => i.gstRate), [12, 18]);
        assert.equal(p.proposed.discount, Number(p.proposed.discount.toFixed(2)));
      }
    });
    await t.test("accept and submit goes through Login 1 review and counts one posted sale", async () => {
      const { preview: p } = await preview(bill, 105000);
      const submitted = (await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), submit: true })).bill;
      assert.equal(submitted.status, "awaiting");
      await request(`/api/bills/${bill.id}/regeneration/discard`, "POST", {}, 400);
      await request(`/api/bills/${bill.id}/approve`, "POST", {}, 403);
      await login("main");
      const summaryBefore = (await request("/api/owner/summary")).summary;
      await request(`/api/bills/${bill.id}/approve`, "POST", { note: "Discount evidence checked" });
      await request(`/api/bills/${bill.id}/irn`, "POST", {});
      await request(`/api/bills/${bill.id}/ewb`, "POST", { transporter: { name: "Test transport", vehicle: "TN01AB1234", mode: "1", distance: 100 } });
      const posted = (await request(`/api/bills/${bill.id}/post`, "POST", {})).bill;
      assert.equal(posted.total, 105000); assert.equal(posted.status, "posted");
      const summaryAfter = (await request("/api/owner/summary")).summary;
      assert.equal(summaryAfter.postedCount, summaryBefore.postedCount + 1);
      assert.equal(summaryAfter.invoiceTotal, summaryBefore.invoiceTotal + 105000);
      assert.equal(summaryAfter.pipelineValue, summaryBefore.pipelineValue - bill.sourceValue);
      await request(`/api/bills/${bill.id}`, "PUT", { discount: 5 }, 400);
      await login("prep");
      await request(`/api/bills/${bill.id}/regeneration/preview`, "POST", { targetTotal: 90000 }, 400);
      const audit = await request(`/api/bills/${bill.id}/audit`);
      assert.ok(audit.history.some(h => h.action.includes("Regenerated draft discarded")));
      assert.ok(audit.history.some(h => h.action.includes("Regenerated draft accepted")));
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
