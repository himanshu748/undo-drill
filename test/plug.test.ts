import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { systemGit } from "./git.ts";
import { setTimeout as sleep } from "node:timers/promises";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "drill-plug-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "range");
  const runs = join(root, "runs");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync(systemGit, args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Plug Test");
  git("config", "user.email", "plug@example.invalid");
  git("remote", "add", "origin", "git@github.com:fixture/undo-drill-range.git");
  git("init", "--bare", "-q", join(root, "remote"));
  writeFileSync(join(repo, "value"), "new");
  git("add", "value");
  git("commit", "-qm", "change");
  const sha = git("rev-parse", "HEAD");
  const branch = `undo/${sha.slice(0, 7)}`;
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const stub = (name: string, script: string) => writeFileSync(join(root, name), `#!/bin/bash
    set -eu
    root=$(dirname "$0")
    echo "${name} $1" >> "$root/calls"
    ${script}
  `, { mode: 0o755 });
  stub("git", `
    export PATH=${JSON.stringify(process.env.PATH)}
    case "$1" in
      push|fetch|ls-remote) exec git "$1" "$2" "$root/remote" "$4" ;;
      *) exec git "$@" ;;
    esac`);
  stub("npm", `[[ $1 == ci ]] || [[ $(cat value) == fixed ]]`);
  stub("tirion", `
    if [[ $1 == --mode ]]; then echo 'private error' >&2; exit 1; fi
    [[ ! -e value ]] || exit 2
    if [[ ! -e "$root/fixing" ]]; then
      echo partial > value
      pwd > "$root/fixing"
      sleep 30
    fi
    echo fixed > value
    echo '{"outcome":{"status":"completed"}}'`);
  stub("gh", `
    echo "pr $2" >> "$root/calls"
    case "$2" in
      list) if [[ -e "$root/pr" ]]; then echo '[{"number":7,"isCrossRepository":false}]'; else echo '[]'; fi ;;
      create) touch "$root/pr"; sleep 30 ;;
      view) head=$(git --git-dir "$root/remote" rev-parse '${branch}')
        echo '{"headRefOid":"'"$head"'","headRefName":"${branch}","baseRefName":"main","isCrossRepository":false,
          "state":"OPEN","statusCheckRollup":[{"name":"SonarQube","conclusion":"SUCCESS"}]}' ;;
      *) exit 1 ;;
    esac`);

  async function start(killAt?: string) {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--experimental-sqlite", "src/night.ts"], {
      env: {
        ...process.env, RANGE_DIR: repo, RUNS_DIR: runs, DRILL_EVERY_MINUTES: "0.005",
        PATH: root + delimiter + process.env.PATH,
      },
      detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => { output += data; });
    child.stderr.on("data", (data) => { output += data; });
    const exit = once(child, "exit");
    const timeout = setTimeout(() => process.kill(-child.pid!, "SIGKILL"), 15_000);
    try {
      if (killAt) {
        while (!existsSync(join(root, killAt)) && child.exitCode === null && !child.signalCode) await sleep(10);
        assert.ok(existsSync(join(root, killAt)), output);
        // Pull the plug on the crew and its blocked CLI worker together.
        process.kill(-child.pid!, "SIGKILL");
        assert.deepEqual(await exit, [null, "SIGKILL"]);
      } else {
        assert.deepEqual(await exit, [0, null], output);
      }
      return output;
    } finally {
      clearTimeout(timeout);
    }
  }
  function history() {
    const db = new DatabaseSync(join(runs, "drill.sqlite"), { readOnly: true });
    try {
      return db.prepare(`SELECT started, checkpoint, state FROM checkpoints c
        JOIN drills d ON c.drill = d.id ORDER BY c.id`).all().map((row) => ({
        started: Number(row.started), checkpoint: JSON.parse(String(row.checkpoint)), state: JSON.parse(String(row.state)),
      }));
    } finally {
      db.close();
    }
  }
  return { start, git, read, runs, history, repo, stub };
}

