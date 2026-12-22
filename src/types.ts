import type { crew } from "./crew.ts";

export type Agent = (typeof crew)[number];
export type Step = Agent["steps"][number];

export const verdicts = ["Ready", "Repaired", "Not safe", "Not checked"] as const;
export type Verdict = (typeof verdicts)[number];

export interface Drill {
  readonly change: string;
  readonly step: Exclude<Step, "report">;
  readonly attempt: 1 | 2;
  readonly verdict?: Verdict;
}
