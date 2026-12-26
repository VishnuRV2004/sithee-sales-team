import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/js/presentation.js", import.meta.url), "utf8");
const { historyForRole, showRevisionDetails } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("Login 1 displays ordinary bill activity without modifying full audit records", () => {
  const events = [
    { action: "Original bill uploaded (₹1,50,000)", detail: "original snapshot" },
    { action: "AI-assist draft accepted — taxable 100000", detail: "private preparation reason" },
    { action: "AI draft regenerated (₹99,500)", detail: null },
    { action: "Regenerated draft accepted — ₹168000 → ₹100000", detail: "target and reviewer" },
    { action: "Regenerated draft discarded — original working bill restored", detail: "revision ID" },
    { action: "Draft submitted for review", detail: null },
    { action: "Draft approved", detail: "Checked" },
    { action: "E-invoice generated", detail: null }
  ];
  const original = structuredClone(events);
  const displayed = historyForRole(events, "l1");
  assert.equal(showRevisionDetails("l1"), false);
  assert.deepEqual(displayed.map(e => e.action), ["Bill prepared", "Draft submitted for review", "Draft approved", "E-invoice generated"]);
  assert.equal(displayed[0].detail, null);
  assert.equal(displayed[2].detail, "Checked");
  assert.deepEqual(events, original);
  for (const role of ["l2", "l3", "admin"]) {
    assert.equal(showRevisionDetails(role), true);
    assert.equal(historyForRole(events, role), events);
  }
});
