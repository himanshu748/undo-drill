Read SPEC.md. Build the Fixer and the Inspector.

The Fixer runs the tirion CLI in the worktree as an Omega command subagent, with --prompt, --format result-json, --timeout 600 and --no-subagents. It gives Tirion the change being undone, the conflicted files and the failing test output, marked clearly as data. It reads outcome.status, and it allows 2 tries.

The Inspector never trusts the Fixer: it re-runs npm run verify itself, refuses leftover conflict markers and refuses deleted or skipped tests that the undone change did not add. Then it pushes undo/<short sha> to the range repo, opens a draft pull request to main if none exists for that branch, and polls that pull request's SonarQube check through gh with a time limit. No answer means Not checked.

Test with fake tirion, gh and SonarQube commands, including a timeout and a failed gate.
