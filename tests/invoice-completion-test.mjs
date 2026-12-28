import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const asModule = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const api = asModule(await readFile(new URL("../public/js/api.js", import.meta.url), "utf8"));
const source = (await readFile(new URL("../public/js/invoice-completion.js", import.meta.url), "utf8")).replace('"./api.js"', JSON.stringify(api));
const { savesSaleOnPrint, missingInvoiceDocuments, saveSaleForInvoicePrint } = await import(asModule(source));
const bill = role => ({ id: "TXN-2000", createdRole: role, status: "preparing", updatedAt: "version-1", total: 112, paymentPlan: { method: "card", total: 112, needsReview: false }, assessment: { einvRequired: false, ewbRequired: false } });

test("both billing workspaces save confirmed invoices through the existing sales endpoint", async t => {
  for (const role of ["l1", "l2"]) {
    let calls = 0;
    const draft = bill(role), posted = { ...draft, status: "posted", invoiceNo: "SN2627-0020" };
    const mock = t.mock.method(globalThis, "fetch", async (url, options) => {
      calls++; assert.equal(url, "/api/bills/TXN-2000/add-to-sales"); assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { expectedUpdatedAt: "version-1" });
      return Response.json({ ok: true, bill: posted });
    });
    assert.equal(savesSaleOnPrint(draft, role), true);
    const result = await saveSaleForInvoicePrint(draft, role); assert.equal(result.status, "posted");
    assert.equal((await saveSaleForInvoicePrint(result, role)).invoiceNo, posted.invoiceNo);
    assert.equal(calls, 1, "Reprinting must not post another sale"); mock.mock.restore();
  }
});

test("unconfirmed, deleted and other-workspace drafts do not become sales when printed", async t => {
  const draft = bill("l1"); let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("Unexpected request"); });
  for (const variant of [{ ...draft, paymentPlan: null }, { ...draft, paymentPlan: { ...draft.paymentPlan, needsReview: true } }, { ...draft, deletedAt: "2026-12-28" }, { ...draft, createdRole: "l2" }, { ...draft, status: "returned" }]) {
    assert.equal(await saveSaleForInvoicePrint(variant, "l1"), variant);
  }
  assert.equal(calls, 0);
});

test("required IRN and current e-way documents are checked before saving for print", async t => {
  let calls = 0; t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("Unexpected request"); });
  const registered = { ...bill("l1"), assessment: { einvRequired: true, ewbRequired: true } };
  assert.deepEqual(missingInvoiceDocuments(registered), ["e-invoice", "valid e-way bill"]);
  await assert.rejects(saveSaleForInvoicePrint(registered, "l1"), /Generate e-invoice and valid e-way bill/);
  await assert.rejects(saveSaleForInvoicePrint({ ...registered, irnActive: true, ewbActive: true, ewbExpired: true }, "l1"), /valid e-way bill/);
  assert.deepEqual(missingInvoiceDocuments({ ...registered, irnActive: true, ewbActive: true, ewbExpired: false }), []);
  assert.equal(calls, 0);
});

test("credit allocations count as confirmed payment plans and retain the outstanding balance", async t => {
  const credit = { ...bill("l2"), paymentPlan: { method: "credit", total: 112, creditAmount: 92, needsReview: false, parts: [{ method: "upi", amount: 20 }, { method: "credit", amount: 92 }] } };
  t.mock.method(globalThis, "fetch", async () => Response.json({ bill: { ...credit, status: "posted" } }));
  const result = await saveSaleForInvoicePrint(credit, "l2");
  assert.equal(result.status, "posted"); assert.equal(result.paymentPlan.creditAmount, 92);
});

test("sales failures and stale edits propagate before the caller can print a final invoice", async t => {
  for (const [status, error] of [[409, "This bill changed. Reload it before adding to sales"], [400, "Insufficient stock"]]) {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ error }, { status }));
    await assert.rejects(saveSaleForInvoicePrint(bill("l1"), "l1"), { message: error }); mock.mock.restore();
  }
});
