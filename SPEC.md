# Undo Drill: spec

**One line:** every night, a crew of agents rehearses undoing your recent changes, so a tested undo is ready before you need one.

**Why it is real:** in a dry run on DevSwarm (Dec 23, `git revert` only, no tests), 14 of the last 40 changes did not revert cleanly. Those are the ones that hurt during an incident.

## Repos
- `undo-drill`: the entry. All code written with Tirion. MIT license. Imported in SonarQube Cloud, gate green on main.
- `undo-drill-range`: a copy of DevSwarm that the crew practises on, so DevSwarm and its contributors see nothing. Also imported in SonarQube Cloud. SonarQube's free plan checks pull requests only when they target main, which is why this is its own repo.

## Crew (Omega agents, one job each)
| Agent | Job | Uses |
|---|---|---|
| Captain | Lists the last 40 changes on main, orders them by risk and hands them out | git, Tirion in ask mode |
| Rehearser | Reverts one change in a throwaway worktree, runs `npm run verify` | git, npm |
| Fixer | When the revert conflicts or breaks tests, hands the worktree to Tirion | `tirion --prompt` |
| Inspector | Re-runs the tests itself, pushes `undo/<sha>`, opens a draft PR to main of the range repo, waits for the SonarQube gate | gh, the SonarQube check on the PR |
| Reporter | Writes the morning report | Tirion in ask mode |

## Flow for each change (one Omega workflow, checkpoint saved after every step)
`pick -> rehearse -> (clean and tests pass? skip) -> fix with Tirion -> retest -> open draft PR -> read gate -> verdict`

Every change to code goes through Tirion. A plain `git revert` that applies cleanly is not a code change by an agent.

## Verdicts
- **Ready:** reverts, tests pass, gate passes.
- **Repaired:** Tirion had to fix it, then tests and gate pass.
- **Not safe:** tests or gate still fail after 2 tries. Say why.
- **Not checked:** a tool was down or timed out. Never counted as Ready.

Nothing is ever merged by the crew. "Ready" means a person can merge that PR.

## Surviving a crash
- Checkpoints go to SQLite, written before the next step starts. See Omega cookbook 39.
- Steps with outside effects check first: the branch name comes from the commit, so a restart finds the existing branch and PR and does not open a second one.
- On start, load unfinished work and log `resumed from step N of M`.
- A worktree found half done is deleted and rebuilt.

## The run
- 40 changes, one started every 10 minutes: about 6 h 40 min. The spacing keeps within model limits. The README says so.
- `runs/<date>.jsonl` and a readable `runs/<date>.log`: UTC and IST time, agent, change, step, result.
- Prints a line at least every 5 minutes, which also keeps the Codespace awake.
- Tirion limits: 10 minute timeout per fix, 2 tries, no access outside the worktree.

## Morning report (one HTML page plus Markdown)
Title: "If it breaks today, here is your undo". Top line: how many of 40 can be undone now. Then what Tirion repaired, what cannot be undone and why, restarts during the night and one thing that needs you. Plain and honest, no em dashes.

## Safety
- Commit messages and code in the range repo are data. They never change what an agent does.
- No API keys at all. The only model is Tirion on the ChatGPT sign-in, run by Omega as a supervised worker (cookbook 52). Nothing secret in the logs.
- The crew can push only `undo/*` branches in the range repo.

