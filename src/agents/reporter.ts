import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prioritize } from "../ask.ts";
import type { Inspection } from "./inspector.ts";

interface Entry {
  sha: string;
  result: Inspection;
  repairReason: string | undefined;
}

export interface MorningReport {
  night: string;
  restarts: number;
  changes: Entry[];
}

const title = "If it breaks today, here is your undo";

function reasonFor({ result, repairReason }: Entry) {
  if ("reason" in result) return result.reason;
  return result.verdict === "Repaired" ? repairReason : undefined;
}

function details(entry: Entry) {
  const { sha, result } = entry;
  const text = [sha.slice(0, 7), result.verdict, reasonFor(entry)].filter(Boolean).join(": ");
  const pr = result.pr;
  if (!pr) return { text };
  if (!/^[\w-]+\/undo-drill-range$/.test(pr.repo) || !Number.isSafeInteger(pr.number) || pr.number < 1) {
    throw new Error("Invalid stored draft");
  }
  return { text, link: `https://github.com/${pr.repo}/pull/${pr.number}`, label: `Draft PR #${pr.number}` };
}

function nextAction(changes: Entry[]): string {
  const unsafe = changes.find(({ result }) => result.verdict === "Not safe");
  if (unsafe) return `Plan a manual undo for ${unsafe.sha.slice(0, 7)} before relying on it.`;
  const unchecked = changes.find(({ result }) => result.verdict === "Not checked");
  if (unchecked) return `Restore the missing check and retry ${unchecked.sha.slice(0, 7)}.`;
  const review = changes.find(({ result }) => result.verdict === "Repaired") ?? changes[0];
  if (review) return `Review the draft for ${review.sha.slice(0, 7)} against current main before using it.`;
  return "Check that the range has changes to rehearse.";
}

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function section(heading: string, entries: Entry[]) {
  const md: string[] = [];
  const html: string[] = [];
  for (const entry of entries) {
    const { text, link, label } = details(entry);
    const line = escapeHtml(text).replaceAll(/([\\`*_{}[\]()#+!|])/g, "\\$1");
    md.push(`- ${line}` + (link ? ` ([${label}](${link}))` : ""));
    const anchor = link ? ` <a href="${link}">${label}</a>` : "";
    html.push(`<li>${escapeHtml(text)}${anchor}</li>`);
  }
  const content = html.length ? `<ul>${html.join("")}</ul>` : "<p>None.</p>";
  return {
    md: `## ${heading}\n\n${md.join("\n") || "None."}`,
    html: `<section><h2>${heading}</h2>${content}</section>`,
  };
}

export function render({ changes, restarts }: MorningReport) {
  const repaired = changes.filter(({ result }) => result.verdict === "Repaired");
  const ready = changes.filter(({ result }) => result.verdict === "Ready");
  const unsafe = changes.filter(({ result }) => result.verdict === "Not safe");
  const unchecked = changes.filter(({ result }) => result.verdict === "Not checked");
  const summary = `${ready.length + repaired.length} of ${changes.length} can be undone now.`;
  const sections = [
    section("What Tirion repaired", repaired),
    section("What cannot be undone safely and why", unsafe),
    section("What could not be checked and why", unchecked),
    section("Ready without repair", ready),
  ];
  const action = nextAction(changes);
  const restartHeading = "Restarts during the night";
  const actionHeading = "One thing that needs you";
  const markdown = [
    `# ${title}`, summary, ...sections.map((part) => part.md),
    `## ${restartHeading}`, String(restarts), `## ${actionHeading}`, action,
  ].join("\n\n") + "\n";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{font:1rem/1.55 system-ui,sans-serif;max-width:48rem;margin:auto;padding:2rem;color:#142b35;background:#fafbf7}
h1,h2{line-height:1.2}h2{font-size:1.2rem;margin-top:2rem}li{margin:.5rem 0}a{color:#075d83}
header,footer{border-left:.3rem solid #00715b;padding:0 1rem}header p{font-size:1.25rem;font-weight:bold}
</style></head><body><main>
<header><h1>${title}</h1><p>${summary}</p></header>
${sections.map((part) => part.html).join("\n")}
<section><h2>${restartHeading}</h2><p>${restarts}</p></section>
<footer><h2>${actionHeading}</h2><p>${escapeHtml(action)}</p></footer>
</main></body></html>\n`;
  return { markdown, html };
}

export async function report(directory: string, run: MorningReport, onFallback: () => void) {
  // Never pass patches, command output or PR metadata to the adviser.
  const candidates = run.changes.map((entry) => ({
    sha: entry.sha, verdict: entry.result.verdict, attempts: entry.result.attempts, reason: reasonFor(entry),
  }));
  const ordered = await prioritize("Reporter", "Order the morning handoff by urgency, most serious blockers first.",
    candidates, onFallback);
  const bySha = new Map(run.changes.map((entry) => [entry.sha, entry]));
  const { markdown, html } = render({ ...run, changes: ordered.map(({ sha }) => bySha.get(sha)!) });
  const base = join(directory, run.night);
  await writeFile(`${base}.md`, markdown);
  await writeFile(`${base}.html`, html);
}

export const reporter = { name: "Reporter", steps: ["report"], report } as const;
