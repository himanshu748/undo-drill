import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { reporter } from "./agents/reporter.ts";
import { plainVersion, writeLog } from "./log.ts";
import { openStore } from "./store.ts";
import { runChange } from "./workflow.ts";

async function night(interval: number) {
  const repo = await realpath(process.argv[2] ?? process.env.RANGE_DIR ?? "../undo-drill-range");
  const directory = resolve(process.env.RUNS_DIR ?? "runs");
  const store = openStore(directory);
  const heartbeat = setInterval(() => {
    writeLog({ agent: "Supervisor", change: null, step: "night", result: "heartbeat" }, { directory });
  }, 4 * 60_000);
  const running: Promise<void>[] = [];
  const stop = new AbortController();
  try {
    const plan = await store.plan(repo);
    if (!plan) return;
    const { jobs, night } = plan;
    let last = store.lastStart(repo);
    for (const job of jobs) {
      // Resume in-flight changes immediately. Only new starts consume a slot.
      if (job.started === null) {
        const delay = last + interval - Date.now();
        if (delay > 0) await sleep(delay, undefined, { signal: stop.signal });
        stop.signal.throwIfAborted();
        last = store.start(job.id);
      }
      running.push(runChange(repo, directory, job, store.save).catch((error) => stop.abort(error)));
    }
    await Promise.all(running);
    stop.signal.throwIfAborted();
    const event = { agent: reporter.name, change: null, step: "report" } as const;
    writeLog({ ...event, result: "started" }, { directory });
    await reporter.report(directory, store.morning(repo, night), () => {
      writeLog({ ...event, result: plainVersion }, { directory });
    });
    store.reported(repo, night);
    writeLog({ ...event, result: "passed" }, { directory });
  } finally {
    await Promise.allSettled(running);
    clearInterval(heartbeat);
    store.close();
  }
}

const interval = Math.round(Number(process.env.DRILL_EVERY_MINUTES ?? 10) * 60_000);
if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2_147_483_647) {
  console.error("DRILL_EVERY_MINUTES must be a positive interval within the Node timer range.");
  process.exitCode = 1;
} else {
  try {
    await night(interval);
  } catch {
    console.error("Night interrupted. Check the range checkout and run store, then restart to resume.");
    process.exitCode = 1;
  }
}