test("SIGKILL during fix and after draft creation resumes without repeating completed steps or creating another PR", async (t) => {
  const { start, git, read, runs, history } = fixture(t);
  const before = git("worktree", "list");
  await start("fixing");
  assert.deepEqual(history().map(({ checkpoint }) => checkpoint.nextNodeIds), [["rehearse"], ["fix"]]);
  const abandoned = read("fixing").trim();
  assert.ok(existsSync(abandoned));
  assert.match(await start("pr"), /resumed from step 3 of 7/);
  assert.ok(!existsSync(abandoned));
  assert.deepEqual(history().at(-1)?.checkpoint.nextNodeIds, ["draft"]);
  assert.match(await start(), /resumed from step 5 of 7/);
  const completed = history().at(-1)!;
  assert.equal(completed.checkpoint.phase, "finished");
  assert.equal(completed.state.result.verdict, "Repaired");
  assert.equal(completed.state.result.pr.number, 7);
  assert.equal(git("worktree", "list"), before);
  await start();
  const calls = read("calls").split("\n");
  for (const command of ["git log", "git revert", "git push", "pr create", "pr view"]) {
    assert.equal(calls.filter((line) => line === command).length, 1, command);
  }
  assert.equal(calls.filter((line) => line === "npm run").length, 2);
  const logs = readdirSync(runs).filter((file) => file.endsWith(".log")).map((file) => read(join("runs", file))).join("");
  assert.match(logs, /resumed from step 3 of 7/);
  assert.match(logs, /verdict \| Repaired/);
  assert.match(logs, /Captain \| run \| pick \| .*using plain version/);
  assert.match(logs, /Reporter \| run \| report \| .*using plain version/);
  assert.doesNotMatch(logs, /private error/);
  assert.equal(calls.filter((line) => line === "tirion --mode").length, 2);
  const files = readdirSync(runs).filter((file) => /\.(md|html)$/.test(file));
  assert.equal(files.length, 2);
  for (const file of files) {
    const report = read(join("runs", file));
    assert.match(report, /1 of 1 can be undone now/);
    assert.match(report, /Repaired: Verification failed/);
    assert.match(report, /Restarts during the night(?:\n\n|<\/h2><p>)2/);
    assert.match(report, /Draft PR #7/);
  }
  for (const step of ["pick", "rehearse", "retest", "verdict"]) {
    assert.equal(logs.split(`| ${step} | started`).length - 1, 1, step);
  }
});

test("the supervisor spaces starts and each workflow has its own two-repair limit", async (t) => {
  const { start, git, history, repo, stub, read } = fixture(t);
  writeFileSync(join(repo, "other"), "second");
  git("add", "other");
  git("commit", "-qm", "another change");
  stub("tirion", `
    if [[ $1 == --mode ]]; then
      echo '{"outcome":{"status":"completed"},"structured_output":{"order":[],"total":9999}}'
    else
      echo '{"outcome":{"status":"incomplete"}}'
    fi`);
  const output = await start();
  assert.match(output, /Captain .*using plain version/);
  assert.match(output, /Reporter .*using plain version/);
  assert.doesNotMatch(output, /9999/);
  const finished = history().filter(({ checkpoint }) => checkpoint.phase === "finished");
  assert.equal(finished.length, 2);
  assert.ok(Math.abs(finished[1]!.started - finished[0]!.started) >= 300);
  for (const { state } of finished) {
    assert.deepEqual(state.result, { verdict: "Not safe", reason: "Verification failed", attempts: 2 });
  }
  assert.doesNotMatch(read("calls"), /git push|pr create/);
});

test("the advisers may reorder the queue and report but cannot supply facts", async (t) => {
  const { start, git, repo, stub, runs, read } = fixture(t);
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "other"), "second");
  git("add", "other");
  git("commit", "-qm", "private subject");
  const second = git("rev-parse", "HEAD");
  stub("tirion", `
    [[ $1 == --mode && $2 == ask ]] || exit 1
    node -e '
      const args = process.argv.slice(1);
      const get = flag => args[args.indexOf(flag) + 1];
      const schema = JSON.parse(get("--output-schema"));
      const prompt = get("--prompt");
      if (get("--format") !== "result-json" || prompt.includes("private subject")) process.exit(2);
      const order = schema.properties.order.items.enum.toReversed();
      console.log(JSON.stringify({outcome:{status:"completed"}, structured_output:{order}, answer:"9999 ready"}));
    ' -- "$@"`);
  const output = await start();
  assert.doesNotMatch(output, /plain version|9999/);
  const picks = output.split("\n").filter((line) => line.includes("| pick | started"));
  assert.ok(picks[0]?.includes(first));
  assert.ok(picks[1]?.includes(second));
  const name = readdirSync(runs).find((file) => file.endsWith(".md"))!;
  const report = read(join("runs", name));
  assert.match(report, /0 of 2 can be undone now/);
  assert.match(report, /Not checked: Tirion unavailable or timed out/);
  assert.doesNotMatch(report, /9999|private subject/);
  assert.ok(report.indexOf(second.slice(0, 7)) < report.indexOf(first.slice(0, 7)));
});
