import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/js/presentation.js", import.meta.url), "utf8");
const { billActivityForDisplay, historyForRole, showRevisionDetails, workspaceText } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test('legacy login annotations use workspace names without changing stored audit history', () => {
  const events = [{ action: 'Submitted to Login 1', detail: 'Reviewed by S. Priya (Login 2)' }];
  const saved = structuredClone(events);
  for (const role of ['l1', 'l2', 'l3']) {
    const displayed = historyForRole(events, role);
    assert.equal(displayed[0].action, 'Submitted to Main records');
    assert.equal(displayed[0].detail, 'Reviewed by S. Priya (Bill preparation)');
  }
  assert.deepEqual(events, saved);
  assert.equal(workspaceText('Login 1 / Login 2 / Login 3'), 'Main records / Bill preparation / Owner');
});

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

test("Bill activity hides account metadata while retaining business details and stored history", () => {
  const event = {
    bill_id: "TXN-0100",
    actor: "main",
    role: "l1",
    action: "Returned to Bill preparation — correct the address",
    detail: JSON.stringify({
      reviewer: "prep",
      amount: 100,
      before: {
        created_role: "l2",
        original_snapshot: JSON.stringify({ created_by: "prep", customer_name: "Main Bakery" }),
        approval_note: "Approved in Bill preparation"
      }
    })
  };
  const displayed = billActivityForDisplay(event);
  assert.equal(displayed.action, "Returned for correction — correct the address");
  assert.equal(displayed.actor, null);
  assert.equal(displayed.role, null);
  assert.deepEqual(displayed.detail, {
    amount: 100,
    before: { original_snapshot: { customer_name: "Main Bakery" }, approval_note: "Draft approved" }
  });
  assert.equal(event.actor, "main");
  assert.equal(JSON.parse(event.detail).before.created_role, "l2");
});
