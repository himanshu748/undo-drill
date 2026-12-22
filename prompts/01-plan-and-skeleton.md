Read SPEC.md. Plan first and show me the plan, then build only the skeleton.

Create a Node.js 22 TypeScript project for an Omega agent crew. Install @future-agi/omega-core, @future-agi/omega-sdk and @future-agi/omega-memory from npm. Never install anything from the @omega scope. Use github.com/future-agi/omega as the reference, mainly examples/cookbook/39-crash-safe-workflow and examples/cookbook/52-supervise-cli-subagents. The recipes import @omega/core: in this project the same code is @future-agi/omega-core.

Set up: strict TypeScript, node:test, an npm run verify script, MIT LICENSE, .gitignore, .env.example (settings only, the project needs no API keys) and a src folder with one file per agent plus shared types for a drill, a step and a verdict. Write the log writer (JSONL plus a readable line) with tests. Keep functions small and keep SonarQube checks clean. Run npm run verify before you finish.
