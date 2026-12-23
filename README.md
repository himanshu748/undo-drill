# Undo Drill

Undo Drill rehearses rolling back recent changes before an incident. It works on `undo-drill-range`, a separate practice copy of DevSwarm. In the morning you get a list of tested draft pull requests, the changes that still need work, and a review task. Nothing is merged.

## The crew

```mermaid
flowchart TD
    C[Captain: rank recent main changes] --> R[Rehearser: revert and verify in a worktree]
    R -->|Clean and passing| I[Inspector: retest, open draft, check SonarQube]
    R -->|Conflict or failed tests| F[Fixer: repair with Tirion]
    F --> I
    I -->|Failed checks and attempts left| F
    I -->|Saved verdicts| P[Reporter: write Markdown and HTML]
```

The Captain pins local `main` and takes up to 40 first-parent changes. Each has its own Omega workflow. The Rehearser uses `git revert --no-commit` (parent one for merges), `npm ci` and `npm run verify`. The Fixer gets at most two attempts per change, ten minutes each. The Inspector checks the actual worktree, rejects signs of skipped tests or unresolved conflicts, reruns verification and checks the SonarQube result for the published head.

The Captain and Reporter can ask Tirion for an ordering through an Omega command subagent with `--mode ask` and `--output-schema`. Only an exact permutation of the supplied commit IDs is accepted. On failure the crew logs that it is using the plain version: most files touched first, newest first on ties, and stored queue order within report sections. Tirion cannot supply report totals, verdicts or links.

## Run a night

Use a disposable Linux environment such as the included GitHub Codespaces configuration. You need Node.js 22 (at least 22.6), npm, Git with a commit identity, GitHub CLI (`gh`) signed in with push and PR access to the range, and the Tirion CLI signed in with ChatGPT. **No API keys are needed.** The range must have a local `main`, a single GitHub push destination named `undo-drill-range` on `origin`, a lockfile, a `verify` script and a SonarQube Cloud check on PRs targeting `main`.

From this repository, for the first run:

```sh
npm ci
npm run verify
gh repo clone himanshu748/undo-drill-range ../undo-drill-range
npm run night
```

This last command can **push branches and open real draft PRs in the range**. Use only a range you control. Before a new night, update its local `main` to the revision you want to rehearse. The supervisor doesn't pull or schedule itself. Start it once per night and keep the Codespace running.

| Setting | Default | Purpose |
| --- | --- | --- |
| `RANGE_DIR` | `../undo-drill-range` | Range checkout. A path passed as `npm run night -- /path/to/undo-drill-range` takes precedence. |
| `RUNS_DIR` | `runs` | Persistent store, logs, worktrees and reports. Use a separate directory per range. |
| `DRILL_EVERY_MINUTES` | `10` | Minimum gap between new starts. Keep the default for real runs. |

Set these in the shell. Starting 40 changes ten minutes apart budgets about **6 hours 40 minutes** to stay within model limits. Work can overlap, and the final checks can take longer. A heartbeat prints every four minutes.

### If the process stops

Rerun `npm run night` with the same checkout and `RUNS_DIR`. Keep `drill.sqlite` and the range's Git objects. The supervisor saves each step before moving on, rebuilds interrupted worktrees and reconciles the branch and draft before publishing again. Look for `resumed from step N of M`. An unfinished night takes priority even after UTC midnight. A completed night isn't repeated on the same UTC date.

## Read the morning report

Open `runs/<date>.html` offline or read `runs/<date>.md`. The date is the UTC date the queue was planned. The top line counts **Ready + Repaired** out of the actual stored queue, which can be smaller than 40. The report also shows the reason for repairs and failures, supervisor restarts, and one action for you.

| Verdict | Meaning |
| --- | --- |
| Ready | A clean undo passed verification and the gate. |
| Repaired | Tirion intervened and the result passed both checks. |
| Not safe | Repair attempts ran out without passing. |
| Not checked | A tool or result was unavailable or timed out. This is never a pass. |

`runs/<date>.log` and `runs/<date>.jsonl` record events by UTC day, with both UTC and IST timestamps. Keep the run directory private: SQLite checkpoints may include test output needed to resume a repair.

## Pull the plug safely

After `npm ci`, run `npm run plug-test`. It uses temporary Git repositories, a local bare remote and stub commands, not your range or live services. It kills the supervisor and worker during a fix and again after draft creation. The test checks that recovery skips completed steps, reuses the draft and reports the restarts. `npm run verify` runs the full test suite, including the plug test, then type-checks the project.

## Limits and tools

- The crew publishes only `undo/<short-sha>` branches to the range. It never merges, deploys, rolls back production data or changes the original DevSwarm repository.
- A passing result applies to the rehearsed revision. Review the draft and recheck it against current `main` before using it. A worktree is not a security boundary: the range's install and verification scripts run locally.
- Tirion was used for the code, Claude for the spec and prompts, and GitHub Codespaces for the run. The crew uses TypeScript, Node.js, Omega, SQLite, Git, GitHub CLI and SonarQube Cloud. See [SPEC.md](SPEC.md) for the design and [LICENSE](LICENSE) for the MIT license.

## Dec 23, 2026 live run

The frozen application commit was `b042b35a05b1eacf855cf7af55ca8df4c30350af`. The actual log records 715 events from 09:24:04 IST to 15:54:48 IST (6h 30m 44s). The queue contains 40 distinct revisions: 23 Ready, 7 Not safe, 10 Not checked, and no successful Tirion repairs. All 23 ready results link to draft PRs; none were merged. The supervisor recorded no restarts during the live run.

- [Timestamped run log](runs/night-2026-12-23/2026-12-23.log)
- [Structured events](runs/night-2026-12-23/2026-12-23.jsonl)
- [Morning report](runs/night-2026-12-23/2026-12-23.md)
- [SonarQube Cloud main gate](https://sonarcloud.io/summary/new_code?id=himanshu748_undo-drill&branch=main)

Live repair attempts failed closed when a secure Tirion environment was unavailable or verification failed; no unsafe fallback was used. The separate crash demo uses actual process termination and restart, with simulated external tools and local Git, expanded startup wait, and diagnostic instrumentation. It is not a restart of this live run.

Additional AI tooling: Codex orchestrated the genuine Tirion build prompts, independently verified results, and prepared the demonstration and evidence packaging.
