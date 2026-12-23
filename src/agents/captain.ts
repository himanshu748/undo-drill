import { git } from "../commands.ts";

export interface Change {
  readonly sha: string;
  readonly filesTouched: number;
}

export async function pick(repo: string): Promise<Change[]> {
  const history = await git(repo, [
    "log", "--first-parent", "--max-count=40", "--diff-merges=first-parent", "--root",
    "--format=%x00%H", "--name-only", "-z", "refs/heads/main", "--",
  ]);
  if (!history) return [];

  // Git terminates each name with NUL. The extra NUL before each SHA separates
  // commits even when paths contain newlines or look like commit IDs.
  const changes = history.slice(1, -1).split("\0\0").map((record) => {
    const [sha, ...files] = record.split("\0");
    if (!sha) throw new Error("Missing commit ID in git log");
    return { sha, filesTouched: files.length };
  });
  // Stable sort keeps the newest change first on ties.
  return changes.sort((a, b) => b.filesTouched - a.filesTouched);
}

export const captain = { name: "Captain", steps: ["pick"], pick } as const;
