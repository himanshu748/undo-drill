import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { systemGit } from "./git.ts";
import { captain } from "../src/agents/captain.ts";
import { rehearser } from "../src/agents/rehearser.ts";

function repository(t: TestContext) {
  const repo = mkdtempSync(join(tmpdir(), "undo drill repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync(systemGit, args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Drill Test");
  git("config", "user.email", "drill@example.invalid");
  git("config", "commit.gpgSign", "false");

  function commit(files: Record<string, string>) {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(repo, name), data);
    git("add", "-A");
    git("commit", "-qm", "fixture", "--allow-empty");
    return git("rev-parse", "HEAD");
  }

  async function rehearse(sha: string) {
    const before = git("worktree", "list", "--porcelain");
    const status = git("status", "--porcelain");
    try {
      return await rehearser.rehearse(repo, sha);
    } finally {
      assert.equal(git("worktree", "list", "--porcelain"), before);
      assert.equal(git("status", "--porcelain"), status);
    }
  }
  return { repo, git, commit, rehearse };
}

// The explicit verify script must run, but the install hook must not.
const project = {
  ".npmrc": "offline=true\naudit=false\nupdate-notifier=false\n",
  "package.json": JSON.stringify({
    name: "fixture",
    scripts: { postinstall: "node install.cjs", verify: "node verify.cjs" },
  }),
  "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "fixture" } } }),
  "install.cjs": `require("node:fs").writeFileSync("installed", "yes");`,
  "verify.cjs": `
    const assert = require("node:assert/strict");
    const read = (path) => require("node:fs").readFileSync(path, "utf8");
    assert.equal(require("node:fs").existsSync("installed"), false);
    assert.equal(read("value"), "old");
  `,
  value: "old",
};

test("Captain ranks only the latest 40 main changes, newest first on ties", async (t) => {
  const { repo, git, commit } = repository(t);
  commit(project);
  const small = Array.from({ length: 38 }, (_, i) => commit({ value: String(i) }));
  const large = commit({ "one\ntwo": "a", three: "b" });
  const empty = commit({});
  git("switch", "-qc", "elsewhere");
  commit({ four: "x", five: "y", six: "z" });

  assert.deepEqual(await captain.pick(repo), [
    { sha: large, filesTouched: 2 },
    ...small.toReversed().map((sha) => ({ sha, filesTouched: 1 })),
    { sha: empty, filesTouched: 0 },
  ]);
});

test("rehearses a clean revert on main without touching the current checkout", async (t) => {
  const { repo, git, commit, rehearse } = repository(t);
  commit(project);
  const sha = commit({ value: "new" });
  git("switch", "-qc", "elsewhere");
  commit({ value: "branch" });
  writeFileSync(join(repo, "value"), "local edits");

  assert.deepEqual(await rehearse(sha), { status: "passed" });
  assert.equal(readFileSync(join(repo, "value"), "utf8"), "local edits");
});

test("reports each conflicted path verbatim instead of parsing revert messages", async (t) => {
  const { commit, rehearse } = repository(t);
  const files = (value: string) => ({ "a b": value, "c\nd": value });
  commit(files("before"));
  const sha = commit(files("during"));
  commit(files("after"));

  assert.deepEqual(await rehearse(sha), { status: "conflict", files: ["a b", "c\nd"] });
});

test("distinguishes a clean revert that breaks a later test from a conflict", async (t) => {
  const { commit, rehearse } = repository(t);
  commit(project);
  const sha = commit({ value: "new" });
  commit({ "verify.cjs": project["verify.cjs"].replace('"old"', '"new", "requires new value"') });

  const result = await rehearse(sha);
  assert.equal(result.status, "failed");
  assert.match(result.output, /requires new value/);
});

test("counts and reverts a merge relative to parent one, not its topic commits", async (t) => {
  const { repo, git, commit, rehearse } = repository(t);
  const root = commit(project);
  git("switch", "-qc", "topic");
  commit({ value: "new", extra: "feature" });
  git("switch", "-q", "main");
  const main = commit({ "verify.cjs": project["verify.cjs"] + '\nassert(!require("node:fs").existsSync("extra"));' });
  git("merge", "--no-ff", "-qm", "merge topic", "topic");
  const merge = git("rev-parse", "HEAD");

  assert.deepEqual(await captain.pick(repo), [
    { sha: root, filesTouched: Object.keys(project).length },
    { sha: merge, filesTouched: 2 },
    { sha: main, filesTouched: 1 },
  ]);
  assert.deepEqual(await rehearse(merge), { status: "passed" });
});

test("a failed install is not a failed test or a pass", async (t) => {
  const { commit, rehearse } = repository(t);
  commit({ ...project, "package-lock.json": "invalid lockfile" });
  const sha = commit({ value: "new" });
  assert.deepEqual(await rehearse(sha), { status: "not checked", step: "npm ci" });
});

test("rejects git options and cleans up if the commit is missing", async (t) => {
  const { commit, rehearse } = repository(t);
  commit(project);
  await assert.rejects(rehearse("--all"), TypeError);
  await assert.rejects(rehearse("0".repeat(40)), /git show failed/);
});
