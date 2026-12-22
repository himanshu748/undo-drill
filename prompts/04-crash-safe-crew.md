Read SPEC.md. Put the agents into one Omega workflow per change and one supervisor for the night.

Save every checkpoint to SQLite before the next step starts, as cookbook 39 does. On start, find unfinished changes and resume them from the last saved step. A finished step must not run twice, and a restart must not open a second pull request. Start one change every 10 minutes (setting: DRILL_EVERY_MINUTES) and print a line at least every 5 minutes.

Write a test that starts the crew as a child process, kills it with SIGKILL during the fix step, starts it again and proves that earlier steps ran once, the change finished and the log says which step it resumed from. Add npm run night and npm run plug-test.
