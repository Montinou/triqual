---
name: auditing-performance
description: Use when your human partner asks for a performance, cost or speed audit of the triqual plugins, the roles, or the execution workflow ("is the workflow optimized", "why is it slow or expensive", "audit the roles", "repeat the audit"), or after a roles, tier or review change, to check what it did. Collects cost, latency, review-yield and hook numbers from the machine's transcripts and role-eval store, writes the report, and feeds what the audit could not measure back into this skill and the plugins.
---

# Auditing Performance

## Overview

Measure how the plugins and the execution workflow perform, report what the numbers show, and close the gaps in the
measuring itself. Two things improve on every run: the plugins (through the recommendations) and this skill (through
the gaps it could not close). Evidence before opinion: every claim in the report names the dataset it came from or is
listed as unverified.

## The run

1. **Pin the scope with your human partner.** The window (default: the last 10 UTC days against the 10 before), the
   project text (default `triqual`), and the change under test, if any (a version, a tier rule, a model switch).
   Cost and role-eval are machine-wide: say so in the report.
2. **Collect.** Nothing else running (the hook timings need an idle machine). The script sits in this skill's `scripts/` directory;
   run it from the repository root:

   ```
   node <this skill's directory>/scripts/collect.mjs --out <scratchpad>/data --days 10 --hooks
   ```

   It writes `cost_by_role`, `controller_sessions`, `latency`, `tier_by_day`, `escapes`, `hunter_yield`, `eval_report`,
   `eval_sessions` and `hooks` as JSON. Cross-check once: its `cost_by_role` totals per period equal `triqual cost --since .. --until .. --project ..`.
   A mismatch is a bug in the script: fix it before reporting. Then check that every model in the transcripts has a
   row in `cli/lib/prices.json` and that its prices match the current list: a model missing there is dropped from
   every total without a warning. For the machine-wide view, run it again with `--project -` (every project directory
   name contains a dash).
3. **Read the numbers, in this order**, and say for each what it does and does not show:
   - **Cost by role and period.** Which line is largest? Controller sessions: cache read, cache write and output share,
     average and peak context. Per-run cost of a role before and after a change, with the mix caveat.
   - **Latency.** Median and p90 per role, and the sum of review and fix agents against implementers. A p90 far above
     the median is a runaway, not a slow role.
   - **Tier mix and fix rounds by day.** The share of tasks that ended heavy against declared light. A change in how
     plans are written shows here first.
   - **Hunter yield by tier and category.** Important and critical findings per 100 runs, and precision. A category
     that yields almost nothing important is a candidate to drop; test it as an A/B, never by assumption.
   - **Hooks.** Blocking hooks against the node floor; anything async is CPU, not latency.
   - **Experiments**, the `eval_report` and `eval_sessions` datasets (see the eval step below).
   - **Escapes**, the `escapes` dataset: what the phase and final reviews caught that the task reviews did not, per
     task reviewed, by window, tier and severity (`triqual role-eval summary --by-tier` gives the all-time totals).
     This is the evidence for or against lighter task review.
4. **Check what you are told.** When your human partner states a practice ("I force every task light"), find it in the
   data (declared against effective tier by day) before building on it. When the data contradicts a belief, or a
   belief contradicts the data, say which and show the rows.
5. **Write the report** with the sections below, then publish it as a dashboard artifact (next section).
6. **Close the loop on the skill.** List every number you could not get. For each, either extend `collect.mjs` now
   (small) or add it to the plan as a task (larger). Update **Standing gaps** below: remove what is now measured, add
   what is new. Do not leave a gap only in the report.
7. **Record.** In a repository with strict tracking, add the progress entry for the run (`triqual tracking add`).

## The eval step

The collector writes the experiments as two datasets: it runs `triqual eval sessions --json` first, from the start of the
early window (the sessions of both windows: `sessionId`, `project`, `start`, `usd`, `turns`, `ctxPeak`, `compactions`,
`idleRewrites`, `stopHookBlocks`, `arm`, `contaminated`; it refreshes the sessions store), then
`triqual eval report --json` (the rows, one per experiment and arm, each with its `experiment`), which scores that
refreshed store. Run `triqual eval report --json` once yourself to read
which experiments are active. A command that failed leaves its dataset empty and a line on stderr: say so in the
report instead of reading an empty dataset as no experiments. Upload both datasets to the existing audit dashboard
with the others, and give the report a section per active experiment: its arms, units counted and excluded, healthy
rate, cost median, the difference with the control and the verdict, each tied to its `eval_report` rows, with the
`eval_sessions` rows behind them.

## Role calibration

Two replays calibrate the roles, each for its own roles:

- `review-fixer`, `safety-reviewer` and `tdd-implementer`: slice replay. `triqual eval slices round --budget <usd> --paid`
  runs harvest, run, grade, validate and report for the roles of `slice-roles.json` (or run them one by one:
  `triqual eval slices harvest`, `run`, `grade`, `report`). Each arm replays the role's next turn at its decision
  points against the control, a code check or a pairwise judge grades the pairs, and the report gives each role and
  arm a decision with the noise floor. A change of a role's model or effort cites the slices report file
  (`<evals>/slices/reports/<at>.json`) and the rows its decision used. `round` itself pushes a branch and opens a draft
  effort PR citing the report file for each non-inferior cheaper arm, and never merges. An audit opens no PRs when it
  runs the steps alone (`harvest`, `run`, `grade`, `validate`, `report`; `run` and `grade` still spend the paid budget):
  run `round` only when the owner asked for effort PRs. Before the first paid round, calibrate the judge once:
  `triqual eval review serve --slices` (the owner labels pairs blind), then `triqual eval slices validate`, which must
  report the judge usable.
