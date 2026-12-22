Read SPEC.md. Build the Reporter and finish the docs.

The Captain and the Reporter may ask Tirion, run as an Omega command subagent with --mode ask and --output-schema. There are no API keys in this project. If the call fails or the answer does not match the schema, use the plain version and say so in the log. The report may only state numbers that come from the run store.

Write the morning report as Markdown and as one self-contained HTML page. Write a README: what the crew does, a diagram of the five agents, how to run it, how to run the plug test, what it does not do and the tools used (Tirion for the code, Claude for the spec and prompts, GitHub Codespaces for the run). Then fix every open SonarQube issue on main and run npm run verify.
