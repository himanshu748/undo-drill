import assert from "node:assert/strict";
import { test } from "node:test";
import { render, type MorningReport } from "../src/agents/reporter.ts";

const pr = { repo: "fixture/undo-drill-range", number: 17, head: "a".repeat(40), branch: "undo/aaaaaaa" };
const run: MorningReport = {
  night: "2026-01-31", restarts: 3,
  changes: [
    { sha: "a".repeat(40), repairReason: undefined, result: { verdict: "Ready", attempts: 0, pr } },
    { sha: "b".repeat(40), repairReason: "Revert conflict", result: { verdict: "Repaired", attempts: 1, pr: { ...pr, number: 28 } } },
    { sha: "c".repeat(40), repairReason: undefined, result: { verdict: "Not checked", attempts: 0, reason: "No SonarQube gate result" } },
    { sha: "d".repeat(40), repairReason: undefined, result: { verdict: "Not safe", attempts: 2, reason: "Verification failed" } },
  ],
};

test("both formats count only tested undos, include the reasons, and pick a single urgent action", () => {
  const { markdown, html } = render(run);
  assert.match(markdown, /^# If it breaks today, here is your undo\n\n2 of 4 can be undone now\./);
  assert.match(html, /<h1>If it breaks today, here is your undo<\/h1><p>2 of 4 can be undone now\./);
  assert.doesNotMatch(html, /<script|<link|\bsrc=/i);
  for (const page of [markdown, html]) {
    assert.match(page, /aaaaaaa: Ready/);
    assert.match(page, /bbbbbbb: Repaired: Revert conflict/);
    assert.match(page, /ccccccc: Not checked: No SonarQube gate result/);
    assert.match(page, /ddddddd: Not safe: Verification failed/);
    assert.match(page, /Restarts during the night(?:\n\n|<\/h2><p>)3/);
    assert.match(page, /Plan a manual undo for ddddddd/);
    assert.match(page, /fixture\/undo-drill-range\/pull\/28/);
    assert.doesNotMatch(page, /—|\b40\b/);
  }
});

test("the plain report escapes markup and handles an empty queue without inventing a draft", () => {
  const entry = { sha: "c".repeat(40), repairReason: undefined,
    result: { verdict: "Not safe", attempts: 2, reason: "<script>alert()&</script>" } } as const;
  const { markdown, html } = render({ ...run, changes: [entry] });
  assert.match(html, /&lt;script&gt;alert\(\)&amp;/);
  assert.doesNotMatch(markdown, /<script>/);
  const empty = render({ ...run, changes: [] });
  assert.match(empty.markdown, /0 of 0 can be undone now/);
  assert.doesNotMatch(empty.html, /Draft PR/);
});
