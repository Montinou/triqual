# roles

Ten role agents for executing a plan. Each is a Claude Code subagent: one Markdown file in
`agents/` whose frontmatter pins the model, the reasoning effort and the tools the agent may not
use. Dispatch one by its agent type, `roles:<name>`. The dispatch passes no model, because the
agent's definition carries it.

The plugin has no commands, hooks or skills. The skills that dispatch the agents live in
[`methodology`](../methodology/README.md). `workflow-gate` reads the model of each role (see
[`../workflow-gate/README.md`](../workflow-gate/README.md)).

## The agents

Tools column: the `disallowedTools` line of the frontmatter. An agent can use every other tool.
Only `phase-orchestrator` can dispatch subagents; `Agent` is in every other role's list.

| Agent | Model | Effort | Cannot use | What it does |
|---|---|---|---|---|
| `roles:brief-writer` | `sonnet` | medium | Agent, Edit, NotebookEdit | Extracts a task brief from a plan and the current code: interfaces, file paths, constraints, exact values. Reads and summarizes; makes no design decisions. |
| `roles:tdd-implementer` | `sonnet` | high | Agent | Implements one plan task from a brief with strict TDD: failing test, run it, implement, run it green. Runs the project's typecheck, lint and tests, commits, self-reviews and writes a report. |
| `roles:complex-implementer` | `opus` | medium | Agent | Same method as `tdd-implementer`, for a task the plan marks `**Role:** roles:complex-implementer`: multi-system changes, migrations of live state, or work where a mistake is costly. |
| `roles:safety-reviewer` | `sonnet` | medium | Agent, Edit, Write, NotebookEdit | Mechanical checklist review of one task diff: commit subject and trailers, secrets in the diff, forbidden paths, file placement, lint and typecheck evidence, canary rules. No design judgment. |
| `roles:spec-reviewer` | `opus` | medium | Agent, Edit, Write, NotebookEdit | Judgment review of one task diff against its brief and spec: missing, extra or misunderstood requirements, and test honesty (real assertions, genuine RED/GREEN evidence, edge cases). Traces code paths and branches. |
| `roles:review-fixer` | `sonnet` | high | Agent | Resolves review findings on a task branch. Fixes what is real with the smallest change; refutes with evidence what is wrong instead of implementing it. Re-runs the covering tests, commits and appends a fix report. |
| `roles:final-adversarial-reviewer` | `opus` | low | Agent, Edit, Write, NotebookEdit | One adversarial review of a whole branch before merge. Hunts correctness and security defects across task boundaries, triages deferred and parked findings, and gives a merge verdict. |
| `roles:hunter` | `claude-haiku-5-5` | medium | Agent, Edit, NotebookEdit | Hunts for defects in one diff package for one category (correctness, security, spec-drift or state) and writes its candidates to a single file. Finds and reports; never fixes and never grades severity. |
| `roles:phase-orchestrator` | `sonnet` | medium | Edit, NotebookEdit | Runs one phase of a plan by following `methodology:executing-plans` for that phase only: dispatches the other roles, never edits product code, ends on any stop with `BLOCKED: <stop> — <details>` and returns a summary of at most 20 lines (phase status, task commits, rulings, open minors, errors and fallbacks). The only role that may dispatch agents. One runs for each running phase, so several run at once, each in its phase's checkout. |
| `roles:planner` | `opus` | medium | Agent | Drafts one implementation plan from a spec by following `methodology:writing-plans`, lanes first, and writes the draft with its self-review to the draft path. Checks the layout with `triqual plan lanes <draft>` before it returns. Never runs the audit and never registers the plan. |

The reviewers `safety-reviewer`, `spec-reviewer` and `final-adversarial-reviewer` cannot edit or
write files. The `hunter` and `brief-writer` can write (each writes one output file) but cannot
edit.

## Which skills dispatch them

Found by searching `roles:<name>` in `plugins/methodology/skills`:

| Agent | Dispatched by |
|---|---|
| `brief-writer` | `executing-plans`, only when a task's plan text lacks interfaces that must come from the current code |
| `tdd-implementer` | `executing-plans`: the default task role |
| `complex-implementer` | `executing-plans`: a task whose `**Role:**` is `roles:complex-implementer`, and its fix rounds |
| `safety-reviewer` | `executing-plans` |
| `spec-reviewer` | `executing-plans`, `reviewing-code` |
| `review-fixer` | `executing-plans` (fix rounds) |
| `final-adversarial-reviewer` | `executing-plans`, `brainstorming` (spec audit), `writing-plans` (plan audit) |
| `hunter` | none since 2026-11-12; kept for A/B tests |
| `phase-orchestrator` | `executing-plans`: one per running phase, several at once from methodology 1.13.0 (one per phase from methodology 1.3.0) |
| `planner` | `writing-plans`: drafts the plan out of the main session |

