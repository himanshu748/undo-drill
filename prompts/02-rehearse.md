Read SPEC.md. Build the Captain (without Tirion for now, order by files touched, most first) and the Rehearser.

The Rehearser makes a git worktree per change, runs git revert (use -m 1 for merge commits), records conflicts by file, then runs npm ci and npm run verify in the worktree. Call git and npm with argument arrays, never through a shell string. Remove the worktree when done.

Test against small git repos that the tests create: one clean revert, one that conflicts, one that reverts cleanly but breaks a test, and one merge commit.
