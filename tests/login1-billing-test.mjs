import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

test("Login 1 shared billing desk: B2B, B2C, documents, history and role boundaries", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sithee-history-"));
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  let server, cookie = "", output = "", bill;
  const request = async (path, method = "GET", body, expected = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.headers.has("set-cookie")) cookie = res.headers.get("set-cookie").split(";")[0];
    const data = await res.json(); assert.equal(res.status, expected, JSON.stringify(data)); return data;
  };
  const login = username => request("/api/auth/login", "POST", { username, password: username + "123" });
  const change = async (action, body = {}) => {
    bill = (await request(`/api/bills/${bill.id}/${action}`, "POST", { expectedUpdatedAt: bill.updatedAt, ...body })).bill; return bill;
  };
  const stop = async () => { if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; } };
  const start = async () => {
    server = spawn(process.execPath, ["server.js"], { cwd: new URL("../", import.meta.url), windowsHide: true, env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SITHEE_DB: join(dir, "test.db") }, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout.on("data", chunk => { output += chunk; }); server.stderr.on("data", chunk => { output += chunk; });
    for (let i = 0; i < 100; i++) { try { await request("/api/health"); return; } catch { await new Promise(resolve => setTimeout(resolve, 50)); } }
    throw new Error(output);
  };
  const item = { description: "Login 1 billing noodles", hsn: "19023090", unit: "PCS", qty: 10, rate: 20, gstRate: 12 };
  try {
    await start(); await login("main");
    const meta = await request("/api/meta");
    const registered = meta.customers.find(c => c.gstin), unregistered = meta.customers.find(c => !c.gstin);
    assert.ok(registered && unregistered);
    let originalMain;
    await t.test("Login 1 sees both customer types and directly approves its registered bill", async () => {
      bill = (await request("/api/bills", "POST", { customerId: registered.id, items: [item] }, 201)).bill;
      originalMain = bill.id;
      assert.equal(bill.assessment.einvRequired, true);
      await request(`/api/bills/${bill.id}/approve`, "POST", {}, 400);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi" })).bill;
      await change("approve"); assert.equal(bill.status, "approved"); assert.equal(bill.reviewedBy, "main");
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      await change("irn"); assert.ok(bill.irn); assert.equal(bill.irnActive, true);
      await change("add-to-sales"); assert.equal(bill.status, "posted");
      const postedAt = bill.postedAt; await change("add-to-sales"); assert.equal(bill.postedAt, postedAt);
      assert.ok((await request("/api/bills?status=posted")).bills.some(b => b.id === bill.id));
    });
    await t.test("Login 1 B2C bills cannot generate IRNs and can be added without IRNs", async () => {
      bill = (await request("/api/bills", "POST", { customerId: unregistered.id, items: [item] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await change("approve");
      assert.equal(bill.assessment.einvRequired, false);
      await request(`/api/bills/${bill.id}/irn`, "POST", {}, 400);
      await change("add-to-sales"); assert.equal(bill.irn, null); assert.equal(bill.status, "posted");
    });
    await t.test("Login 1 validates both required documents on larger registered sales", async () => {
      bill = (await request("/api/bills", "POST", { customerId: registered.id, items: [{ ...item, qty: 10000 }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "card" })).bill;
      await change("approve"); await change("irn");
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      await change("ewb", { transporter: { name: "Main billing transport", vehicle: "TN01AB1234", distance: 15, mode: "1" } });
      await change("add-to-sales"); assert.equal(bill.status, "posted");
    });
    await t.test("Login 1 drafts support all field changes, undo/redo and recoverable deletion", async () => {
      bill = (await request("/api/bills", "POST", { customerId: registered.id, items: [item] }, 201)).bill;
      const starting = structuredClone(bill);
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { customerId: unregistered.id, items: [{ ...item, qty: 20, rate: 30 }], discount: 10 })).bill;
      assert.equal(bill.assessment.einvRequired, false); assert.equal(bill.customerId, unregistered.id);
      await change("undo"); assert.equal(bill.customerId, registered.id); assert.equal(bill.total, starting.total);
      await change("redo"); assert.equal(bill.customerId, unregistered.id); assert.equal(bill.discount, 10);
      assert.ok((await request(`/api/bills/${bill.id}/versions`)).versions.length);
      await change("delete", { reason: "Draft created for billing test" }); assert.ok(bill.deletedAt);
      await change("restore"); assert.equal(bill.deletedAt, null);
    });
    await t.test("AI regeneration remains restricted to Login 2 and workspace ownership is enforced", async () => {
      for (const action of ["regeneration/preview", "regeneration/accept", "regeneration/discard", "ai-analyze", "ai-apply"]) await request(`/api/bills/${bill.id}/${action}`, "POST", {}, 403);
      await login("prep");
      assert.ok((await request("/api/customers")).customers.every(c => !c.gstin));
      await request(`/api/bills/${originalMain}/add-to-sales`, "POST", {}, 403);
      await request(`/api/bills/${bill.id}/versions`, "GET", undefined, 403);
      const l2 = (await request("/api/bills", "POST", { customerId: unregistered.id, items: [item] }, 201)).bill;
      await login("main");
      await request(`/api/bills/${l2.id}/reopen`, "POST", { expectedUpdatedAt: l2.updatedAt }, 403);
      await request(`/api/bills/${l2.id}/versions`, "GET", undefined, 403);
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
