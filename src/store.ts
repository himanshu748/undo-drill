import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { captain } from "./agents/captain.ts";
import type { InspectionState } from "./agents/inspector.ts";
import { git } from "./commands.ts";
import { plainVersion, writeLog } from "./log.ts";
import type { MorningReport } from "./agents/reporter.ts";

export interface Job {
  id: number;
  sha: string;
  base: string;
  started: number | null;
  checkpoint: AgentWorkflowCheckpoint | null;
  state: InspectionState;
}

export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "drill.sqlite"));
  // Keep the supervisor lock across commits. SQLite releases it even on SIGKILL.
  db.exec(`
    PRAGMA locking_mode = EXCLUSIVE;
    PRAGMA synchronous = FULL;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS nights (
      repo TEXT NOT NULL, night TEXT NOT NULL, restarts INTEGER NOT NULL DEFAULT 0,
      reported INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(repo, night)
    );
    CREATE TABLE IF NOT EXISTS drills (
      id INTEGER PRIMARY KEY, repo TEXT NOT NULL, night TEXT NOT NULL,
      sha TEXT NOT NULL, base TEXT NOT NULL, started INTEGER,
      UNIQUE(repo, night, sha)
    );
    CREATE TABLE IF NOT EXISTS checkpoints (
      id INTEGER PRIMARY KEY, drill INTEGER NOT NULL REFERENCES drills(id),
      phase TEXT NOT NULL, checkpoint TEXT NOT NULL, state TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history ON checkpoints(drill, id);
    COMMIT;
  `);

  function pending(repo: string, night: string): Job[] {
    const rows = db.prepare(`
      SELECT d.id, d.sha, d.base, d.started, c.checkpoint, c.state FROM drills d
      LEFT JOIN checkpoints c ON c.id = (SELECT max(id) FROM checkpoints WHERE drill = d.id)
      WHERE d.repo = ? AND d.night = ? AND c.phase IS NOT 'finished' ORDER BY d.id
    `).all(repo, night);
    return rows.map((row) => ({
      id: Number(row.id), sha: String(row.sha), base: String(row.base),
      started: row.started === null ? null : Number(row.started),
      checkpoint: row.checkpoint ? JSON.parse(String(row.checkpoint)) : null,
      state: row.state ? JSON.parse(String(row.state)) : { attempts: 0 },
    }));
  }

  async function plan(repo: string) {
    const today = new Date().toISOString().slice(0, 10);
    // Include pre-Reporter queues and interruptions after the final verdict but before publication.
    const previous = db.prepare(`
      SELECT night FROM nights WHERE repo = ? AND (reported = 0 OR night = ?)
      UNION SELECT d.night FROM drills d
      LEFT JOIN checkpoints c ON c.id = (SELECT max(id) FROM checkpoints WHERE drill = d.id)
      WHERE d.repo = ? AND (d.night = ? OR c.phase IS NOT 'finished')
      ORDER BY night LIMIT 1
    `).get(repo, today, repo, today);
    if (previous) {
      const night = String(previous.night);
      const jobs = pending(repo, night);
      if (db.prepare("SELECT 1 FROM nights WHERE repo = ? AND night = ? AND reported = 1").get(repo, night)) return;
      // A supervisor restart counts once, even if it resumes several changes.
      db.prepare(`INSERT INTO nights(repo, night, restarts) VALUES (?, ?, ?)
        ON CONFLICT(repo, night) DO UPDATE SET restarts = restarts + 1`).run(repo, night, jobs.length ? 1 : 0);
      return { night, jobs };
    }
    const night = today;
    const base = (await git(repo, ["rev-parse", "refs/heads/main"])).trim();
    const changes = await captain.pick(repo, base, () => {
      writeLog({ agent: "Captain", change: null, step: "pick", result: plainVersion }, { directory });
    });
    // Persist the whole ranked queue before starting any work, including across UTC midnight.
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO nights(repo, night) VALUES (?, ?)").run(repo, night);
      const insert = db.prepare("INSERT INTO drills(repo, night, sha, base) VALUES (?, ?, ?, ?)");
      for (const { sha } of changes) insert.run(repo, night, sha, base);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { night, jobs: pending(repo, night) };
  }

  function morning(repo: string, night: string): MorningReport {
    const run = db.prepare("SELECT restarts FROM nights WHERE repo = ? AND night = ?").get(repo, night);
    if (!run) throw new Error("Missing run");
    const rows = db.prepare(`
      SELECT d.sha, c.phase, c.state FROM drills d
      LEFT JOIN checkpoints c ON c.id = (SELECT max(id) FROM checkpoints WHERE drill = d.id)
      WHERE d.repo = ? AND d.night = ? ORDER BY d.id
    `).all(repo, night);
    const changes = rows.map((row) => {
      if (row.phase !== "finished") throw new Error("Unfinished drill");
      const { result, reason }: InspectionState = JSON.parse(String(row.state));
      if (!result) throw new Error("Missing verdict");
      return { sha: String(row.sha), result, repairReason: reason };
    });
    return { night, restarts: Number(run.restarts), changes };
  }

  function reported(repo: string, night: string) {
    db.prepare("UPDATE nights SET reported = 1 WHERE repo = ? AND night = ?").run(repo, night);
  }

  function lastStart(repo: string) {
    return Number(db.prepare("SELECT max(started) AS latest FROM drills WHERE repo = ?").get(repo)?.latest);
  }

  function start(id: number) {
    const now = Date.now();
    db.prepare("UPDATE drills SET started = ? WHERE id = ?").run(now, id);
    return now;
  }

  function save(job: Job, checkpoint: AgentWorkflowCheckpoint) {
    db.prepare("INSERT INTO checkpoints(drill, phase, checkpoint, state) VALUES (?, ?, ?, ?)")
      .run(job.id, checkpoint.phase, JSON.stringify(checkpoint), JSON.stringify(job.state));
  }

  return { plan, lastStart, start, save, morning, reported, close: () => db.close() };
}
