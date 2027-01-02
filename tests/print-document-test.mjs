import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";

const source = await readFile(new URL("../public/js/print-document.js", import.meta.url), "utf8");
const { printDocument, billingReturnUrl } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const root = images => ({ querySelectorAll: () => images, cloneNode() { return this; } });
function browser(t, print) {
  const old = globalThis.window, target = new EventTarget(); target.print = print;
  globalThis.window = target;
  const oldDocument = globalThis.document, children = target.printed = [];
  globalThis.document = {
    body: { append: node => children.push(node) },
    createElement: () => { const node = { children: [], append: child => node.children.push(child), remove: () => children.splice(children.indexOf(node), 1) }; return node; }
  };
  t.after(() => {
    if (old === undefined) delete globalThis.window; else globalThis.window = old;
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
  });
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

test("the document prints from a copy directly in the body, so Safari keeps each document on its own page", async t => {
  const copy = {}, source = { ...root([]), cloneNode: deep => { assert.equal(deep, true); return Object.assign(copy, root([])); } };
  const target = browser(t, () => {
    assert.equal(target.printed.length, 1);
    assert.equal(target.printed[0].className, "print-root");
    assert.equal(target.printed[0].children[0], copy);
  });
  const printing = printDocument(source); await setImmediate();
  assert.equal(target.printed.length, 1);
  target.dispatchEvent(new Event("afterprint")); await printing;
  assert.equal(target.printed.length, 0);

  const broken = browser(t, () => { throw new Error("Printer unavailable"); });
  await assert.rejects(printDocument(source), /Printer unavailable/);
  assert.equal(broken.printed.length, 0);

  const css = await readFile(new URL("../public/css/app.css", import.meta.url), "utf8");
  assert.match(css, /^\.print-root \{ display: none; \}/m);
  assert.match(css, /body:has\(> \.print-root\) > :not\(\.print-root\) \{ display: none !important; \}/);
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

// Load the actual browser modules without adding a DOM or bundler dependency.
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const uiUrl = moduleUrl(await readFile(new URL("../public/js/ui.js", import.meta.url), "utf8"));
const apiUrl = moduleUrl(await readFile(new URL("../public/js/api.js", import.meta.url), "utf8"));
const printUrl = moduleUrl(source);
const ewayUrl = moduleUrl((await readFile(new URL("../public/js/views/eway-bill.js", import.meta.url), "utf8"))
  .replace('"../api.js"', JSON.stringify(apiUrl)).replace('"../ui.js"', JSON.stringify(uiUrl)).replace('"../print-document.js"', JSON.stringify(printUrl)));
const completionUrl = moduleUrl((await readFile(new URL("../public/js/invoice-completion.js", import.meta.url), "utf8"))
  .replace('"./api.js"', JSON.stringify(apiUrl)));
const invoice = await import(moduleUrl((await readFile(new URL("../public/js/views/invoice.js", import.meta.url), "utf8"))
  .replace('"../api.js"', JSON.stringify(apiUrl)).replace('"../ui.js"', JSON.stringify(uiUrl))
  .replace('"../print-document.js"', JSON.stringify(printUrl)).replace('"../invoice-completion.js"', JSON.stringify(completionUrl))
  .replace('"./eway-bill.js"', JSON.stringify(ewayUrl))));

function invoiceFixture(role, eway = true) {
  return { id: "TXN-3000", createdRole: role, status: "posted", invoiceNo: "SN2627-0030", invoiceDate: "2026-12-30", placeOfSupply: "29",
    customerName: "Sample buyer", customerGstin: role === "l1" ? "29AABCS1429P1Z8" : "", total: 112000, taxable: 100000, igst: 12000,
    items: [{ description: "Noodles", hsn: "19023090", unit: "PCS", qty: 1000, rate: 100, taxable: 100000, igstRate: 12, igstAmount: 12000, amount: 112000 }],
    assessment: { einvRequired: role === "l1", ewbRequired: eway }, creditNotes: [],
    irn: role === "l1" ? "sample-irn" : null, irnStatus: "ACT", ackNo: "123456", ackDt: "2026-12-30 10:00:00",
    ewbNo: eway ? "331234567890" : null, ewbStatus: "ACT", ewbDt: "2026-12-30 10:00:00", ewbValidTill: "2027-01-01T10:00:00Z",
    ewbPayload: { docNo: "SN2627-0030", docDt: "30/12/2026", totInvValue: 112000, fromTrdName: "Sithee", toTrdName: "Sample buyer", itemList: [] }
  };
}
function invoiceRoot(decoded, failEway = false) {
  const button = {}, error = {};
  const root = { innerHTML: "", querySelector: selector => selector === "#print-btn" ? button : selector === "#invoice-print-error" ? error : documents };
  const documents = { isConnected: true, cloneNode() { return this; }, querySelectorAll: () => [...root.innerHTML.matchAll(/<img src="([^"]+)"/g)].map(([, url]) => ({
    decode: async () => { if (failEway && url.includes("eway-qr")) throw Error("E-way QR unavailable"); decoded.push(url); }
  })) };
  return { root, button, error };
}
const invoiceContext = role => ({ params: { id: "TXN-3000" }, state: { user: { role }, company: { legalName: "Sithee" }, meta: { states: { "29": "Karnataka" } } } });

