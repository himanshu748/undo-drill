import { setTimeout as sleep } from "node:timers/promises";
import { git, run } from "./commands.ts";

export interface PullRequest {
  repo: string;
  number: number;
  branch: string;
  head: string;
}

export interface PollOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

async function destination(tree: string) {
  const url = (await git(tree, ["remote", "get-url", "--push", "--all", "origin"])).trim();
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/undo-drill-range)(?:\.git)?$/.exec(url)?.[1];
  if (!repo) throw new Error("Expected one GitHub range push destination");
  return { url, repo };
}

async function publish(
  tree: string, url: string, ref: string, base: string, snapshot: string, sha: string, prior?: string,
) {
  const remote = (await git(tree, ["ls-remote", "--refs", url, ref])).trim();
  const existing = remote.split("\t")[0];
  if (existing) {
    await git(tree, ["fetch", "--no-tags", url, ref]);
    const tip = (await git(tree, ["rev-parse", "FETCH_HEAD"])).trim();
    if (tip !== existing) throw new Error("Branch changed during inspection");
    const contents = (await git(tree, ["rev-parse", `${tip}^{tree}`])).trim();
    if (contents === snapshot) {
      await git(tree, ["merge-base", "--is-ancestor", base, tip]);
      return tip;
    }
    // Only extend a branch we just inspected after a failed gate. Never
    // overwrite an unrelated branch, even on a short-SHA collision.
    if (prior !== tip) throw new Error("Unexpected range branch");
  }
  const commit = (await git(tree, ["commit-tree", snapshot, "-p", existing || base, "-m", `Undo ${sha}`])).trim();
  await git(tree, ["push", "--no-follow-tags", url, `${commit}:${ref}`]);
  return commit;
}

async function gh(tree: string, repo: string, args: string[], timeout = 60_000) {
  const result = await run(tree, "gh", ["pr", ...args, "--repo", repo], timeout);
  if (result.code !== 0) throw new Error("GitHub CLI failed");
  return result.stdout.trim();
}

async function draftNumber(tree: string, repo: string, branch: string, sha: string): Promise<number> {
  const refs = ["--head", branch, "--base", "main"];
  const open = JSON.parse(await gh(tree, repo, [
    "list", ...refs, "--state", "open", "--json", "number,isCrossRepository",
  ]));
  if (!Array.isArray(open)) throw new Error("Invalid PR list");
  const existing = open.find((pr) => pr.isCrossRepository === false);
  if (existing && Number.isSafeInteger(existing.number) && existing.number > 0) return existing.number;
  if (open.length) throw new Error("Ambiguous range PR");
  const url = await gh(tree, repo, [
    "create", ...refs, "--draft", "--title", `Undo ${sha}`, "--body", "Undo drill. For human review only.",
  ]);
  const number = Number(/\/pull\/(\d+)$/.exec(url)?.[1]);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid PR number");
  return number;
}

export async function openDraft(
  tree: string, sha: string, base: string, snapshot: string, prior?: string,
): Promise<PullRequest> {
  if (![sha, base, snapshot].every((id) => /^[a-f0-9]{40,64}$/.test(id))) throw new TypeError("Invalid object ID");
  const { url, repo } = await destination(tree);
  const branch = `undo/${sha.slice(0, 7)}`;
  const head = await publish(tree, url, `refs/heads/${branch}`, base, snapshot, sha, prior);
  const number = await draftNumber(tree, repo, branch, sha);
  return { repo, number, branch, head };
}

type Gate = "passed" | "failed" | "not checked";

function gateState(checks: unknown): Gate | undefined {
  if (!Array.isArray(checks)) return undefined;
  const gateName = /^(?:SonarQube(?: Cloud)?|SonarCloud)(?: Code Analysis| Quality Gate)?$/i;
  const sonar = checks.filter((check) => gateName.test(check.name ?? check.context));
  const states = sonar.map((check) => check.conclusion ?? check.state);
  if (states.some((state) => state === "FAILURE" || state === "ERROR")) return "failed";
  if (states.includes("TIMED_OUT") || states.includes("CANCELLED")) return "not checked";
  if (states.length && states.every((state) => state === "SUCCESS")) return "passed";
  return undefined;
}

export async function readGate(tree: string, pr: PullRequest, options: PollOptions = {}): Promise<Gate> {
  const { timeoutMs = 600_000, intervalMs = 10_000 } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) return "not checked";
  const deadline = performance.now() + timeoutMs;
  const args = ["view", String(pr.number), "--json",
    "headRefOid,headRefName,baseRefName,isCrossRepository,state,statusCheckRollup"];
  while (performance.now() < deadline) {
    try {
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const view = JSON.parse(await gh(tree, pr.repo, args, remaining));
      if (performance.now() >= deadline) break;
      if (view.state !== "OPEN" || view.isCrossRepository !== false ||
          view.headRefName !== pr.branch || view.baseRefName !== "main") return "not checked";
      // The PR may still show checks from the previous push.
      const result = view.headRefOid === pr.head && gateState(view.statusCheckRollup);
      if (result) return result;
    } catch {
      return "not checked";
    }
    await sleep(Math.min(intervalMs, deadline - performance.now()));
  }
  return "not checked";
}