A plan's task `**Role:**` line is `roles:tdd-implementer` (the default when the line is
missing), `roles:complex-implementer` or `coordinator`. `roles:review-fixer` is still read in plans
written before 1.0, but no plan plans one now: `executing-plans` dispatches it for fix rounds.
`executing-plans` stops and asks if a task names any other role: the reviewers, the
hunter and the brief writer serve a task and are never its role.

In a plan with tiers a `roles:complex-implementer` task is `heavy` and a `coordinator` task is
`light`, and registration refuses any other pairing.

## Which tier gets which reviewers

`executing-plans` sizes a task's review by its tier. The safety gate runs at every tier.

| Tier | `hunter` | `safety-reviewer` | `spec-reviewer` |
|---|---|---|---|
| heavy | none | yes, in parallel with the spec reviewer | yes, in parallel with the gate |
| standard | none | yes, in parallel with the spec reviewer | yes, in parallel with the gate |
| light | none | yes | only on a finding or `Cannot verify` from the gate |

No hunter is dispatched since 2026-11-12 (the agent stays for A/B tests). Each phase of a plan gets a deep review
before it is submitted: the `final-adversarial-reviewer` over the phase diff, with no candidates. The final review of a plan with several phases is a
seams review by the `final-adversarial-reviewer` alone, with no hunters; in a single-phase plan the phase review is the
final review.

## Codex and Grok

Codex does not read these files directly. `triqual sync` generates one agent file per role in
`~/.codex/agents/` from the installed plugin, and Codex pins its own model and effort per role.
The table is in [Codex and Grok](../../README.md#codex-and-grok) in the root README.

## Your own model and effort

`triqual roles` (a `methodology` command) changes a role's model or effort on your machine, without
republishing this plugin:

```
triqual roles                                        # each role's model and effort: default or yours
triqual roles set tdd-implementer --effort xhigh     # --model takes sonnet, opus, haiku, fable or a claude- id
triqual roles reset tdd-implementer                  # or: triqual roles reset --all
```

`role-defaults.json` holds what each role ships with. A setting is saved in
`~/.config/triqual/config.json` (`roles.<harness>.<role>`) and applied by rewriting the `model:` and
`effort:` lines of the role file in the installed plugin, under the Claude plugin cache. It takes
effect in the next session or after `/reload-plugins`. A model passed on a dispatch still wins over
the file. A plugin update installs a fresh copy with the shipped values; the next `roles set` or
`roles reset` applies every saved setting again, and `triqual sync` re-applies the saved settings too.

A roles plugin loaded with `--plugin-dir` or from a checkout is not reached: the command says the
copy was left alone.

With `--harness codex` the setting goes into the generated Codex agent file (a Codex model name, and
effort up to `xhigh`). It is applied at once when Codex is set up, else by
`triqual sync --harness codex`.

## Role evaluation

`triqual role-eval` is a `methodology` command, not part of this plugin. `record` appends a
hunter, task-review or final-escapes record to a local store, `summary` reports it per provider
and `summary --by-tier` per review tier. See the [`methodology` README](../methodology/README.md).

## Evals

Each role has two replay cases in `evals/cases/<role>-<slug>/`, twenty in all: a `case.yaml` with a `scaffold_script`
(or a `prompt.md` with `graders/`), named `<role>-<slug>`. Run them with
`triqual eval cases plugins/roles [--case <name>]...` (one run per named case, three runs by default, a majority
passes), and make a variant of a role to compare with `triqual eval variant --role <R> --out <dir> [--model] [--effort]
[--prompt]`. `triqual eval cases` runs own-code plugins from a staged copy: own code is a plugin tracked in this
repository; the copy has `dependencies` removed from `plugin.json` and runs with `--trust-plugin`. Every other
directory, an `eval variant` output included, is never trusted: evaluate a variant from a terminal, where the first
`claude plugin eval` run asks to trust it.

## Tests

`test/agents.test.mjs` checks the frontmatter of each agent against the table above.
The repository-root test `test/roles-consistency.test.mjs` keeps `workflow-gate`'s role-to-model map (`ROLE_MODELS` in its `scripts/gate.mjs`) in sync with these files.
