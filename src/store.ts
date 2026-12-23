import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { captain } from "./agents/captain.ts";
import type { InspectionState } from "./agents/inspector.ts";
import { git } from "./commands.ts";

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

  function pending(repo: string): Job[] {
    const rows = db.prepare(`
      SELECT d.id, d.sha, d.base, d.started, c.checkpoint, c.state FROM drills d
      LEFT JOIN checkpoints c ON c.id = (SELECT max(id) FROM checkpoints WHERE drill = d.id)
      WHERE d.repo = ? AND c.phase IS NOT 'finished' ORDER BY d.id
    `).all(repo);
    return rows.map((row) => ({
      id: Number(row.id), sha: String(row.sha), base: String(row.base),
      started: row.started === null ? null : Number(row.started),
      checkpoint: row.checkpoint ? JSON.parse(String(row.checkpoint)) : null,
      state: row.state ? JSON.parse(String(row.state)) : { attempts: 0 },
    }));
  }

  async function plan(repo: string) {
    const unfinished = pending(repo);
    const night = new Date().toISOString().slice(0, 10);
    if (unfinished.length || db.prepare("SELECT 1 FROM drills WHERE repo = ? AND night = ?").get(repo, night)) {
      return unfinished;
    }
    const base = (await git(repo, ["rev-parse", "refs/heads/main"])).trim();
    const changes = await captain.pick(repo, base);
    // Persist the whole ranked queue before starting any work, including across UTC midnight.
    db.exec("BEGIN");
    try {
      const insert = db.prepare("INSERT INTO drills(repo, night, sha, base) VALUES (?, ?, ?, ?)");
      for (const { sha } of changes) insert.run(repo, night, sha, base);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return pending(repo);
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

  return { plan, lastStart, start, save, close: () => db.close() };
}