- Reviewer roles (spec-reviewer, hunters, final-adversarial-reviewer): the diff-only reviewer replay. Sample commits,
  give each setting's reviewer the diff only, and have one judge score the pooled findings; the two prompts are
  `references/replay-review-prompt.md` and `references/replay-judge-prompt.md`, and the script is `scripts/replay.mjs`.

The method, the results tables and the decisions of the 2026-10-29 calibration are in `references/calibration.md`.
Compare any new run with its numbers, per run and per task.

## Report sections

1. Executive summary: at most five findings, each with its number.
2. Plugin-by-plugin overhead: hooks, context weight (size of the skills and rules loaded per session).
3. Cost: where it goes, by role and period; the controller apart.
4. The change under test, claim against evidence, with a status of confirmed, plausible or unverified.
5. Recommendations, ordered by value, each tied to a dataset.
6. Gaps: what was not verified and why.

## Publishing

Publish the datasets and the page as a Dashboard artifact, never a hand-written page (see the Artifact tool's
quickstart for a recurring report). The first audit is at https://claude.ai/artifact/3binYqGoCgV2if4P4NdxdU. On a repeat run, read it, upload the new JSON
files as assets and update each `datasets/<id>` document's `source.url` and `updated`, rather than creating a
new one, so the link and the history stay. The numbers on the page come from the dataset files; prose carries no
figure that is not marked to a dataset. Say at the end that the report is private until your human partner shares it.

## Standing gaps (update on every run)

- Why a task was raised: the reasons live only in workspace ledgers that are deleted at finish. Needs the reason in
  the `task-review` record.
- Cost per task and per tier: cost is by role, review yield is by task, and nothing joins them.
- Phase-level hunter yield: `role-eval summary` reports the task-level records only.
- Prices: `cli/lib/prices.json` carries a "cached" date (re-checked 2026-11-12); re-check it against the list before
  quoting dollars. A model it lacks is still dropped silently by `triqual cost` and the collector.
- Wall-clock: latency is the sum of agent durations, and parallel agents overlap.
- Escapes are dated by the review that found them, not by the task's own review; a task near a window edge can land in
  the other window.
- Hook timings need an idle machine; the 2026-11-12 run was taken under load (load average 6 to 11).

The roles calibration of 2026-10-29 (`references/calibration.md`) replaced the model-quality gap with what the replay
could not answer:

- Fixer, safety gate and implementer model and effort: checked by slice replay (Role calibration); no round has a
  report yet.
- Planted-defect recall (judge recall on seeded defects): not run; the seeder exists.
- The judge is Opus: it may favour Opus findings; no second judge model was used.
- Reviewers saw the diff only, not the plan or the code around it.
- Sample size: 8 commits from a few repositories; 2 phase diffs.

## What the audit has found so far

Keep this short and dated; it is the baseline the next run compares against.

- 2026-10-28 (windows 10-09..10-18 and 10-19..10-28): total estimated spend fell from $665 to $378; the controller
  is the largest line; review and fix agents took more agent-hours than implementation; spec-drift and state hunters
  yielded little at the task level; tasks declared light rose sharply from 10-27 with fix rounds per task falling.
  the generic-agent runs were deliberate one-off background jobs started from the main session, not part of the plan
  loop.
- 2026-10-29 (roles calibration, `references/calibration.md`; 365 task reviews at or after 2026-10-20 and a replay
  of 8 commits): on the replay, the Opus spec-reviewer reached recall 0.67 at precision 0.65 against 0.26 and 0.64
  for Sonnet, so the spec-reviewer moved to Opus; the Haiku hunter reached recall 0.41 (precision 0.35) and 0.47
  (precision 0.75) in its two prompt variants and stays, with one `correctness` hunter at the phase review and a
  `security` hunter only when the phase diff touches a sensitive path. The final adversarial reviewer at effort low
  reached recall 0.70 against 0.80 at medium on 10 real defects, so it stays at low. The implementer passed 7 of 10 and 6 of 8 tests at effort high, so it stays at high. Review tiers: heavy 0.46 fix rounds
  per task, standard 0.08, light 0.02, no task hit the 5-round breaker. Baseline for the next run.
- 2026-11-12 (windows 10-24..11-02 and 11-03..11-12; prices corrected first: Fable 5.2 was missing, Sonnet 5.5 cache
  read was double the list): triqual spend fell from $196 to $130 over 379 and 308 tasks reviewed; the controller is
  still the largest line (45% of the latest window, costliest session $41 at 327K average context). Review and fix
  agents took 2.5 agent-hours against 7.2 for implementers, the reverse of 10-28. Orchestrator p90 97 min against a
  32 min median. Escapes per task fell for heavy (0.92 to 0.24) and standard (0.67 to 0.25) but not for light (1.12
  to 0.60, important 0.16 to 0.17). Machine-wide, generic agents launched with an Opus override cost $6.97 a run
  against $1.39 on Sonnet ($160 in the latest window); enforcing Sonnet with a hook was declined by the owner. The
  looser tiers of 2026-11-10 have too little data to judge.

## Red flags

| You think | In fact |
|---|---|
| "The totals went down, so the change worked" | Work volume differs between windows. Compare per run and per task. |
| "A cheaper role is a better role" | Cost is measured here; quality is not, unless the escapes say so. |
| "I can call the hunter or tier cheap, drop it" | Show the yield rows, and propose an A/B. |
| "The report is the deliverable" | The gaps list and the collector are, too. |
