import ts from "typescript";
import { git, run } from "./commands.ts";

async function blobs(tree: string, ref: string) {
  const files = new Map<string, string>();
  if (!ref) return files;
  const entries = await git(tree, ["ls-tree", "-rz", ref]);
  for (const entry of entries.split("\0")) {
    const tab = entry.indexOf("\t");
    const [, type, id] = entry.slice(0, tab).split(" ");
    if (type === "blob" && id) files.set(entry.slice(tab + 1), id);
  }
  return files;
}

function hasOption(node: ts.CallExpression, option: RegExp): boolean {
  return node.arguments.some((arg) => ts.isObjectLiteralExpression(arg) &&
    arg.properties.some((p) => ts.isPropertyAssignment(p) &&
      option.test(p.name.getText().replaceAll(/["']/g, "")) &&
      p.initializer.kind !== ts.SyntaxKind.FalseKeyword));
}

function callsSkip(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && /^(t|ctx|context|this)\.(skip|todo)$/.test(node.expression.getText())) {
    return true;
  }
  return ts.forEachChild(node, callsSkip) ?? false;
}

function testTitle(node: ts.CallExpression) {
  const title = node.arguments[0];
  return title && ts.isStringLiteralLike(title) ? title.text : title?.getText() ?? "";
}

// Count runnable declarations, not lines: comments, formatting and replacement
// tests with different titles must not camouflage a removed test.
function declarations(path: string, source: string) {
  const active = new Map<string, number>();
  let focused = false;
  function visit(node: ts.Node, scope: string[]) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText().replaceAll(/\s/g, "");
      const match = /^(?:(?:t|ctx|context|Deno|Bun)\.)?(test|it|describe|suite|specify)(\..*)?$/.exec(name);
      if (/^(fit|fdescribe)$/.test(name)) focused = true;
      if (match) {
        const modifiers = match[2] ?? "";
        if (/\.only\b/.test(modifiers) || hasOption(node, /^only$/)) focused = true;
        if (/\.(skip|todo|skipIf|runIf)\b/.test(modifiers) || hasOption(node, /^(skip|todo)$/)) return;
        scope = [...scope, `${match[1]}:${testTitle(node)}`];
        const key = JSON.stringify(scope);
        const suite = match[1] === "describe" || match[1] === "suite";
        if (suite || !node.arguments.some(callsSkip)) active.set(key, (active.get(key) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true), []);
  return { active, focused };
}

type Versions = [base: string | undefined, candidate: string | undefined, change: string | undefined, parent: string | undefined];

async function scriptsChanged(tree: string, ids: Versions) {
  const scripts = async (id: string | undefined): Promise<Record<string, string>> =>
    id ? JSON.parse(await git(tree, ["cat-file", "blob", id])).scripts ?? {} : {};
  const [base, undo, change, parent] = await Promise.all([
    scripts(ids[0]), scripts(ids[1]), scripts(ids[2]), scripts(ids[3]),
  ]);
  // Do not let a worker turn verify into a no-op. A genuine script revert
  // must match both sides of the undone change, not just touch the same file.
  return Object.keys(base).some((key) => /^(verify|test)(:|$)/.test(key) &&
    base[key] !== undo[key] && !(base[key] === change[key] && undo[key] === parent[key]));
}

async function testsLost(tree: string, path: string, ids: Versions): Promise<boolean> {
  const [base, candidate, change, parent] = ids;
  const testFile = /(?:^|\/)(?:__tests__|tests?)\//i.test(path) || /(?:^|[./_-])(?:test|spec)\.[^/]+$/i.test(path);
  if (testFile && base && !candidate && !(change && !parent)) return true;
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return false;

  async function read(id: string | undefined) {
    return declarations(path, id ? await git(tree, ["cat-file", "blob", id]) : "");
  }
  const [before, after, added, previous] = await Promise.all([
    read(base), read(candidate), read(change), read(parent),
  ]);
  if (after.focused && !before.focused) return true;
  for (const [key, count] of before.active) {
    const allowance = Math.max(0, (added.active.get(key) ?? 0) - (previous.active.get(key) ?? 0));
    if ((after.active.get(key) ?? 0) + allowance < count) return true;
  }
  return false;
}

export async function unsafeReason(tree: string, base: string, sha: string, candidate: string) {
  const markers = await run(tree, "git", [
    "grep", "-IlE", "^[[:blank:]]*(<{7,}|>{7,}|[|]{7,}|={7,})([[:space:]]|$)", candidate, "--",
  ]);
  if (markers.code === 0) return "Unresolved conflict markers";
  if (markers.code !== 1) throw new Error("Conflict scan failed");
  if ((await git(tree, ["rev-parse", `${base}^{tree}`])).trim() === candidate) return "Empty undo";

  // Compare main to the exact tree we will publish. Only subtract tests introduced
  // by the target relative to its first parent, not every test in a touched file.
  const parents = await git(tree, ["show", "-s", "--format=%P", sha, "--"]);
  const [head, undo, change, parent] = await Promise.all([
    blobs(tree, base), blobs(tree, candidate), blobs(tree, sha), blobs(tree, parents.trim().split(" ")[0] ?? ""),
  ]);
  for (const path of new Set([...head.keys(), ...undo.keys()])) {
    if (head.get(path) === undo.get(path)) continue;
    const ids: Versions = [head.get(path), undo.get(path), change.get(path), parent.get(path)];
    if (/(^|\/)package\.json$/.test(path) && await scriptsChanged(tree, ids)) return "Changed test scripts";
    if (await testsLost(tree, path, ids)) return "Deleted or skipped existing tests";
  }
  return undefined;
}
