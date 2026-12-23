import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { AgentWorkflowRunner, type AgentWorkflow, type AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { fixer } from "./agents/fixer.ts";
import { inspectionSteps, snapshotTree } from "./agents/inspector.ts";
import { rehearser } from "./agents/rehearser.ts";
import { git, run } from "./commands.ts";
import { writeLog, type LogEvent } from "./log.ts";
import type { Job } from "./store.ts";

const steps = [
  ["pick", "Captain", "pick"],
  ["rehearse", "Rehearser", "rehearse"],
  ["fix", "Fixer", "fix"],
  ["retest", "Inspector", "retest"],
  ["draft", "Inspector", "open draft PR"],
  ["gate", "Inspector", "read gate"],
  ["verdict", "Inspector", "verdict"],
] as const;

const workflow: AgentWorkflow = {
  id: "undo-drill", name: "Undo drill", entryNodeIds: ["pick"], outputNodeId: "verdict",
  nodes: steps.map(([id]) => ({ id, kind: "tool", config: { tool: id, arguments: {} } })),
  edges: [
    ...steps.slice(1).map(([target], i) => ({ id: `to-${target}`, source: steps[i]![0], target })),
    { id: "repair", source: "gate", target: "fix", loop: {
      until: { path: "output.content.done", equals: true }, maxPasses: fixer.maxAttempts + 1,
    } },
  ],
};

// Never reuse a killed worker's directory, even if its subprocess is still alive.
async function discard(repo: string, tree: string) {
  const removed = await run(repo, "git", ["worktree", "remove", "--force", tree]);
  if (removed.code !== 0) await rm(tree, { recursive: true, force: true });
}

async function attach(repo: string, tree: string, job: Job) {
  await git(repo, ["worktree", "add", "--detach", tree, job.base]);
  if (job.state.snapshot) {
    await git(tree, ["read-tree", "--reset", "-u", job.state.snapshot]);
    // Dependencies are ignored by Git. Restore them before the next verification.
    job.state.install = true;
  }
}

function changeSteps(repo: string, tree: string, job: Job) {
  const { sha, base, state } = job;
  const inspection = inspectionSteps(tree, sha, base, state);
  const actions = {
    async pick() {
      // The Captain's ranking is durable. Validate the handed-out commit on the pinned main.
      await git(repo, ["merge-base", "--is-ancestor", sha, base]);
      return "passed" as const;
    },
    async rehearse() {
      if (state.result) return "skipped" as const;
      await attach(repo, tree, job);
      return inspection.rehearsed(await rehearser.revert(tree, sha));
    },
    fix: inspection.fix,
    retest: inspection.verify,
    draft: inspection.draft,
    gate: inspection.gate,
    verdict: () => state.result!.verdict,
  };
  return async (name: keyof typeof actions) => {
    try {
      const result = await actions[name]();
      if (!state.result && (name === "rehearse" || (name === "fix" && result !== "skipped"))) {
        state.snapshot = await snapshotTree(tree);
      }
      return result;
    } catch {
      return inspection.stop("Worktree or inspection unavailable");
    }
  };
}

export async function runChange(
  repo: string, directory: string, job: Job, save: (job: Job, checkpoint: AgentWorkflowCheckpoint) => void,
) {
  const { sha, base, state, checkpoint } = job;
  const root = join(directory, "worktrees", String(job.id));
  await mkdir(root, { recursive: true });
  for (const name of await readdir(root)) {
    if (name.startsWith("tree-")) await discard(repo, join(root, name));
  }
  const tree = await mkdtemp(join(root, "tree-"));
  const execute = changeSteps(repo, tree, job);
  let completed: LogEvent | undefined;
  let cleaned = false;
  const runner = new AgentWorkflowRunner({
    // Replay only the interrupted node. External effects reconcile by branch + PR head.
    journal: false, durability: "sync",
    async onCheckpoint(point) {
      if (point.phase === "finished") {
        await discard(repo, tree);
        cleaned = true;
      }
      save(job, point);
      if (completed) writeLog(completed, { directory });
      completed = undefined;
    },
  });
  for (const [name, agent, step] of steps) {
    runner.runtime.tools.register({
      name, description: step, inputSchema: { type: "object" },
      async execute() {
        const event = { change: sha, agent, step };
        writeLog({ ...event, result: "started" }, { directory });
        const result = await execute(name);
        completed = { ...event, result };
        return { done: Boolean(state.result), result };
      },
    });
  }
  try {
    const input = { input: { sha, base } };
    if (checkpoint) {
      const index = steps.findIndex(([id]) => id === checkpoint.nextNodeIds[0]);
      const number = index < 0 ? steps.length : index + 1;
      writeLog({
        change: sha, agent: "Supervisor", step: "night", result: `resumed from step ${number} of ${steps.length}`,
      }, { directory });
      if (state.snapshot && !state.result) await attach(repo, tree, job);
    }
    const output = checkpoint ? await runner.resume(workflow, input, { checkpoint }) : await runner.run(workflow, input);
    if (output.status !== "succeeded" || !state.result) throw new Error("Workflow incomplete");
  } finally {
    if (!cleaned) await discard(repo, tree);
  }
}
