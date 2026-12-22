import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { writeLog, type LogEvent } from "../src/log.ts";

const event = {
  agent: "Rehearser",
  change: "abc1234",
  step: "rehearse",
  result: "started",
} as const satisfies LogEvent;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "undo-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "runs");
  const printed: string[] = [];
  const options = {
    directory,
    at: new Date("2026-01-31T18:30:00.000Z"),
    print: (line: string) => printed.push(line),
  };
  const read = (file: string): string => readFileSync(join(directory, file), "utf8");
  return { options, read, printed, root };
}

test("logs one instant in UTC and IST, using the UTC date for both files", (t: TestContext) => {
  const { options, read, printed } = fixture(t);
  const input = { ...event, toolOutput: "private data" };
  writeLog(input, options);

  const utc = "2026-01-31T18:30:00.000Z";
  const ist = "2026-02-01T00:00:00.000+05:30";
  assert.deepEqual(JSON.parse(read("2026-01-31.jsonl")), { utc, ist, ...event });
  const line = `${utc} UTC | ${ist} IST | Rehearser | abc1234 | rehearse | started`;
  assert.equal(read("2026-01-31.log"), `${line}\n`);
  assert.deepEqual(printed, [line]);
});

test("appends complete lines in order and switches files at UTC midnight", (t: TestContext) => {
  const { options, read, printed } = fixture(t);
  writeLog(event, options);
  writeLog({ ...event, result: "passed" }, options);
  const at = new Date("2026-02-01T00:00:00Z");
  writeLog({ agent: "Inspector", change: event.change, step: "verdict", result: "Ready" }, {
    ...options, at,
  });

  const lines = read("2026-01-31.jsonl").split("\n");
  assert.equal(lines.pop(), "");
  assert.deepEqual(lines.map((line) => JSON.parse(line).result), ["started", "passed"]);
  assert.equal(read("2026-01-31.log"), `${printed[0]}\n${printed[1]}\n`);
  assert.equal(JSON.parse(read("2026-02-01.jsonl")).result, "Ready");
  assert.equal(read("2026-02-01.log"), `${printed[2]}\n`);
});

test("a run-wide report does not need a commit ID", (t: TestContext) => {
  const { options, read } = fixture(t);
  writeLog({ agent: "Reporter", change: null, step: "report", result: "passed" }, options);
  assert.equal(JSON.parse(read("2026-01-31.jsonl")).change, null);
  assert.match(read("2026-01-31.log"), /Reporter \| run \| report \| passed/);
});

test("rejects untrusted log fields before writing or printing", (t: TestContext) => {
  const { options, root, printed } = fixture(t);
  for (const field of ["agent", "change", "step", "result"]) {
    const unsafe = { ...event, [field]: "abc1234\nprivate data" };
    assert.throws(() => writeLog(unsafe, options), TypeError);
  }
  assert.throws(() => writeLog({ ...event, agent: "Captain" }, options), TypeError);
  assert.deepEqual(readdirSync(root), []);
  assert.deepEqual(printed, []);
});
