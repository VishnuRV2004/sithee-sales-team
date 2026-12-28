import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";

const source = await readFile(new URL("../public/js/print-document.js", import.meta.url), "utf8");
const { printDocument, billingReturnUrl } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const root = images => ({ querySelectorAll: () => images });
function browser(t, print) {
  const old = globalThis.window, target = new EventTarget(); target.print = print;
  globalThis.window = target;
  t.after(() => { if (old === undefined) delete globalThis.window; else globalThis.window = old; });
  return target;
}

test("QR images load before the direct print action and the bill stays until afterprint", async t => {
  let loaded, calls = 0, cleared = false;
  const image = { decode: () => new Promise(resolve => { loaded = resolve; }) };
  const target = browser(t, () => { calls++; });
  const printing = printDocument(root([image])).then(() => { cleared = true; });
  assert.equal(calls, 0); loaded(); await setImmediate();
  assert.equal(calls, 1); assert.equal(cleared, false);
  target.dispatchEvent(new Event("afterprint")); await printing;
  assert.equal(cleared, true); assert.equal(calls, 1);
});

test("afterprint is caught even when the browser emits it inside print()", async t => {
  let calls = 0;
  const target = browser(t, () => { calls++; target.dispatchEvent(new Event("afterprint")); });
  await printDocument(root([])); assert.equal(calls, 1);
});

test("failed QR loading does not open printing or complete the bill", async t => {
  let calls = 0; browser(t, () => { calls++; });
  await assert.rejects(printDocument(root([{ decode: async () => { throw new Error("QR unavailable"); } }])), /QR unavailable/);
  assert.equal(calls, 0);
});

test("a failed print invocation removes its completion listener", async t => {
  const target = browser(t, () => { throw new Error("Printer unavailable"); });
  let removed = 0;
  const remove = target.removeEventListener.bind(target);
  target.removeEventListener = (...args) => { removed++; return remove(...args); };
  await assert.rejects(printDocument(root([])), /Printer unavailable/);
  assert.equal(removed, 1);
});

test("a closed document cannot print a different page or reset a new bill", async t => {
  let calls = 0; browser(t, () => { calls++; });
  await assert.rejects(printDocument({ ...root([]), isConnected: false }), /closed before printing/);
  assert.equal(calls, 0);
});

test("completed bills return to a fresh desk and e-way-first bills retain their invoice", () => {
  for (const role of ["l1", "l2"]) {
    assert.equal(billingReturnUrl({ id: "TXN-1050", status: "posted" }, role), "#/new-bill");
    for (const status of ["preparing", "approved"]) assert.equal(billingReturnUrl({ id: "TXN-1050", status }, role), "#/new-bill?id=TXN-1050&preview=1");
  }
  assert.equal(billingReturnUrl({ id: "TXN-1050", status: "posted" }, "l3"), null);
});
