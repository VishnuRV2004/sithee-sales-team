import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

test("saved drafts: full edits, undo/redo, reopen, soft deletion, restore and document locks", async t => {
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
  const item = { description: "History test noodles", hsn: "19023090", unit: "PCS", qty: 10, rate: 20, gstRate: 12 };
  try {
    await start(); await login("prep");
    const seeded = (await request("/api/bills?status=preparing")).bills;
    assert.ok(seeded.some(b => b.id === "TXN-1044" && b.createdRole === "l2" && b.canDelete), "Seeded drafts must be visible before the first restart");
    const customers = (await request("/api/customers")).customers;
    bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [item] }, 201)).bill;
    const original = structuredClone(bill);
    await t.test("a saved draft is discoverable and survives restart", async () => {
      assert.ok((await request("/api/bills?status=preparing")).bills.some(b => b.id === bill.id));
      await stop(); await start(); await login("prep");
      bill = (await request(`/api/bills/${bill.id}`)).bill; assert.equal(bill.total, 224);
    });
    await t.test("customer, products, price, quantity, tax, discount and payment edits are reversible", async () => {
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { customerId: customers[1].id, items: [{ ...item, qty: 20, rate: 25, gstRate: 5 }, { ...item, description: "Added product", qty: 2 }], discount: 25 })).bill;
      const edited = structuredClone(bill);
      assert.equal(bill.customerId, customers[1].id); assert.equal(bill.items.length, 2); assert.equal(bill.items[0].rate, 25); assert.equal(bill.discount, 25);
      await change("undo"); assert.deepEqual(bill.items, original.items); assert.equal(bill.customerId, original.customerId); assert.equal(bill.total, original.total);
      await change("redo"); assert.deepEqual(bill.items, edited.items); assert.equal(bill.total, edited.total);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit", parts: [{ method: "upi", amount: 100 }, { method: "credit", amount: bill.total - 100 }] })).bill;
      assert.equal(bill.paymentPlan.parts[0].method, "upi");
      await change("undo"); assert.equal(bill.paymentPlan, null);
      await change("redo"); assert.equal(bill.paymentPlan.parts[0].amount, 100);
      await request(`/api/bills/${bill.id}/undo`, "POST", { expectedUpdatedAt: original.updatedAt }, 409);
    });
    await t.test("a new edit after undo retains the old branch without redoing it", async () => {
      await change("undo");
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { items: [item], discount: 0 })).bill;
      assert.equal(bill.canRedo, false); assert.equal(bill.items.length, 1);
      const versions = (await request(`/api/bills/${bill.id}/versions`)).versions;
      assert.ok(versions.some(v => v.supersededAt)); assert.ok(versions.some(v => v.before.items !== v.after.items));
    });
    await t.test("completed bills without active documents reopen and count once after reapproval", async () => {
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "card" })).bill;
      await change("approve"); await change("post"); assert.equal(bill.status, "posted");
      await change("reopen"); assert.equal(bill.status, "preparing"); assert.equal(bill.paymentPlan.needsReview, true); assert.equal(bill.canUndo, false);
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { items: [{ ...item, qty: 15 }], discount: 10 })).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "cash", cashReceived: 400 })).bill;
      await change("approve"); await change("post"); assert.equal(bill.status, "posted");
      const rows = (await request("/api/bills")).bills.filter(b => b.id === bill.id); assert.equal(rows.length, 1);
      assert.equal(bill.originalBill.total, original.total);
    });
    await t.test("deleted bills disappear from active totals, retain a record and can be restored", async () => {
      await change("delete", { reason: "Duplicate sale entered by mistake" });
      assert.ok(bill.deletedAt); assert.equal(bill.deletedBy, "prep");
      assert.ok(!(await request("/api/bills")).bills.some(b => b.id === bill.id));
      assert.ok((await request("/api/bills?deleted=1")).bills.some(b => b.id === bill.id));
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi" }, 410);
      await login("main"); const deletedTotal = (await request("/api/owner/summary")).summary.invoiceTotal;
      await request(`/api/bills/${bill.id}/restore`, "POST", { expectedUpdatedAt: bill.updatedAt }, 403);
      await login("prep"); await change("restore"); assert.equal(bill.deletedAt, null); assert.equal(bill.status, "posted");
      await login("main"); assert.equal((await request("/api/owner/summary")).summary.invoiceTotal, deletedTotal + bill.total);
      await login("prep");
      assert.ok((await request(`/api/bills/${bill.id}`)).history.some(h => h.action.includes("Deleted bill restored")));
    });
    await t.test("history reconciles tracked stock and paid-now accounts across edit, delete and restore", async () => {
      await login("main");
      const product = (await request("/api/inventory/products", "POST", { name: "History tracked product", hsn: "19023090", unit: "PCS", rate: 20, gst_rate: 12 }, 201)).product;
      await request(`/api/inventory/${product.id}/adjust`, "POST", { quantity: 100, unitCost: 10, reason: "Opening physical count", mode: "opening" }, 201);
      const stock = async () => (await request("/api/inventory")).products.find(p => p.id === product.id).quantity;
      await login("prep");
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [{ ...item, productId: product.id }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit", parts: [{ method: "cash", amount: 100 }, { method: "credit", amount: 124 }] })).bill;
      await change("approve"); await change("post"); assert.equal(await stock(), 90);
      await login("main");
      let account = (await request("/api/accounts")).documents.find(d => d.id === bill.id);
      assert.equal(account.paid, 100); assert.equal(account.outstanding, 124);
      await login("prep"); await change("reopen"); assert.equal(await stock(), 100);
      bill = (await request(`/api/bills/${bill.id}`, "PUT", { items: [{ ...item, productId: product.id, description: "Edited tracked product label", qty: 15 }] })).bill;
      assert.equal(bill.items[0].productId, product.id);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi" })).bill;
      await change("approve"); await change("post"); assert.equal(await stock(), 85);
      await login("main");
      account = (await request("/api/accounts")).documents.find(d => d.id === bill.id);
      assert.equal(account.paid, 336); assert.equal(account.outstanding, 0);
      const statement = await request(`/api/accounts/statement?id=${customers[0].id}`);
      assert.ok(statement.entries.some(e => e.documentId === bill.id && e.description === "Confirmed billing payment" && e.settlement === 336));
      await login("prep"); await change("delete", { reason: "Reversible duplicate entry test" }); assert.equal(await stock(), 100);
      await login("main"); assert.ok(!(await request("/api/accounts")).documents.some(d => d.id === bill.id));
      await request(`/api/inventory/${product.id}/adjust`, "POST", { quantity: 99, reason: "Other goods dispatched", mode: "remove" }, 201);
      await login("prep");
      await request(`/api/bills/${bill.id}/restore`, "POST", { expectedUpdatedAt: bill.updatedAt }, 409);
      assert.ok((await request(`/api/bills/${bill.id}`)).bill.deletedAt); assert.equal(await stock(), 1);
      await login("main"); await request(`/api/inventory/${product.id}/adjust`, "POST", { quantity: 99, unitCost: 10, reason: "Goods received again", mode: "add" }, 201);
      await login("prep"); await change("restore"); assert.equal(await stock(), 85);
      await change("delete", { reason: "Second reversible cycle" }); assert.equal(await stock(), 100);
      await change("restore"); assert.equal(await stock(), 85);
    });
    await t.test("later account receipts prevent overwriting the sale they settle", async () => {
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [item] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await change("approve"); await change("post");
      await login("main");
      await request(`/api/accounts/receipts/${bill.id}`, "POST", { amount: 5, reference: "History later receipt", receiptDate: bill.invoiceDate }, 201);
      await login("prep");
      bill = (await request(`/api/bills/${bill.id}`)).bill;
      assert.match(bill.editBlockedReason, /account receipts/);
      await request(`/api/bills/${bill.id}/reopen`, "POST", { expectedUpdatedAt: bill.updatedAt }, 400);
      await request(`/api/bills/${bill.id}/delete`, "POST", { expectedUpdatedAt: bill.updatedAt, reason: "Attempted settlement removal" }, 400);
    });
    await t.test("restoring a legacy untracked sale does not invent a stock movement", async () => {
      await login("main");
      const product = (await request("/api/inventory/products", "POST", { name: "History initially untracked", hsn: "19023090", unit: "PCS", rate: 20, gst_rate: 12 }, 201)).product;
      await login("prep");
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [{ ...item, productId: product.id }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await change("approve"); await change("post");
      await login("main");
      await request(`/api/inventory/${product.id}/adjust`, "POST", { quantity: 100, unitCost: 10, reason: "Tracking started after sale", mode: "opening" }, 201);
      await login("prep"); await change("delete", { reason: "Legacy duplicate recorded" }); await change("restore");
      assert.equal((await request("/api/inventory")).products.find(p => p.id === product.id).quantity, 100);
    });
    await t.test("Login 2 adds approved and regenerated sales directly to Login 1 totals without review or duplicates", async () => {
      await login("main");
      const baseline = (await request("/api/owner/summary")).summary;
      const awaiting = (await request("/api/bills?status=awaiting")).bills.map(b => b.id);
      const mainBill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [item] }, 201)).bill;
      await login("prep");
      await request(`/api/bills/${mainBill.id}/add-to-sales`, "POST", {}, 403);
      for (const existingApproval of [false, true]) {
        bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [item] }, 201)).bill;
        await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
        bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
        if (existingApproval) await change("approve");
        await change("add-to-sales");
        assert.equal(bill.status, "posted"); assert.equal(bill.reviewedBy, "prep");
        const firstPost = bill.postedAt;
        await change("add-to-sales"); assert.equal(bill.postedAt, firstPost);
        const audit = (await request(`/api/bills/${bill.id}`)).history;
        assert.equal(audit.filter(h => h.action.startsWith("Sale posted")).length, 1);
        assert.ok(!audit.some(h => h.action.includes("submitted for review")));
      }
      const addedTotal = 2 * bill.total;
      await login("main");
      const summary = (await request("/api/owner/summary")).summary;
      assert.equal(summary.postedCount, baseline.postedCount + 2);
      assert.equal(summary.invoiceTotal, baseline.invoiceTotal + addedTotal);
      assert.equal((await request("/api/bills?status=posted")).bills.filter(b => b.id === bill.id).length, 1);
      assert.deepEqual((await request("/api/bills?status=awaiting")).bills.map(b => b.id), awaiting);
      await login("prep");
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [{ ...item, qty: 1000, rate: 150 }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      const { preview } = await request(`/api/bills/${bill.id}/regeneration/preview`, "POST", { targetTotal: 90000 });
      bill = (await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { targetTotal: 90000, expectedUpdatedAt: preview.expectedUpdatedAt, reason: "Agreed volume discount", reviewer: "Supervisor" })).bill;
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await change("add-to-sales");
      assert.equal(bill.originalBill.total, 168000); assert.equal(bill.total, 90000);
      await login("main");
      assert.equal((await request("/api/owner/summary")).summary.invoiceTotal, summary.invoiceTotal + 90000);
      await login("prep");
    });
    await t.test("adding to shared sales still requires applicable e-way documents", async () => {
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [{ ...item, qty: 10000 }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await request(`/api/bills/${bill.id}/add-to-sales`, "POST", {}, 400);
      bill = (await request(`/api/bills/${bill.id}`)).bill;
      assert.equal(bill.status, "approved"); assert.equal(bill.postedAt, null);
      await change("ewb", { transporter: { name: "Shared sales transport", vehicle: "TN01AB1234", distance: 15, mode: "1" } });
      await change("add-to-sales"); assert.equal(bill.status, "posted");
    });
    await t.test("active e-way details cannot be overwritten or deleted", async () => {
      bill = (await request("/api/bills", "POST", { customerId: customers[0].id, items: [{ ...item, qty: 10000 }] }, 201)).bill;
      bill = (await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit" })).bill;
      await change("approve"); await change("ewb", { transporter: { name: "History transport", vehicle: "TN01AB1234", distance: 15, mode: "1" } });
      assert.equal(bill.canReopen, false); assert.equal(bill.canDelete, false);
      await request(`/api/bills/${bill.id}/reopen`, "POST", { expectedUpdatedAt: bill.updatedAt }, 400);
      await request(`/api/bills/${bill.id}/delete`, "POST", { expectedUpdatedAt: bill.updatedAt, reason: "Test duplicate" }, 400);
      await change("ewb/cancel", { reason: "Incorrect bill requires correction" });
      await change("reopen"); assert.equal(bill.status, "preparing"); assert.equal(bill.ewbStatus, "CNL");
      assert.ok(bill.ewbNo); assert.ok((await request(`/api/bills/${bill.id}/versions`)).versions.length);
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
