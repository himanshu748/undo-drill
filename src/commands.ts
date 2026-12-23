import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface CommandResult {
  // No exit code means the tool could not start or finish normally.
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function execute(
  cwd: string, tool: string, args: string[], timeout: number, env: NodeJS.ProcessEnv,
): Promise<CommandResult> {
  const options = { cwd, env, shell: false, maxBuffer: 16 * 1024 * 1024, timeout, killSignal: "SIGKILL" } as const;
  return new Promise((resolve) => {
    execFile(tool, args, options, (error, stdout, stderr) => {
      const code = error ? error.code : 0;
      resolve({ code: !error?.killed && typeof code === "number" ? code : null, stdout, stderr });
    });
  });
}

// Limit what npm and verification scripts inherit. This is not OS isolation.
async function runNpm(cwd: string, args: string[], timeout: number): Promise<CommandResult> {
  const home = await mkdtemp(join(tmpdir(), "undo-npm-"));
  try {
    const argv = args[0] === "ci" ? [...args, "--ignore-scripts"] : args;
    return await execute(cwd, "npm", argv, timeout, {
      PATH: process.env.PATH, LANG: "C.UTF-8", HOME: home, TMPDIR: home,
      NPM_CONFIG_USERCONFIG: join(home, ".npmrc"),
      NPM_CONFIG_GLOBALCONFIG: join(home, "global.npmrc"),
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export function run(
  cwd: string, tool: "git" | "npm" | "gh", args: string[], timeout = 600_000,
): Promise<CommandResult> {
  if (tool !== "npm") return execute(cwd, tool, args, timeout, process.env);
  // If the temporary environment is unavailable, report Not checked, never retry with inherited credentials.
  return runNpm(cwd, args, timeout).catch(() => ({ code: null, stdout: "", stderr: "" }));
}

// Keep repository data and command output out of thrown errors and logs.
export async function git(cwd: string, args: string[]): Promise<string> {
  const result = await run(cwd, "git", args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout;
}
