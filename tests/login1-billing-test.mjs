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
    await t.test("Login 1 history reopens a completed bill for full edits and reposts it exactly once", async () => {
      const postedId = bill.id, invoiceNo = bill.invoiceNo;
      const postedCount = (await request("/api/bills?status=posted")).bills.length;
      const otherCustomer = meta.customers.find(c => !c.gstin && c.id !== unregistered.id);
      assert.ok(otherCustomer); assert.equal(bill.canReopen, true);
      await change("reopen"); assert.equal(bill.status, "preparing"); assert.equal(bill.paymentPlan.needsReview, true);
      assert.equal((await request("/api/bills?status=posted")).bills.length, postedCount - 1);
      const extra = { ...item, description: "Additional history product", qty: 2, rate: 15 };
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { expectedUpdatedAt: bill.updatedAt, customerId: otherCustomer.id, items: [{ ...item, qty: 3, rate: 25 }, extra], discount: 5, invoiceDate: bill.invoiceDate })).bill;
      assert.equal(bill.customerId, otherCustomer.id); assert.equal(bill.items.length, 2); assert.equal(bill.discount, 5);
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { expectedUpdatedAt: bill.updatedAt, items: [{ ...extra, qty: 4, rate: 30 }], discount: 10 })).bill;
      assert.equal(bill.items.length, 1); assert.equal(bill.items[0].qty, 4); assert.equal(bill.items[0].rate, 30);
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "split", parts: [{ method: "cash", amount: 20 }, { method: "upi", amount: bill.total - 20 }], cashReceived: 50 })).bill;
      await change("add-to-sales"); assert.equal(bill.status, "posted"); assert.equal(bill.id, postedId); assert.equal(bill.invoiceNo, invoiceNo);
      assert.equal(bill.paymentPlan.method, "split"); assert.equal(bill.paymentPlan.needsReview, false);
      const posted = (await request("/api/bills?status=posted")).bills;
      assert.equal(posted.length, postedCount); assert.equal(posted.filter(b => b.id === postedId).length, 1);
      const versions = (await request(`/api/bills/${postedId}/versions`)).versions;
      assert.ok(versions.some(v => v.before.status === "posted" && v.after.status === "preparing"));
      assert.ok(versions.some(v => JSON.parse(v.before.items).length === 2 && JSON.parse(v.after.items).length === 1));
    });
    await t.test("Login 1 history preserves the issued-document editing lock", async () => {
      const issued = (await request(`/api/bills/${originalMain}`)).bill;
      assert.equal(issued.canReopen, false); assert.match(issued.editBlockedReason, /IRN/);
      await request(`/api/bills/${originalMain}/reopen`, "POST", { expectedUpdatedAt: issued.updatedAt }, 400);
      assert.equal((await request(`/api/bills/${originalMain}`)).bill.status, "posted");
    });
    await t.test("Login 1 validates both required documents on larger registered sales", async () => {
      bill = (await request("/api/bills", "POST", { customerId: registered.id, items: [{ ...item, qty: 10000 }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "card" })).bill;
      await change("approve"); await change("irn");
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      await change("ewb", { transporter: { name: "Main billing transport", vehicle: "TN01AB1234", distance: 15, mode: "1" } });
      assert.equal(bill.ewbPayload.docNo, bill.invoiceNo);
      assert.equal(bill.ewbPayload.totInvValue, bill.total);
      assert.equal(bill.ewbSimulated, true);
      const qrPath = `http://127.0.0.1:${port}/api/bills/${bill.id}/eway-qr.svg`;
      assert.equal((await fetch(qrPath)).status, 401);
      const qr = await fetch(qrPath, { headers: { cookie } });
      assert.equal(qr.status, 200); assert.match(qr.headers.get("content-type"), /image\/svg\+xml/);
      assert.match(await qr.text(), /E-way bill details/);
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
    await t.test("both workspaces reserve unique custom numbers and Login 2 corrections replace the posted amount", async () => {
      const localCustomer = meta.customers.find(c => !c.gstin && c.state_code === meta.company.stateCode);
      assert.ok(localCustomer);
      const input = { customerId: localCustomer.id, items: [{ ...item, qty: 1, rate: 86000, gstRate: 0 }] };
      const mainDraft = (await request("/api/bills", "POST", { ...input, draftInvoiceNo: "Main/QA-001" }, 201)).bill;
      assert.equal(mainDraft.draftInvoiceNo, "Main/QA-001");
      assert.equal(mainDraft.invoiceNo, null);
      await login("prep");
      await request("/api/bills", "POST", { ...input, draftInvoiceNo: "main/qa-001" }, 409);
      await request("/api/bills", "POST", { ...input, draftInvoiceNo: "Bad number" }, 400);
      bill = (await request("/api/bills", "POST", { ...input, draftInvoiceNo: "Prep/QA-001" }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { draftInvoiceNo: "Prep/QA-002" })).bill;
      await change("undo"); assert.equal(bill.draftInvoiceNo, "Prep/QA-001");
      await change("redo"); assert.equal(bill.draftInvoiceNo, "Prep/QA-002");
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi" })).bill;
      await change("add-to-sales");
      const saleId = bill.id;
      assert.equal(bill.invoiceNo, "Prep/QA-002"); assert.equal(bill.total, 86000);
      assert.equal(bill.draftInvoiceNo, null);
      await change("reopen");
      await request(`/api/bills/${bill.id}`, "PUT", { draftInvoiceNo: "Prep/QA-003" }, 400);
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { items: [{ ...input.items[0], rate: 90000 }] })).bill;
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi" })).bill;
      await change("add-to-sales");
      await login("main");
      const posted = (await request("/api/bills?status=posted&q=Prep%2FQA-002")).bills;
      assert.deepEqual(posted.map(b => [b.id, b.invoiceNo, b.total]), [[saleId, "Prep/QA-002", 90000]]);
      await request("/api/bills", "POST", { ...input, draftInvoiceNo: "PREP/qa-002" }, 409);
      bill = (await request(`/api/bills/${mainDraft.id}/payment`, "PUT", { method: "upi" })).bill;
      await change("add-to-sales");
      assert.equal(bill.invoiceNo, "Main/QA-001");
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
