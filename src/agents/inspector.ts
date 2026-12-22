// Independently retest the undo and check the draft PR's quality gate.
export const inspector = {
  name: "Inspector",
  steps: ["retest", "open draft PR", "read gate", "verdict"],
} as const;
