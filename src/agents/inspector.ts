import { git, run } from "../commands.ts";
import { openDraft, readGate, type PollOptions, type PullRequest } from "../range.ts";
import { unsafeReason } from "../undo-safety.ts";
import { fixer, type Problem } from "./fixer.ts";
import { withRehearsal, type Rehearsal } from "./rehearser.ts";

export type Inspection = (
  | { verdict: "Ready" | "Repaired"; pr: PullRequest }
  | { verdict: "Not checked" | "Not safe"; reason: string; pr?: PullRequest }
) & { attempts: number };

type Retest =
  | { status: "passed"; snapshot: string }
  | { status: "failed"; reason: string; output: string }
  | { status: "not checked"; reason: string };

async function snapshotTree(tree: string) {
  await git(tree, ["add", "-A", "--"]);
  return (await git(tree, ["write-tree"])).trim();
}

export async function retest(tree: string, sha: string, base: string, install = false): Promise<Retest> {
  if (![sha, base].every((id) => /^[a-f0-9]{7,64}$/i.test(id))) throw new TypeError("Expected commit IDs");
  const snapshot = await snapshotTree(tree);
  const reason = await unsafeReason(tree, base, sha, snapshot);
  if (reason) return { status: "failed", reason, output: reason };
  if (install && (await run(tree, "npm", ["ci"])).code !== 0) {
    return { status: "not checked", reason: "npm ci unavailable" };
  }
  const tests = await run(tree, "npm", ["run", "verify"]);
  if (tests.code === null) return { status: "not checked", reason: "Verification unavailable" };
  if (tests.code !== 0) {
    return { status: "failed", reason: "Verification failed", output: tests.stdout + tests.stderr };
  }
  if (await snapshotTree(tree) !== snapshot) {
    return { status: "not checked", reason: "Worktree changed during verification" };
  }
  return { status: "passed", snapshot };
}

async function inspectTree(tree: string, sha: string, rehearsal: Rehearsal, options: PollOptions): Promise<Inspection> {
  if (rehearsal.status === "not checked") {
    return { verdict: "Not checked", attempts: 0, reason: `${rehearsal.step} unavailable` };
  }
  const base = (await git(tree, ["rev-parse", "HEAD"])).trim();
  let attempts = 0;
  let problem: Problem | undefined = rehearsal.status === "passed" ? undefined : rehearsal;
  let reason = rehearsal.status === "conflict" ? "Revert conflict" : "Verification failed";
  let pr: PullRequest | undefined;
  const stop = (verdict: "Not safe" | "Not checked", why: string): Inspection =>
    ({ verdict, attempts, reason: why, ...(pr && { pr }) });

  while (attempts < fixer.maxAttempts) {
    if (problem) {
      attempts++;
      const outcome = await fixer.fix(tree, sha, problem);
      if (outcome === "not checked") return stop("Not checked", "Tirion unavailable or timed out");
      if (outcome === "failed") continue;
    }
    const result = await retest(tree, sha, base, rehearsal.status === "conflict");
    if (result.status === "not checked") return stop("Not checked", result.reason);
    if (result.status === "failed") {
      reason = result.reason;
      problem = result;
      continue;
    }
    try {
      pr = await openDraft(tree, sha, base, result.snapshot, pr?.head);
    } catch {
      return stop("Not checked", "Range push or draft PR unavailable");
    }
    const gate = await readGate(tree, pr, options);
    if (gate === "not checked") return stop("Not checked", "No SonarQube gate result");
    if (gate === "passed") return { verdict: attempts ? "Repaired" : "Ready", attempts, pr };
    reason = "SonarQube gate failed";
    problem = { status: "failed", output: reason };
  }
  return stop("Not safe", reason);
}

export async function inspect(repo: string, sha: string, options: PollOptions = {}): Promise<Inspection> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new TypeError("Expected a commit ID");
  try {
    const change = (await git(repo, ["rev-parse", "--verify", `${sha}^{commit}`])).trim();
    return await withRehearsal(repo, change, (tree, result) => inspectTree(tree, change, result, options));
  } catch {
    return { verdict: "Not checked", attempts: 0, reason: "Worktree or inspection unavailable" };
  }
}

export const inspector = {
  name: "Inspector",
  steps: ["retest", "open draft PR", "read gate", "verdict"],
  inspect, retest, openDraft, readGate,
} as const;
