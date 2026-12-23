import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { crew } from "./crew.ts";
import { verdicts, type Agent, type Step } from "./types.ts";

export const plainVersion = "Tirion unavailable or invalid, using plain version";
const results = ["started", "passed", "failed", "skipped", "timed out", plainVersion, ...verdicts] as const;
const istOffsetMs = 330 * 60_000;

export type LogEvent = { readonly change: string | null } & (
  | { readonly agent: Agent["name"]; readonly step: Step; readonly result: (typeof results)[number] }
  | { readonly agent: "Supervisor"; readonly step: "night"; readonly result: "heartbeat" | `resumed from step ${number} of ${number}` }
);

interface LogOptions {
  readonly directory?: string;
  readonly at?: Date;
  readonly print?: (line: string) => void;
}

// Only log known fields and outcomes, never commit text, tool output or environment data.
function logRecord({ agent, change, step, result }: LogEvent, at: Date) {
  if (agent === "Supervisor") {
    if (step !== "night" || typeof result !== "string" || !/^(heartbeat|resumed from step \d+ of \d+)$/.test(result)) {
      throw new TypeError("Unknown supervisor event");
    }
  } else {
    const owner = crew.find((member) => member.name === agent);
    if (!owner?.steps.some((name) => name === step) || !results.includes(result)) {
      throw new TypeError("Unknown agent, step or result");
    }
  }
  if (change !== null && (typeof change !== "string" || !/^[0-9a-f]{7,64}$/i.test(change))) {
    throw new TypeError("Expected a commit ID or null for a run-wide event");
  }

  const utc = at.toISOString();
  const ist = new Date(at.getTime() + istOffsetMs).toISOString().replace("Z", "+05:30");
  return { utc, ist, agent, change, step, result };
}

export function writeLog(event: LogEvent, options: LogOptions = {}): void {
  const { directory = process.env.RUNS_DIR ?? "runs", at = new Date(), print = console.log } = options;
  const record = logRecord(event, at);
  const { utc, ist, agent, change, step, result } = record;
  const line = `${utc} UTC | ${ist} IST | ${agent} | ${change ?? "run"} | ${step} | ${result}`;
  const base = join(directory, utc.slice(0, 10));

  mkdirSync(directory, { recursive: true });
  appendFileSync(`${base}.jsonl`, `${JSON.stringify(record)}\n`);
  appendFileSync(`${base}.log`, `${line}\n`);
  print(line);
}