beforeEach(t => {
  const previousLocation = globalThis.location;
  globalThis.location = { hash: "#/invoice/TXN-3000" };
  t.after(() => { if (previousLocation === undefined) delete globalThis.location; else globalThis.location = previousLocation; });
});

test("one print job includes the invoice then e-way bill, waits for both QRs, and resets after printing in both workspaces", async t => {
  for (const role of ["l1", "l2"]) {
    await t.test(role, async t => {
    const decoded = [], bill = invoiceFixture(role), { root, button } = invoiceRoot(decoded);
    const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, "/api/bills/TXN-3000"); assert.equal(options.method, "GET"); return Response.json({ bill });
    });
    await invoice.render(root, invoiceContext(role));
    assert.match(root.innerHTML, /Print invoice &amp; e-way bill/);
    assert.equal(root.innerHTML.match(/class="document-watermark" aria-hidden="true">Sithee Foods/g)?.length, 2);
    assert.ok(root.innerHTML.indexOf("Tax Invoice") < root.innerHTML.indexOf('<h1>E-way bill</h1>'));
    assert.ok(!root.innerHTML.includes('href="#/eway-bill/') && !root.innerHTML.includes("eway-print-btn"));
    let calls = 0;
    const target = browser(t, () => { calls++; assert.equal(decoded.length, role === "l1" ? 2 : 1); });
    globalThis.location.hash = "#/invoice/TXN-3000";
    const printing = button.onclick({ currentTarget: button });
    await setImmediate();
    assert.equal(calls, 1); assert.equal(globalThis.location.hash, "#/invoice/TXN-3000");
    assert.equal(button.disabled, true);
    target.dispatchEvent(new Event("afterprint")); await printing;
    assert.equal(globalThis.location.hash, "#/new-bill"); assert.equal(button.disabled, false);
    assert.equal(fetchMock.mock.calls.length, 1, "A reprint must not record another sale");
    fetchMock.mock.restore();
    });
  }
});

test("invoice-only bills keep a single print action without an empty e-way document", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ bill: invoiceFixture("l1", false) }));
  const { root } = invoiceRoot([]); await invoice.render(root, invoiceContext("l1"));
  assert.match(root.innerHTML, />[^<]*Print invoice<\/button>/);
  assert.ok(!root.innerHTML.includes("eway-sheet") && !root.innerHTML.includes("eway-qr.svg"));
});

test("the printable invoice shows the selected payment type next to the total", async t => {
  const bill = { ...invoiceFixture("l1", false), status: "preparing" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ bill }));
  const { root } = invoiceRoot([]);

  bill.paymentPlan = { method: "credit", parts: [{ method: "credit", amount: bill.total }] };
  await invoice.render(root, invoiceContext("l1"));
  assert.match(root.innerHTML, /<div class="inv-sum">[\s\S]*Payment type<\/span><span>Credit<\/span>[\s\S]*Total invoice value/);

  bill.status = "posted";
  bill.paymentPlan = { method: "split", parts: [{ method: "upi", amount: 12000 }, { method: "credit", amount: 100000 }] };
  await invoice.render(root, invoiceContext("l1"));
  assert.match(root.innerHTML, /Payment type<\/span><span>Split payment<\/span>/);

  bill.paymentPlan = null;
  await invoice.render(root, invoiceContext("l1"));
  assert.doesNotMatch(root.innerHTML, /Payment type/);
});

test("an unavailable e-way QR blocks the combined job and keeps the current invoice open", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ bill: invoiceFixture("l1") }));
  const { root, button, error } = invoiceRoot([], true); await invoice.render(root, invoiceContext("l1"));
  let calls = 0; browser(t, () => { calls++; });
  await button.onclick({ currentTarget: button });
  assert.equal(calls, 0); assert.equal(error.hidden, false); assert.equal(error.textContent, "E-way QR unavailable");
  assert.equal(button.disabled, false);
});
