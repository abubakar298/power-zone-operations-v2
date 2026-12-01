import { test } from "node:test";
import assert from "node:assert/strict";
import { api } from "../web/api.js";
import { actionDoneMessage } from "../web/workflow-feedback.js";

test("a double click sends one save; the second click gets the first one's answer", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    globalThis.fetch = async () => {
      const call = ++calls;
      await gate;
      return new Response(JSON.stringify({ id: "saved-" + call }), { status: 201 });
    };
    const body = { requestKey: "same-attempt", value: 1 };
    const first = api<{ id: string }>("/cni", { body, csrf: "x" });
    const second = api<{ id: string }>("/cni", { body, csrf: "x" });
    // A different save at the same time is still sent.
    const other = api<{ id: string }>("/cni", { body: { ...body, value: 2 }, csrf: "x" });
    release();
    assert.deepEqual(await first, { id: "saved-1" });
    assert.deepEqual(await second, { id: "saved-1" });
    assert.equal((await other).id, "saved-2");
    assert.equal(calls, 2);
    // After the first save has finished, pressing again sends normally (the server decides with its request key).
    await api("/cni", { body, csrf: "x" });
    assert.equal(calls, 3);
    // Reads are never merged.
    await Promise.all([api("/cni"), api("/cni")]);
    assert.equal(calls, 5);
  } finally {
    globalThis.fetch = original;
  }
});

test("main actions across departments show a done message; previews and reads stay quiet", () => {
  assert.equal(actionDoneMessage("/coordinator/events", { kind: "Submitted" }), "Sent to Management.");
  assert.equal(actionDoneMessage("/project-workflow/abc/actions", { action: "dispatch" }), "Sent successfully to the next stage.");
  assert.equal(actionDoneMessage("/project-workflow/abc/actions", { action: "assign" }), "");
  assert.equal(actionDoneMessage("/cni/abc/review", {}), "Review saved.");
  assert.equal(actionDoneMessage("/procurement/requests/abc/cancel", {}), "Cancelled.");
  assert.equal(actionDoneMessage("/accounts/payments", {}), "Payment recorded.");
  assert.equal(actionDoneMessage("/material-dispatches/gate-pass-copies", {}), "Signed copy uploaded.");
  assert.equal(actionDoneMessage("/operations-board/sites/1/decisions", {}), "Decision saved.");
  assert.equal(actionDoneMessage("/project-workflow/ipo-revisions/abc/prepare", {}), "");
  for (const quiet of ["/cni/abc/financial-preview", "/project-workflow/headsup-preview", "/auth/login", "/auth/logout", "/commercial/quotations/abc/discount-review", "/notifications/read", "/auth/department-view"])
    assert.equal(actionDoneMessage(quiet, {}), "", quiet);
});
