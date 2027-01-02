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
    await start(); await login("main");
    const customers = (await request("/api/meta")).customers;
    await login("prep");
    assert.ok((await request("/api/meta")).customers.every(c => !c.gstin && !c.is_registered));
    assert.ok((await request("/api/customers")).customers.every(c => !c.gstin && !c.is_registered));
    customerId = customers.find(c => !c.gstin).id;
    let bill;
    await t.test("Prep can regenerate a GST draft at one invoice value and issue the required documents", async () => {
      const gstBuyer = customers.find(c => c.gstin?.startsWith("33"));
      const draft = (await request("/api/bills", "POST", { customerId: gstBuyer.id, items: [line()] })).bill;
      const path = `/api/bills/${draft.id}`;
      assert.equal(draft.canRegenerate, true);
      assert.equal(draft.assessment.einvRequired, true);
      assert.equal(draft.assessment.ewbRequired, true);
      await request(path + "/ai-analyze", "POST", {}, 403);
      const { preview: quoted } = await preview(draft, 110000);
      assert.ok(quoted.unitPrices[0].revised < quoted.unitPrices[0].original);
      const { bill: revised } = await request(path + "/regeneration/accept", "POST", { ...acceptBody(quoted), destination: "prep" });
      assert.equal(revised.customerGstin, gstBuyer.gstin);
      assert.equal(revised.items[0].gstRate, 12);
      assert.equal(revised.total, 110000);
      assert.equal(revised.dual, null);
      assert.equal(revised.canSplitValue, false);
      assert.equal(revised.assessment.einvRequired, true);
      assert.equal(revised.assessment.ewbRequired, true);
      assert.equal(revised.originalBill.total, draft.total);
      await login("main");
      await request(path, "GET", undefined, 404);
      await login("prep");
      await request(path + "/preparation-destination", "POST", { destination: "main", expectedUpdatedAt: revised.updatedAt });
      await login("main");
      assert.equal((await request(path)).bill.total, revised.total);
      await login("prep");
      await request(path + "/payment", "PUT", { method: "credit" });
      await request(path + "/approve", "POST", {});
      await request(path + "/regeneration/preview", "POST", { targetTotal: 100000 }, 400);
      await request(path + "/post", "POST", {}, 400);
      const { bill: issued } = await request(path + "/irn", "POST", {});
      assert.equal(issued.irnActive, true);
      assert.equal(issued.irnPayload.BuyerDtls.Gstin, gstBuyer.gstin);
      assert.equal(issued.irnPayload.ValDtls.TotInvVal, revised.total);
      await request(path + "/post", "POST", {}, 400);
    });
    await t.test("GST draft revisions preserve paid amounts and reject a target below the recorded payment", async () => {
      const gstBuyer = customers.find(c => c.gstin);
      const draft = (await request("/api/bills", "POST", { customerId: gstBuyer.id, items: [line()] })).bill;
      const path = `/api/bills/${draft.id}`;
      await request(path + "/payment", "PUT", { method: "upi" });
      const { error } = await request(path + "/regeneration/preview", "POST", { targetTotal: 110000 }, 400);
      assert.match(error, /recorded payment exceeds/);
      await request(path + "/payment", "PUT", {
        method: "split", parts: [{ method: "upi", amount: 30000 }, { method: "credit", amount: draft.total - 30000 }]
      });
      const { preview: quoted } = await preview(draft, 110000);
      const { bill: revised } = await request(path + "/regeneration/accept", "POST", acceptBody(quoted));
      assert.equal(revised.paymentPlan.parts[0].amount, 30000);
      assert.equal(revised.paymentPlan.creditAmount, 80000);
      assert.equal(revised.paymentPlan.needsReview, true);
      await request(path + "/approve", "POST", {}, 400);
      await request(path + "/payment", "PUT", {
        method: "split", parts: [{ method: "upi", amount: 50000 }, { method: "credit", amount: revised.total - 50000 }]
      });
      const { bill: restored } = await request(path + "/regeneration/discard", "POST", {});
      assert.equal(restored.total, draft.total);
      assert.equal(restored.paymentPlan.parts[0].amount, 50000);
      assert.equal(restored.paymentPlan.total, draft.total);
      assert.equal(restored.paymentPlan.needsReview, true);
    });
    await t.test("Prep cannot regenerate Main drafts or apply a stale preview after a GST customer change", async () => {
      const gstBuyer = customers.find(c => c.gstin);
      await login("main");
      const registered = (await request("/api/bills", "POST", { customerId: gstBuyer.id, items: [line()] })).bill;
      await login("prep");
      assert.equal(registered.canRegenerate, false);
      await request(`/api/bills/${registered.id}/approve`, "POST", {}, 403);
      await request(`/api/bills/${registered.id}/post`, "POST", {}, 403);
      const denied = await request(`/api/bills/${registered.id}/regeneration/preview`, "POST", { targetTotal: 100000 }, 400);
      assert.match(denied.error, /created in Bill preparation/);
      await request(`/api/bills/${registered.id}/regeneration/accept`, "POST", { targetTotal: 100000, expectedUpdatedAt: registered.updatedAt, reason: "Test reason", reviewer: "Test reviewer" }, 400);
      const converted = await create([line()]);
      const { preview: p } = await preview(converted, 100000);
      await login("main");
      await request(`/api/bills/${converted.id}`, "PUT", { customerId: customers.find(c => c.gstin).id });
      await login("prep");
      await request(`/api/bills/${converted.id}/regeneration/accept`, "POST", acceptBody(p), 409);
    });
    await t.test("Login 2 originals qualify at 100000 including GST, with the exact boundary included", async () => {
      const below = await create([{ ...line(0, 99999), qty: 1 }]);
      assert.equal(below.total, 99999); assert.equal(below.canRegenerate, false);
      const denied = await request(`/api/bills/${below.id}/regeneration/preview`, "POST", { targetTotal: 90000 }, 400);
      assert.match(denied.error, /₹1,00,000 or more/);
      for (const total of [100000, 100001, 114000]) {
        const eligible = await create([{ ...line(0, total), qty: 1 }]);
        assert.equal(eligible.total, total); assert.equal(eligible.canRegenerate, true);
        assert.equal(eligible.regenerationThreshold, 100000);
        const { preview: p } = await preview(eligible, 90000);
        assert.equal(p.proposed.total, 90000);
        if (total === 100000) {
          const { bill: revised } = await request(`/api/bills/${eligible.id}/regeneration/accept`, "POST", acceptBody(p));
          assert.equal(revised.total, 90000); assert.equal(revised.originalBill.total, 100000);
        }
      }
      const withGst = await create([line(12, 100)]);
      assert.equal(withGst.subtotal, 100000); assert.equal(withGst.total, 112000); assert.equal(withGst.canRegenerate, true);
      assert.equal((await preview(withGst, 90000)).preview.proposed.total, 90000);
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
      assert.equal(p.proposed.total, 100000);
      assert.ok(p.additionalDiscount > 0 && p.additionalDiscount < 12);
      assert.equal(p.proposed.items[0].qty, bill.items[0].qty);
      assert.equal(p.proposed.items[0].rate, 89.29);
      assert.deepEqual(p.unitPrices[0], {
        description: bill.items[0].description, inclusive: false, original: 150, revised: 89.29
      });
      assert.equal(p.proposed.items[0].gstRate, 12);
      assert.equal((await request(`/api/bills/${bill.id}`)).bill.total, bill.total);
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), reason: "" }, 400);
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), reviewer: "" }, 400);
      await request(`/api/bills/${bill.id}`, "PUT", { notes: "Changed after preview" });
      await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", acceptBody(p), 409);
    });
    await t.test("payment options persist, split totals are checked and credit stays linked to the customer", async () => {
      for (const method of ["cash", "card", "upi", "credit"]) {
        const result = await request(`/api/bills/${bill.id}/payment`, "PUT", { method, reference: "Test reference", ...(method === "cash" ? { cashReceived: bill.total + 500 } : {}) });
        assert.equal(result.bill.paymentPlan.method, method);
        assert.equal(result.bill.paymentPlan.total, bill.total);
        if (method === "cash") {
          assert.equal(result.bill.paymentPlan.cashChange, 500);
          assert.equal((await request(`/api/bills/${bill.id}`)).bill.paymentPlan.cashReceived, bill.total + 500);
        }
      }
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "cash", cashReceived: bill.total - 1 }, 400);
      const partialCredit = await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "credit", parts: [{ method: "upi", amount: 50000, reference: "UPI partial" }, { method: "credit", amount: bill.total - 50000 }] });
      assert.equal(partialCredit.bill.paymentPlan.creditAmount, bill.total - 50000);
      const storedCredit = (await request(`/api/bills/${bill.id}`)).bill.paymentPlan;
      assert.equal(storedCredit.method, "credit"); assert.equal(storedCredit.parts[0].reference, "UPI partial");
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "split", parts: [{ method: "cash", amount: 5 }] }, 400);
      const saved = await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "split", parts: [{ method: "cash", amount: 80000 }, { method: "credit", amount: 88000 }] });
      assert.equal(saved.bill.paymentPlan.creditAmount, 88000);
      await login("owner"); await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "cash" }, 403); await login("prep");
    });
    await t.test("a draft can be regenerated before payment, confirmed once and cleared without losing the revision", async () => {
      const draft = await create([line()]);
      assert.equal(draft.paymentPlan, null);
      const { preview: p } = await preview(draft, 105000);
      const revised = (await request(`/api/bills/${draft.id}/regeneration/accept`, "POST", acceptBody(p))).bill;
      assert.equal(revised.paymentPlan, null);
      const paymentPath = `/api/bills/${draft.id}/payment`;
      const confirmed = (await request(paymentPath, "PUT", { method: "upi", expectedUpdatedAt: revised.updatedAt })).bill;
      assert.equal(confirmed.paymentPlan.total, 105000);
      assert.equal(confirmed.paymentPlan.needsReview, false);
      const repeated = (await request(paymentPath, "PUT", { method: "upi", expectedUpdatedAt: confirmed.updatedAt })).bill;
      assert.equal(repeated.updatedAt, confirmed.updatedAt);
      await request(paymentPath, "PUT", { clear: true, expectedUpdatedAt: "stale" }, 409);
      await login("main");
      await request(paymentPath, "PUT", { clear: true, expectedUpdatedAt: confirmed.updatedAt }, 403);
      await login("prep");
      const cleared = (await request(paymentPath, "PUT", { clear: true, expectedUpdatedAt: confirmed.updatedAt })).bill;
      assert.equal(cleared.paymentPlan, null);
      assert.equal(cleared.activeRegenerationId, revised.activeRegenerationId);
      assert.deepEqual(cleared.items, revised.items);
      assert.equal(cleared.total, revised.total);
      await request(`/api/bills/${draft.id}/approve`, "POST", {}, 400);
      const { bill: reloaded, history } = await request(`/api/bills/${draft.id}`);
      assert.equal(reloaded.paymentPlan, null);
      assert.equal(history.filter(entry => entry.action === "Payment allocation saved").length, 1);
      assert.equal(history.filter(entry => entry.action === "Payment allocation cleared").length, 1);
    });
    await t.test("accept persists snapshots and survives restart", async () => {
      const { preview: p } = await preview(bill, 100000);
      const result = await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", acceptBody(p));
      assert.equal(result.bill.total, 100000); assert.equal(result.bill.status, "preparing");
      assert.equal(result.bill.originalBill.total, bill.total);
      assert.equal(result.bill.sourceValue, bill.sourceValue);
      assert.equal(result.bill.regenerations.length, 1);
      assert.equal(result.bill.regenerations[0].before.total, bill.total);
      assert.equal(result.bill.assessment.einvRequired, false);
      assert.equal(result.bill.assessment.ewbRequired, true);
      assert.equal(result.bill.paymentPlan.total, 100000);
      assert.equal(result.bill.paymentPlan.needsReview, false);
      const manualEdit = (await request(`/api/bills/${bill.id}`, "PUT", { discount: 100 })).bill;
      assert.equal(manualEdit.activeRegenerationId, null);
      const undone = (await request(`/api/bills/${bill.id}/undo`, "POST", { expectedUpdatedAt: manualEdit.updatedAt })).bill;
      assert.equal(undone.total, 100000); assert.equal(undone.activeRegenerationId, result.bill.activeRegenerationId);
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
    await t.test("a revised draft stays in preparation until shared and only becomes a sale when posted", async () => {
      const draft = await create([{ ...line(), description: "Private revised draft" }]);
      const path = `/api/bills/${draft.id}`;
      const { preview: p } = await preview(draft, 40000);
      await request(`${path}/regeneration/accept`, "POST", { ...acceptBody(p), destination: "unknown" }, 400);
      const { bill: kept } = await request(`${path}/regeneration/accept`, "POST", { ...acceptBody(p), destination: "prep" });
      assert.equal(kept.preparationOnly, true);
      assert.equal(kept.status, "preparing");
      assert.equal(kept.invoiceNo, null);
      await request(path, "PUT", { customerId: customers.find(c => c.gstin).id }, 400);
      assert.ok((await request("/api/bills?status=preparing")).bills.some(entry => entry.id === draft.id));
      const { bill: paid } = await request(`${path}/payment`, "PUT", { method: "upi" });
      for (const action of ["approve", "add-to-sales", "dual/push"]) {
        const result = await request(`${path}/${action}`, "POST", {}, 400);
        assert.match(result.error, /Share this draft with Main records/);
      }
      for (const username of ["main", "owner"]) {
        await login(username);
        assert.ok(!(await request("/api/bills")).bills.some(entry => entry.id === draft.id));
        await request(path, "GET", undefined, 404);
        await request(`/api/audit?bill=${draft.id}`, "GET", undefined, 404);
      }
      await login("prep");
      const destinationPath = `${path}/preparation-destination`;
      await request(destinationPath, "POST", { destination: "main", expectedUpdatedAt: "stale" }, 409);
      const { bill: shared } = await request(destinationPath, "POST", { destination: "main", expectedUpdatedAt: paid.updatedAt });
      assert.equal(shared.status, "preparing");
      assert.equal(shared.preparationOnly, false);
      await login("main");
      assert.equal((await request(path)).bill.total, 40000);
      assert.ok(!(await request("/api/bills?status=posted")).bills.some(entry => entry.id === draft.id));
      await login("prep");
      const { bill: returned } = await request(destinationPath, "POST", { destination: "prep", expectedUpdatedAt: shared.updatedAt });
      assert.equal(returned.preparationOnly, true);
      const { bill: sharedAgain } = await request(destinationPath, "POST", { destination: "main", expectedUpdatedAt: returned.updatedAt });
      const { bill: posted } = await request(`${path}/add-to-sales`, "POST", { expectedUpdatedAt: sharedAgain.updatedAt });
      assert.equal(posted.status, "posted");
      await login("main");
      assert.ok((await request("/api/bills?status=posted")).bills.some(entry => entry.id === draft.id && entry.total === 40000));
      await login("prep");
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
      const mixed = await create([line(12, 100), { ...line(18, 100), inclusiveRate: 118 }], 3500);
      for (const target of [150000, 99999, 1]) {
        const { preview: p } = await preview(mixed, target);
        assert.equal(p.proposed.total, target);
        assert.deepEqual(p.proposed.items.map(i => i.gstRate), [12, 18]);
        assert.deepEqual(p.proposed.items.map(i => [i.qty, i.hsn, i.unit]), mixed.items.map(i => [i.qty, i.hsn, i.unit]));
        assert.ok(p.proposed.items[0].rate < mixed.items[0].rate);
        assert.ok(p.proposed.items[1].inclusiveRate < 118);
        assert.equal(p.unitPrices[1].inclusive, true);
        assert.equal(p.proposed.items[1].inclusiveRate, Number(p.proposed.items[1].inclusiveRate.toFixed(2)));
        assert.equal(p.proposed.discount, Number(p.proposed.discount.toFixed(2)));
      }
    });
    await t.test("regeneration is approved and posted in Login 2 while retaining originals and counting one sale", async () => {
      const { preview: p } = await preview(bill, 105000);
      const submitted = (await request(`/api/bills/${bill.id}/regeneration/accept`, "POST", { ...acceptBody(p), submit: true })).bill;
      assert.equal(submitted.status, "preparing");
      await request(`/api/bills/${bill.id}/submit`, "POST", {}, 400);
  
      await request(`/api/bills/${bill.id}/irn`, "POST", {}, 400);
      await login("main");
      const summaryBefore = (await request("/api/owner/summary")).summary;
      await login("prep");
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "upi", reference: "Reviewed revised payment" });
      const approved = (await request(`/api/bills/${bill.id}/approve`, "POST", { note: "Discount evidence checked in Login 2" })).bill;
      assert.equal(approved.reviewedBy, "prep");
      await request(`/api/bills/${bill.id}/regeneration/discard`, "POST", {}, 400);
      await request(`/api/bills/${bill.id}/post`, "POST", {}, 400);
      await request(`/api/bills/${bill.id}/irn`, "POST", {}, 400);
      await request(`/api/bills/${bill.id}/ewb`, "POST", { transporter: { name: "Test transport", vehicle: "TN01AB1234", mode: "1", distance: 100 } });
      const posted = (await request(`/api/bills/${bill.id}/post`, "POST", {})).bill;
      assert.equal(posted.total, 105000); assert.equal(posted.status, "posted");
      assert.equal(posted.originalBill.total, bill.total);
      await login("main");
      const summaryAfter = (await request("/api/owner/summary")).summary;
      assert.equal(summaryAfter.postedCount, summaryBefore.postedCount + 1);
      assert.equal(summaryAfter.invoiceTotal, summaryBefore.invoiceTotal + 105000);
      assert.equal(summaryAfter.pipelineValue, summaryBefore.pipelineValue - bill.sourceValue);
      await request(`/api/bills/${bill.id}`, "PUT", { discount: 5 }, 400);
      await request(`/api/bills/${bill.id}/payment`, "PUT", { method: "cash" }, 400);
      await request(`/api/bills/${bill.id}/payment`, "PUT", { clear: true, expectedUpdatedAt: posted.updatedAt }, 400);
      await login("prep");
      await request(`/api/bills/${bill.id}/regeneration/preview`, "POST", { targetTotal: 90000 }, 400);
      const audit = await request(`/api/bills/${bill.id}/audit`);
      assert.ok(audit.history.some(h => h.action.includes("Regenerated draft discarded")));
      assert.ok(audit.history.some(h => h.action.includes("Regenerated draft accepted")));
    });
    await t.test("Login 2 completes B2C sales at exact local and interstate thresholds", async () => {
      const local = customers.find(c => !c.gstin && c.state_code === "33");
      const interstate = (await request("/api/customers", "POST", { name: "Interstate B2C boundary buyer", state_code: "32", city: "Kochi", pin: 682001, billing_address: "Test Road, Kochi" })).customer;
      for (const [customer, value, required] of [[local, 100000, false], [local, 100001, true], [interstate, 50000, false], [interstate, 50001, true]]) {
        const original = (await request("/api/bills", "POST", { customerId: customer.id, items: [{ ...line(0, value), qty: 1 }] })).bill;
        assert.equal(original.assessment.ewbRequired, required);
        assert.equal(original.assessment.einvRequired, false);
        await request(`/api/bills/${original.id}/approve`, "POST", {}, 400);
        await request(`/api/bills/${original.id}/payment`, "PUT", { method: "credit" });
        const approved = (await request(`/api/bills/${original.id}/approve`, "POST", {})).bill;
        assert.equal(approved.status, "approved"); assert.equal(approved.reviewedBy, "prep");
        if (required) {
          await request(`/api/bills/${original.id}/post`, "POST", {}, 400);
          await request(`/api/bills/${original.id}/ewb`, "POST", { transporter: { name: "Test transport", vehicle: "TN01AB1234", mode: "1", distance: 100 } });
        }
        const posted = (await request(`/api/bills/${original.id}/post`, "POST", {})).bill;
        assert.equal(posted.status, "posted");
        assert.equal(posted.paymentPlan.creditAmount, value);
        await request(`/api/bills/${original.id}/payment`, "PUT", { method: "upi" }, 400);
      }
    });
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
