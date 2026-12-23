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

export async function snapshotTree(tree: string) {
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

// Everything needed to continue an inspection, apart from the pinned Git objects.
export interface InspectionState {
  attempts: number;
  install?: boolean;
  problem?: Problem;
  reason?: string;
  snapshot?: string;
  pr?: PullRequest;
  result?: Inspection;
}

export function inspectionSteps(tree: string, sha: string, base: string, state: InspectionState, options: PollOptions = {}) {
  function stop(reason: string, verdict: "Not safe" | "Not checked" = "Not checked") {
    const { attempts, pr } = state;
    state.result = { verdict, attempts, reason, ...(pr && { pr }) };
    return "failed" as const;
  }

  function failed(problem: Problem, reason: string) {
    if (state.attempts >= fixer.maxAttempts) return stop(reason, "Not safe");
    state.problem = problem.status === "failed" ? { status: "failed", output: problem.output.slice(-12_000) } : problem;
    state.reason = reason;
    return "failed" as const;
  }

  function rehearsed(result: Rehearsal): "passed" | "failed" {
    if (result.status === "not checked") return stop(`${result.step} unavailable`);
    if (result.status === "passed") return "passed";
    state.install = result.status === "conflict";
    return failed(result, state.install ? "Revert conflict" : "Verification failed");
  }

  type Outcome = Promise<"passed" | "failed" | "skipped">;

  async function fix(): Outcome {
    if (state.result || !state.problem) return "skipped";
    state.attempts++;
    const outcome = await fixer.fix(tree, sha, state.problem);
    if (outcome === "not checked") return stop("Tirion unavailable or timed out");
    if (outcome === "failed") return failed(state.problem, state.reason!);
    delete state.problem;
    return "passed";
  }

  async function verify(): Outcome {
    if (state.result || state.problem) return "skipped";
    const result = await retest(tree, sha, base, state.install);
    if (result.status === "not checked") return stop(result.reason);
    if (result.status === "failed") return failed(result, result.reason);
    state.snapshot = result.snapshot;
    return "passed";
  }

  async function draft(): Outcome {
    if (state.result || state.problem) return "skipped";
    try {
      state.pr = await openDraft(tree, sha, base, state.snapshot!, state.pr?.head);
      return "passed";
    } catch {
      return stop("Range push or draft PR unavailable");
    }
  }

  async function gate(): Outcome {
    if (state.result || state.problem) return "skipped";
    const pr = state.pr!;
    const gate = await readGate(tree, pr, options);
    if (gate === "not checked") return stop("No SonarQube gate result");
    if (gate === "failed") return failed({ status: "failed", output: "SonarQube gate failed" }, "SonarQube gate failed");
    const { attempts } = state;
    state.result = { verdict: attempts ? "Repaired" : "Ready", attempts, pr };
    return "passed";
  }

  return { rehearsed, fix, verify, draft, gate, stop };
}

async function inspectTree(tree: string, sha: string, rehearsal: Rehearsal, options: PollOptions): Promise<Inspection> {
  const base = (await git(tree, ["rev-parse", "HEAD"])).trim();
  const state: InspectionState = { attempts: 0 };
  const steps = inspectionSteps(tree, sha, base, state, options);
  steps.rehearsed(rehearsal);
  while (!state.result) {
    await steps.fix();
    await steps.verify();
    await steps.draft();
    await steps.gate();
  }
  return state.result;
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
