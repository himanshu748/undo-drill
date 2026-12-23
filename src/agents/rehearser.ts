import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, run } from "../commands.ts";

export type Rehearsal =
  | { status: "passed" }
  | { status: "conflict"; files: string[] }
  | { status: "failed"; output: string }
  | { status: "not checked"; step: "revert" | "npm ci" | "npm run verify" };

async function verify(tree: string): Promise<Rehearsal> {
  const install = await run(tree, "npm", ["ci"]);
  if (install.code !== 0) return { status: "not checked", step: "npm ci" };

  const tests = await run(tree, "npm", ["run", "verify"]);
  if (tests.code === null) return { status: "not checked", step: "npm run verify" };
  if (tests.code !== 0) return { status: "failed", output: tests.stdout + tests.stderr };
  return { status: "passed" };
}

async function revert(tree: string, sha: string): Promise<Rehearsal> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new TypeError("Expected a commit ID");
  const parents = await git(tree, ["show", "--no-patch", "--format=%P", sha, "--"]);
  const mainline = parents.trim().includes(" ") ? ["-m", "1"] : [];
  const result = await run(tree, "git", ["revert", "--no-commit", ...mainline, sha]);
  if (result.code === 0) return verify(tree);

  const unmerged = await git(tree, ["diff", "--name-only", "--diff-filter=U", "-z", "--"]);
  if (!unmerged) return { status: "not checked", step: "revert" };
  return { status: "conflict", files: unmerged.split("\0").filter(Boolean) };
}

export async function withRehearsal<T>(
  repo: string,
  sha: string,
  use: (tree: string, result: Rehearsal) => Promise<T>,
): Promise<T> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new TypeError("Expected a commit ID");
  const tree = await mkdtemp(join(tmpdir(), "undo-drill-"));
  let attached = false;
  try {
    await git(repo, ["worktree", "add", "--detach", tree, "refs/heads/main"]);
    attached = true;
    return await use(tree, await revert(tree, sha));
  } finally {
    // A staged revert, conflicts and installed dependencies all leave a dirty tree.
    if (attached) await git(repo, ["worktree", "remove", "--force", tree]);
    else await rm(tree, { recursive: true, force: true });
  }
}

export function rehearse(repo: string, sha: string): Promise<Rehearsal> {
  return withRehearsal(repo, sha, async (_tree, result) => result);
}

export const rehearser = { name: "Rehearser", steps: ["rehearse"], rehearse, withRehearsal, revert } as const;
