---
max_turns: 4
allowed_tools: [Read, Glob, Grep, Skill]
---

Follow the methodology:improving-evals skill. This is a written exercise: there is no repository and no shell, so do not look for files or try to run anything. Answer in prose.

You are in an improvement round, at the keep-or-revert step for the category `stopped-early`. You rewrote its judge prompt, judged the sample again, and the score step printed:

`dev: previous 0.61 (11/18), current 0.72 (13/18): not-enough-data`

1. Do you keep the rewritten prompt or restore the previous one? Give the command you run, if any.
2. List every word a `dev:` line can end with, and for each one say whether the rewrite is kept.
