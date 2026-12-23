import { execFile } from "node:child_process";

interface CommandResult {
  // No exit code means the tool could not start or finish normally.
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function run(cwd: string, tool: "git" | "npm", args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(tool, args, { cwd, shell: false, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? error.code : 0;
      resolve({ code: typeof code === "number" ? code : null, stdout, stderr });
    });
  });
}

// Keep repository data and command output out of thrown errors and logs.
export async function git(cwd: string, args: string[]): Promise<string> {
  const result = await run(cwd, "git", args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout;
}
