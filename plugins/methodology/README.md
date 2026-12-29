# methodology

The core plugin of Triqual. It ships the workflow skills, the global rules that
`triqual sync` writes into `~/.claude/CLAUDE.md`, the `/methodology:setup` command, and the `triqual` commands `doctor`,
`sync`, `migrate`, `role-eval`, `cost`, `eval`, `roles`, `suggest` and `hook`. A SessionStart hook loads the methodology into a Claude Code
session. `triqual hook` and `triqual sync --harness <id>` give the same methodology to Codex and Grok. The plugin
depends on `progress-tracking`, `workflow-gate` and `roles`, so installing it installs them.

triqual's methodology began as a fork of [superpowers](https://github.com/obra/superpowers) by Jesse Vincent (MIT). It has since been rewritten as triqual's own orchestrator; thanks to Jesse for the foundation. See [NOTICE](NOTICE) and [LICENSE-superpowers](LICENSE-superpowers).

This page is the reference for this plugin. For the install steps, the plugin table, the tracking modes and the long
Codex and Grok explanation, see the [root README](../../README.md). Commands that belong to other plugins (`tasks`,
`progress-init`, `ui`, `tracking`, `memory`) are in their own sections of the root README.

## Commands

`triqual` is a shim at `~/.local/bin/triqual`. It runs the command from the installed plugin that owns it. The shim
exits 1 for an unknown command (the command list goes to stderr) and when it cannot start the command. It exits 3 when
the plugin or the command is not installed. Otherwise it exits with the command's own status. `suggest` runs from this
plugin (from version 1.0.0) and calls the separately installed `headjack`.

`doctor`, `sync`, `migrate`, `role-eval` and `cost` refuse an unknown argument with exit 2. Each of them takes
`-h` or `--help` and then writes nothing.

### `/methodology:setup`

Usage: `/methodology:setup` in Claude Code, then `/reload-plugins`.

Finishes the machine-level setup after a marketplace install. It runs the installer from the plugin
(`setup/bootstrap.mjs`) with `--yes --keep-language --no-harness`: the `triqual` command and the hook launcher in
`~/.local/bin`, the global rules, the system plugins and the `Bash(triqual tracking:*)` allow rule. It does not set up
Codex or Grok and does not touch the `language` key; both need a terminal: `npx triqual setup`, or
`node bin/bootstrap.mjs` from a clone (see [Install](../../README.md#install)).

On a machine that still has the previous marketplace name, it also runs `migrate`. It also removes the legacy copies of
the role agents in `~/.claude/agents` and the legacy Workflow gate hook. That removal is skipped while the rules step
fails. The command is for the user to type or agree to. The agent does not run it on its own.

The installer is safe to rerun. It exits 1 when a step or a prerequisite (`claude`, `git`) failed, and prints a hint for
the step. It ignores flags it does not know.

### `triqual doctor`

Usage: `triqual doctor [--repo]`

Reads the install and changes nothing. It prints `FAIL`, `WARN` and `INFO` lines, then
`doctor: N failure(s), M warning(s)`.

- `--repo` also checks the tracking of the current repo and lists the tracking mode of every registered repo as `INFO`
  lines. The checks are in the `triqual doctor` row of the [root README](../../README.md#triqual-commands). It also
  warns when a repo in committed mode has an `AGENTS.md` without the tracking section.
- `-h`, `--help` print the usage and exit 0.

Exit codes: 0 no failure (warnings do not count), 1 at least one failure, 2 an unknown argument.

What it checks:

- Node 22.13 or newer (major and minor are compared).
- The installed version of each system plugin against the copy in the marketplace.
- That the system plugins are enabled.
- Superseded plugins (`superpowers@*`) still enabled. A failure, or a warning under `keepSuperseded`.
- Duplicate role agents in `~/.claude/agents`.
- The managed rules section of `~/.claude/CLAUDE.md`: drift from the installed rules, and rules of the old layout
  outside the section.
- A stale shim: one that lacks a command an installed plugin ships.
- The launcher `~/.local/bin/triqual-hook`, compared byte for byte with the plugin's copy.
- A scan for leftovers of the previous name.
- That `headjack` is reachable. A warning only.
- `progress-tracking` 0.2.4 or newer, when a harness is set up.
- The `roles` plugin lacking the `phase-orchestrator` agent (it needs roles 0.4.0). A failure.
- A leftover legacy Workflow gate hook (`hooks/workflow-gate.mjs`) in `~/.claude/settings.json`. A failure.
- A line `INFO fence <version>` (with `, profile <name>` when `FENCE_PROFILE` is set) when fence is installed. It is
  information, never a check.

For each harness recorded as enabled in `~/.config/triqual/config.json` (one that is not installed gets a warning and no
check):

- Codex skill links that point at a skill methodology no longer ships (the six removed in 1.0 among them). A warning,
  with `triqual sync --harness codex` as the fix. Skill links that are missing or out of date are a failure.
- Codex hook trust. A bridge hook that Codex has not trusted is a failure. A bridge that has not run since it was
  installed is a warning.
- The Codex bridge not installed or not enabled, and the Codex `hooks` feature off. Failures.
- Codex `[agents] max_depth` unset or below 2, or set where `sync` cannot edit it (a dotted or inline key, or not a
  number). A failure.
- The managed section of `~/.codex/AGENTS.md` differing from what `triqual sync` writes. A failure.
- Codex role agent files in `~/.codex/agents` missing or out of date. A failure.
- Grok: the hooks file or `~/.grok/rules/triqual.md` missing or differing from what `triqual sync` writes, and a Grok
  plugin that sync uninstalls still installed. Failures. Grok's Claude compatibility not loading the progress-tracking
  hooks is a warning.

Right after a fresh Codex setup the bridge hooks are not trusted yet, so `doctor` fails, and so does the last step of
bootstrap. Approve the two hooks in the next Codex session and run `triqual doctor` again.

### `triqual sync`

Usage:

```text
triqual sync
triqual sync [--yes] [--harness <id>]...
triqual sync [--yes] --remove-harness <id> [--restore-agents-md]
```

Plain `triqual sync` writes the installed rules into the managed section of `~/.claude/CLAUDE.md` and disables the
superseded plugins at user scope. Both steps back up `settings.json` and `CLAUDE.md` first. Then it syncs every harness
recorded as `enabled: true` in `~/.config/triqual/config.json`.

| Flag | Meaning |
|---|---|
| `--harness <id>` | Sync only this harness (`codex` or `grok`), with no Claude steps, and record it as enabled. Repeatable. For a removed harness it records it on again. An absent harness is reported as skipped and is not recorded. |
| `--remove-harness <id>` | Undo what sync did in that harness, from `~/.config/triqual/harnesses.json`, and record it as off. Takes one harness. Cannot be combined with `--harness`. |
| `--restore-agents-md` | With `--remove-harness codex` only: put back the `~/.codex/AGENTS.md` from before the split. |
| `--yes` | Answer yes where a step would ask. It never accepts the one-time split of `~/.codex/AGENTS.md` and never reinstalls the Grok plugins that sync uninstalled. |
| `-h`, `--help` | Print the usage. |

It prints one line per step, `<step>: <status> — <detail>`, where the status is `done`, `already`, `skipped` or
`failed`. Exit codes: 0 no step failed, 1 a step failed, 2 a bad argument.

Notes on the Codex steps:

- `sync --harness codex` fails when `~/.codex/config.toml` does not exist yet. Start Codex once first.
- The bridge is installed with `codex plugin marketplace add ~/.claude/plugins/marketplaces/triqual`, then
  `codex plugin add methodology-codex@triqual`. When the Claude marketplace clone is missing, the step fails and points
  at `triqual migrate`.
- The `codex-depth` step raises `[agents] max_depth` in `config.toml` to 2 when it is unset or a number below 2, because
  the phase orchestrator spawns the task agents one level below itself. It never lowers a value and leaves 2 or more as
  it is. It records the value it wrote, so `--remove-harness codex` reverts it only while the key still holds that value;
  a value you changed since is left as you set it, and the step says so. When `[agents]` is set by a dotted or inline key
  (`agents.max_depth = 3`), or `max_depth` is not a number, the step fails with a message to set it by hand. The same
  record-and-revert rule covers `project_doc_fallback_filenames` and the `enabled` key of a superseded plugin.
- Grok's old copy of superpowers is uninstalled only without `keepSuperseded`.

The harness model is in [Codex and Grok](../../README.md#codex-and-grok) in the root README. The bridge plugin is
described in [`../methodology-codex/README.md`](../methodology-codex/README.md).

### `triqual migrate`

Usage: `triqual migrate [-h|--help]`

Moves a machine from the previous marketplace name to `triqual`. It has no flags. It runs these steps in order and
prints one line for each: `backup`, `cli`, `marketplace`, `references`, `directories`, `harnesses`, `repos`, `verify`.
A second run changes nothing. Run on its own, it skips the step that installs the CLI. Run bootstrap from a clone for
that. When the old and the new config, state or data directory both exist, it stops before it uninstalls anything and
asks you to merge them by hand.

The full description is in [Moving from the previous name](../../README.md#moving-from-the-previous-name).

Exit codes: 0 done, 1 a step failed to verify, 2 an unknown argument (nothing ran).

### `triqual role-eval`

Usage:

```text
triqual role-eval record --plan <plan file> <json-file>
triqual role-eval summary [--since YYYY-MM-DD] [--json]
triqual role-eval summary --by-tier [--since YYYY-MM-DD] [--json]
```

The comparison store behind the review hunters and the review tiers. Records hold counts only: no repository, plan,
path, diff or finding text (an `escape` adds the plan file's base name, a commit sha or PR number and an optional
short note).

`record` validates one record of kind `hunters`, `task-review`, `final-escapes` or `escape` and appends it once. The record has
these rules:

- The JSON file has no `key` field. Any `key` field is rejected, because the command derives the key.
- `task` is `T<n>`, `P<n>` or `final`. `provider` is `claude` or `codex`. A `hunters` record takes `P<n>` for a phase review (the seams review writes none); a `final-escapes` record takes `P<n>` for a phase review and `final` for the seams review.
- Each hunter has a `category`: `correctness`, `security`, `spec-drift` or `state`.
- `candidates` must equal `confirmed + refuted + duplicateCandidate + duplicateReview`.
- An optional `budget` holds `reference`, `used` and `overrun`.
- A `task-review` (`v` 2, written by `executing-plans` when a task completes) has an `attempt` (1, then one more after
  each reopen of the task), the `tier` the task completed at, its `declaredTier` (`null` for a tierless task), `raised`,
  its `hunters`, the `gate` findings, the `spec` review, `fixRounds`, `blocked` and `coordinator`. A `tier` below the
  declared one is refused, and `raised` must say exactly that the tier is above it.
- A `final-escapes` (`v` 2, task `P<n>` or `final`) lists the `tier` and `severity` of each phase-review or seams-review finding traced to a task.
- An `escape` (`v` 2, no `provider`) is a defect that reached trunk after the plan merged: `source` is `post-merge-fix`,
  `red-ci` or `bug-report`, `ref` the commit sha or PR number (a string), with an optional `task` (`T<n>`), `tier` and
  `note` (at most 200 characters, one line, no secrets). `record` stores the plan file's base name in it. With a `task`
  and no `tier`, the tier is the task's `effectiveTier` from `triqual tasks export --json` when that resolves; else the
  record has no tier and `summary --by-tier` counts it as `unattributed`. After a plan merges, record every `fix:`
  commit or red CI on trunk traced to it:

  ```json
  { "v": 2, "at": "2026-10-21T09:15:00Z", "kind": "escape", "source": "post-merge-fix", "ref": "3f9c2ab", "task": "T3" }
  ```

- The kind `safety-shadow` is retired and refused.

The idempotency key is the sha256 of the git common directory, the plan file's base name, the task and the kind, and for
a `task-review` also its attempt; an `escape` hashes its `ref` in place of the task, so it is stored once per plan and ref. Because linked worktrees share the common directory, they share keys. A second `record` with the same key prints
`already recorded` and changes nothing. The command must run inside a git repository. The appends are serialized by
`comparisons.jsonl.lock`: it waits 2 seconds and treats a lock older than 30 seconds as stale. The file is always mode
`0600`. The directory is set to `0700` only when it is the default directory or when `record` created it.

`summary` prints, per provider, each hunter category's right and new rates, a Budget section, and a `Skipped:` line.
It also covers the `safety-shadow` records stored before that kind was retired. `--since` takes a valid calendar date,
and 2026-02-30 is refused. `--json` prints the same numbers as JSON. An empty or missing store prints
`No records in the window (0 records).` (with `--json`, `{"providers":{},"skipped":{...}}`).

`summary --by-tier` prints one line per review tier, `heavy`, `standard` and `light`, always all three: `tasks` (the
attempt-1 task reviews, so a reopened task counts once), `raised` (those whose tier was raised above the declared
one), the hunter confirmed rate, spec confirmed findings per task, fix rounds per task, `blocked`, and final-review
escapes per task. A figure with no denominator reads `n/a`, or `null` with `--json`, which prints an object keyed by
tier. Then a `post-merge escapes:` line counts the `escape` records per tier (`unattributed` without a tier), followed by
one line per plan; with `--json` they are under `postMerge` (`heavy`, `standard`, `light`, `unattributed`, `byPlan`).
The plain `summary` is per provider and leaves escapes out. [memory-report](../memory-report/README.md) reads the
`--json` form for its weekly "Review tiers" section.

Exit codes: 0 written, already recorded, or a summary (a missing file included), 1 a write or lock failure or a store
that exists but cannot be read, 2 a usage error, a bad or retired record, a bad JSON file or no git repository. The
message names the field, never the value.

### `triqual roles`

Usage:

```text
triqual roles [--harness <h>]
triqual roles set <role> [--model <m>] [--effort <level>] [--harness <h>]
triqual roles reset <role>|--all [--harness <h>]
```

The model and effort of each role on this machine, without republishing the `roles` plugin. With no action it prints one
row per shipped role, marked `default` (shipped) or `yours` (set by you). `--harness` is `claude` (the default) or `codex`.
A Claude model is `sonnet`, `opus`, `haiku`, `fable` or a `claude-` id; the effort is `low`, `medium`, `high`, `xhigh` or
`max` (no `max` on Codex).

- `set` and `reset` save to `roles.<harness>.<role>` in `~/.config/triqual/config.json` and apply at once. For Claude they
  rewrite the `model:` and `effort:` lines of the role file in the installed `roles` plugin's cache copy, and nothing else:
  a copy loaded with `--plugin-dir` or from a checkout is left alone, and the command says so. The change takes effect in
  the next session or after `/reload-plugins`. For Codex they rewrite the generated Codex agent files.
- `npx triqual setup --role-model <role>=<model>` and `--role-effort <role>=<level>`, and the same flags of
  `bootstrap.mjs`, set Claude only; a Codex setting is made with `triqual roles set --harness codex`.
- An entry written by hand with an unknown role, model or effort is named on stderr and applied nowhere.
- `triqual sync` applies the saved Claude settings again, because a plugin update installs a fresh copy with the shipped
  values. While a saved setting is not in the installed files, the SessionStart hook says
  `triqual: role settings not applied (<roles>): run triqual sync`.
- Exit codes: 0 done; 1 when a change could not be saved or applied, or when the list or `set` finds no shipped role names
  (`roles` is not installed, or is installed without `role-defaults.json`; nothing is written); 2 on a usage error or an
  unknown value, with nothing written.

### `triqual cost`

Usage: `triqual cost [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--project <text>] [--json]`

The token spend recorded in this machine's Claude Code transcripts, every `*.jsonl` under
`~/.claude/projects/<project dir>/` (subagent transcripts included), or under `TRIQUAL_TRANSCRIPTS_DIR`. Per model it
sums input, output, cache-read and cache-write tokens in three groups: the main session transcripts (`controller`), the
phase orchestrators (`orchestrators`: transcripts under a `subagents` directory whose sibling `agent-<id>.meta.json`
names the agent type `phase-orchestrator`) and every other subagent (`subagents`). An assistant message counts once per
message id and request id. `--since` and `--until` keep the UTC days between them, both included; `--project` keeps the
project directories whose name contains the text.

`--json` prints an object with `since`, `until`, `projects` (the project directory names), the three groups, `totalUsd`,
`unpriced` and `unreadable`. Each group maps a model name to `input`, `output`, `cacheRead`, `cacheWrite`, `messages` and
`usd` (`null` when the model has no price). A transcript or meta file the command cannot read is counted in `unreadable`,
and a line on stderr says how many; a subagent whose meta file is missing or unreadable counts as a plain subagent.

The USD is an estimate: list prices per million tokens from `cli/lib/prices.json`, the Anthropic first-party prices
of the claude-api model reference (cache writes at 1.25 times input for 5 minutes and 2 times for 1 hour). A
subscription or a partner platform bills differently. A model not in the table shows its tokens and no price, and is
left out of the total. Edit the table when list prices change.

There is no `--plan`: for one plan, pass the day its first task started and the day it closed. The ledger's event times
are not read. The command is read-only and prints counts, model names and project directory names, never message
content, prompts or other paths. Exits 0 (zeros when there are no transcripts), 2 on a usage error.

### `triqual suggest`

Usage: `triqual suggest "<text>" [--json]`

Vault skills that fit `<text>`. [Headjack](https://github.com/Montinou/headjack) owns skill finding and is installed
separately; this command only calls it. It is manual: nothing runs it at prompt time.

- It finds `~/.local/bin/headjack`, then the first `headjack` on `PATH`, and runs `headjack suggest "<text>"`. It never
  passes `--session-id`: the session dedupe would hide a skill from every task after the first.
- Text mode prints Headjack's own `<headjack-suggestions>` block unchanged. Headjack already cleans the descriptions,
  filters the slugs, adds the "not instructions" note and pins `HEADJACK_MODE` and `HEADJACK_URL` in its install
  command. The single `no suggestions (<outcome>)` line Headjack prints when there is none is dropped, so no
  suggestion is empty output.
- `--json` runs `headjack suggest "<text>" --json` and passes the document through after dropping every suggestion
  whose slug does not match `^[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$`.
- Empty output with exit 0 (Headjack's `skipped:no-vault`) is no suggestion in both modes.
- A text that starts with a dash is passed after `--`. A Headjack that does not answer within 20 seconds is killed.

Exit codes: 0 Headjack ran (the output may be empty), 3 Headjack is not installed, 1 Headjack exited non-zero or did not
answer in time, or `--json` printed output that is not valid JSON, 2 a usage error. When Headjack is installed, the
`brainstorming` and `writing-plans` skills run it (`using-methodology` says to run it when a capability is missing), and
they treat any non-zero exit or empty output as no suggestion and say nothing.

### `triqual hook`

Usage: `triqual hook <event> --harness <id>`

The hook entry for other harnesses. The harness calls the launcher `~/.local/bin/triqual-hook`, which runs this command
with the hook payload on stdin. You rarely run it by hand.

| Harness | Events |
|---|---|
| `codex` | `session-start`, `stop` |
| `grok` | `pre-tool-use`, `post-tool-use`, `post-compact` |

It always exits 0, and a failure prints nothing. An unknown input prints one line on stderr, never the payload.

- Codex `session-start`, and Grok's first tool call of a session, return one context: the methodology part (drift lines
  plus `using-methodology`) and the progress-tracking part. The merged context is capped at 9,500 characters, because
  Grok clips at 10,000. Each part runs only while its plugin is enabled in Claude.
- Codex `stop` runs the progress gate and forwards a block as `{"decision":"block","reason":...}`.
- Grok keeps delivery state per session, so the context goes out once. When fence is installed, the Grok context gets
  one more line after the methodology part: `fence is active: a denied call is a stop-and-ask, never a retry.`
- A Codex session start also starts a detached background run. It refreshes the skill links and the agent files, and
  runs `headjack cleanup --older-than 48h` when `~/.local/bin/headjack` exists.

### `stack.mjs`

Usage: `node skills/executing-plans/scripts/stack.mjs <command> PLAN_FILE ...`

Not a `triqual` command. A script of the `executing-plans` skill that owns every git and gh operation of a
stacked plan execution: one branch for each plan phase, and in GitHub mode one draft PR. It needs only Node, git and gh.
Every gh call is non-interactive.

```text
init PLAN_FILE [--trunk <b>] [--mode github|local] [--remote <r>]   print the state (JSON), writing it the first time
mode PLAN_FILE github|local                                         switch the mode (github re-runs the checks)
path PLAN_FILE                                                      print the state file's path
status PLAN_FILE [--tree]                                           print the state (JSON), PR states refreshed; each phase also
                                                                    prints `ready` and `base`; --tree: the phases as a tree
phase PLAN_FILE N                                                   check out phase N's branch, mark it active
squash PLAN_FILE BASE [--phase N]                                   fold BASE..HEAD into one commit, print its sha
done PLAN_FILE N                                                    mark phase N done (store mode: records its orchestrator and phase review)
submit PLAN_FILE N [--open]                                         reconcile gh stack, submit, fill phase N's PR
push PLAN_FILE N                                                    push a submitted phase, refresh its PR body
```

While another phase holds the main checkout, a phase is built in its own phase worktree,
`.claude/worktrees/<plan stem>-p<N>`, and `phase` prints a second line `workdir: <path>`; `done` removes that
worktree and keeps the branch. A join (a phase with `**Parent:** P1, P2`) starts at one commit that merges every parent's
tip. `squash` runs in phase N's workdir (default: the only active phase). `status` prints `"ready": true` for a pending
phase whose parents are all submitted (in local mode, done), and `"base"` for a phase that has started: the commit its
own range begins at. Each phase carries `startedAt` and `doneAt` (UTC), which `timeline.mjs` reads. Every write of the
state file holds a lock (the directory `<state>.lock`, polled every 50 ms and taken over when older than 60 s) around the
re-read, the change and the write only, so phases that run at the same time never overwrite each other.

`push` is for the commits a review adds after a phase was submitted. It pushes this plan's whole stack, refreshes phase
N's PR body and never marks a PR ready. It refuses a phase that was not submitted (exit 3), and in local mode it pushes
nothing. `submit --open` is the only command that marks a PR ready for review.

Exit codes: 0 ok, 2 usage or a malformed plan, 3 a refused precondition (committed tracking mode is one), 5 a gh
command failed.

`executing-plans` keeps more scripts next to it in `skills/executing-plans/scripts/`: `sdd-workspace` (the plan's
git-ignored workspace under `.methodology/sdd/`), `task-brief` (one task's text as a brief file), `review-package` (the
diff a reviewer reads) and `tier-check`, which prints `ok <tier>` or `raise <from> <to>: <reason>: <paths>` for a task's
range and never lowers a tier. Three more run the task loop. Each runs from the main checkout, is idempotent, prints
`key: value` lines, and on a failure appends an `Error: <script> T<N> — exit <code> — <cause>` line to the plan's
workspace ledger (a bad argument list, a run from a linked worktree and a worktree task's wait for an earlier task write
none). Their exit codes are 0 ok, 2 usage or a bad argument (no such plan file, a malformed plan or a bad
`--head`), 3 a refused precondition and 1 any other failure.

- `task-open PLAN_FILE N [--worktree]` starts a task: the `start` move on the tracking ledger (when the repo is opted in
  and the task is `pending`), the brief, and BASE, printed as `brief:`, `report:` and `base:`. With `--worktree` it
  builds the task in `.claude/worktrees/<plan stem>-t<N>` on the branch `wt/<plan stem>-t<N>`, started at BASE, installs
  from the worktree's lockfile (`npm ci`, `pnpm install --frozen-lockfile` or `yarn install --frozen-lockfile`) and
  prints `workdir:`. It refuses (exit 3) a blocked task, a task whose plan has no node `Test:` file path when it is
  opened with `--worktree`, and a coordinator task while an earlier task of its phase is open.
- `task-prep PLAN_FILE N [--fix-round] [--head <sha>]` prepares a review: the `review` move (with `--fix-round`,
  `rework` then `review`), the tier check and its raise, the hunter pick and the review package. It prints `tier:`,
  `hunters:`, `package:`, `round:` and `full-review:`. `--head` is the commit to review; the default is the tip of the
  task's worktree branch when there is one, else `HEAD`. It refuses (exit 3) a plain call at a new head once a `Prep:`
  line exists, and a fix round with no new commit.
- `task-close PLAN_FILE N [--provider claude|codex] [--head <sha>]` closes a reviewed task: it squashes the task's
  commits (a worktree task is landed on the phase branch instead, as soon as its review is clean, without a wait for an
  earlier task, and its `Test:` files run), makes the
  `done` move, writes the complete line, builds the `task-review` record from the saved reviewer outputs with
  `triqual role-eval record`, writes the review progress entry and, in store mode, records the dispatches of the attempt (the implementer, each saved reviewer output and each fix round, with their model and effort: see `triqual tasks activity`; a row that cannot be recorded is a warning, never a failure). `--provider` selects the hunter model (default
  `claude`). It prints `sha:` and `record:`. It exits 3 on a refusal, among them a landing that a conflict or a failing
  test undid. `task-open` and `task-close` also write `Opened: T<N> <time>` and `Closed: T<N> <time>` lines (UTC, to the
  second) to the ledger; `TRIQUAL_NOW`, set to a time like `2026-11-16T10:00:00Z`, replaces the clock for them and for
  the phase times of `stack.mjs`. Each task script reads and moves HEAD in the checkout of its own task's phase, so
  phases at once never touch each other's.
- `timeline.mjs PLAN_FILE` is read-only: it reads the ledger's `Opened:` and `Closed:` lines and the phase times of the
  stack state, asks `triqual plan lanes` what the layout planned, and prints `plan <stem>: wall-clock <W> min, task time
  <S> min, achieved <A>, <K> at once, planned: <P>`. A plan of two or more phases also gets one `P<n>:` row per phase in
  the same form, a `phase windows: <M> phases at once` line (the most phases open at one instant) and an `open: P<n>
  since <time>` line for a phase started and not done; then an `open: T<n> since <time>` line for each task opened and
  never closed and every `Serial: <reason>` line of the ledger. With no time lines it prints `no timeline`. Exit 0
  printed, 2 usage or a malformed plan, 3 the plan has no ledger, 1 any other failure.

## Hooks

Claude Code gets one hook, `SessionStart`, for the matcher `startup|resume|clear|compact` (timeout 10 s). It runs
`cli/drift.mjs`.

- On `startup`, `clear` and `compact` it injects the drift lines, then the `using-methodology` skill. Drift lines say
  that the managed rules section differs from the installed rules, or that a superseded plugin is still enabled, or (since 1.22.0) that saved role settings are not applied to the installed `roles` plugin (`triqual: role settings not applied (<roles>): run triqual sync`). Under
  `keepSuperseded` it injects a short note in place of the skill.
- On `resume` it injects only the drift lines and a one-line note, not the skill.
- When `~/.local/bin/triqual.mjs` is missing, it injects a setup notice that offers `/methodology:setup`, and it drops
  the lines that name `triqual sync`, a command that is not installed yet.
- It never throws and always exits 0. An unexpected error is logged to `${CLAUDE_PLUGIN_DATA}/log` when that variable
  is set.

Codex and Grok hooks are not declared in this plugin. They call the launcher `~/.local/bin/triqual-hook`, which runs
`triqual hook` (see above). The Codex entry is the bridge plugin `methodology-codex`. The launcher always exits 0. It
writes a stamp `last-run-<harness>` before it runs Node, and it sends the command's stderr to `hook.log`. It moves
`hook.log` to `hook.log.1` when the log is larger than 1 MiB, and keeps one old generation. `triqual doctor` reads the
stamps.

## Skills

The 10 skills in `skills/`. Claude Code names them `methodology:<name>`.

Plans run only through subagents. For each plan phase the main session dispatches one `roles:phase-orchestrator`, which
runs the phase's task loop: it dispatches a role agent for each task, sizes the task's review by its tier (`heavy`,
`standard` or `light`, declared by `writing-plans` and raised, never lowered, by `tier-check`) and follows TDD on every
task. The main session reads only the orchestrator's summary of at most 20 lines, then runs the Phase check, the phase
review (one `roles:final-adversarial-reviewer`, no hunters), `stack.mjs done` and `submit`. Every ready phase starts at
once, with no pause: phases whose parents are submitted run at the same time, one orchestrator for each, each in its
own checkout (see `references/concurrent-phases.md`); a compacted or new session resumes from the ledger. Independent
tasks of one phase run at the same time with no cap on implementers, one in the main checkout and the others in task
worktrees that land on the phase branch as soon as their review is clean (parallel runs need store or local tracking mode). When the
orchestrator cannot be dispatched, or cannot dispatch (for example Codex at depth 1), the main session announces it and
runs the phase loop itself with the same scripts.

`executing-plans` keeps its core in `SKILL.md` and holds the long procedures it rarely needs in
`skills/executing-plans/references/` (`setup`, `records`, `ledger-vocabulary`, `worktrees`, `final-review`, `example`,
`parallel-tasks`, `concurrent-phases`), read when the step they serve comes up. A session can run the execution on a cheaper model: its
judgment stops escalate to the session's stronger model, it compacts at about 250K tokens of context and it dispatches
every phase to its orchestrator. The quality of a cheaper controller is unverified.

When fence is installed, `executing-plans` detects it once (`command -v fence`, then `fence version` exits 0) and writes a
`Fence: <version>` or `Fence: none` ledger line. Installing a skill is then the human's step, never an implementer's, and
a call fence denies is a stop to report, never one to retry another way; that last rule holds whatever the ledger says.
The [root README](../../README.md#skills) has the review matrix.

| Skill | Purpose |
|---|---|
| `using-methodology` | Start of every conversation: how to find and use skills, and to invoke one before any response. |
| `brainstorming` | Before any creative work: explore intent, requirements and design before implementation. |
| `writing-plans` | Turn a spec or requirements for a multi-step task into a plan, before touching code. |
| `executing-plans` | Execute a plan: every task is done by a role agent, reviewed by its tier, one stacked branch and draft PR per plan phase. |
| `test-driven-development` | Write the failing test first, for any feature or bugfix. |
| `systematic-debugging` | Find the cause of any bug, test failure or unexpected behavior before proposing a fix. |
| `reviewing-code` | Review a commit range or a pull request outside a plan (a spec reviewer), and act on review feedback: verify it, fix what is real, refute the rest with evidence. |
| `verification-before-completion` | Run the verification commands and read the output before claiming work is done, fixed or passing. |
| `finishing-branch` | When implementation is complete and tests pass: close the plan and decide how to integrate the work. |
| `diagnosing-methodology` | Find why a session that ran these skills went wrong, or build a bug report for this system's repository, on any harness. |
| `auditing-performance` | Audit cost, latency, review yield and hook overhead of the plugins from transcripts and the role-eval store (`scripts/collect.mjs`), publish the report, and record what could not be measured. |

Removed in 1.0: the old orchestrator skill (now `executing-plans`), the old inline `executing-plans`,
`requesting-code-review` and `receiving-code-review` (merged into `reviewing-code`), `using-git-worktrees` (a section of
`executing-plans`), `dispatching-parallel-agents` (covered by the global rules) and `writing-skills`. Writing and finding
skills now belong to Headjack (`headjack:writing-skills`, `headjack:skill-finder`). The
[CHANGELOG](../../CHANGELOG.md) has the full list.

## Evals improve loop

`triqual eval improve` runs one round of the evals loop without a person. It needs a review sample
(`triqual eval review sample`). The directory `<evals>` below is `TRIQUAL_EVALS_DIR`, else
`~/.local/share/triqual/evals`; its files are mode 0600. A round does these steps in order:

1. refresh the sessions store;
2. draw `--more <k>` (default 30; 0 draws none) random sessions whose last activity is after the previous draw's cut-off (`review sample --more --since` compares a session's last activity, not its start; each added row records the draw's time as `at`, and the next round's cut-off is that time minus one hour, or the latest sampled start for rows without `at`). A session whose transcript holds no user or assistant text, or changed within the last hour, is not drawn, and one that was still running is drawn by the next round;
3. keep the redacted render of each sampled session (`keep renders`);
4. propose a label and failure categories for each sampled session and accept them where there is none (`review propose --accept`);
5. run the code checks (`check`), then each judge over the sample (`judge`);
6. settle the cases where a judge contradicts a label (`referee`);
7. score every category and validate every judge (`score`, `validate`);
8. compute the failure rates by month and by methodology version (`rates`).

The host deletes transcripts after a retention period, and a labeled session whose transcript is gone could no longer be
judged under a rewritten prompt. So the redacted render that a judge reads, for every sample session, is kept in
`<evals>/review/renders/<sessionId>.txt` (mode 0600, directory 0700); `review propose`, `judge` and `referee` read the
kept text in place of the transcript. A session whose transcript changed within the last hour may still be running, so it is neither drawn nor kept until a later round. Sessions of excluded projects (`judgeExclude`) are never kept, and the kept render of one that became excluded is deleted. Deleting that
directory drops the kept text; the next round keeps again what is still readable. A session with nothing to judge (no
user or assistant text) is skipped by those commands, not counted as an error, and reported as `empty`.

Before a render reaches a model its credentials are redacted and its personal data is replaced by made-up values. The
referee's reference quote and the notes that the `improving-evals` skill prints are cleaned the same way; `screen` cleans the material it sends the same way, `screen` and `run` leave out a case whose prompt or brief files cleaning would change, `run` also cleans every clone (see [the model and effort matrix](#the-model-and-effort-matrix)), and the `eval slices` commands that send text (`run`, `grade` and `validate`) clean what they send; they need `--paid`, and a paid entry serves them only when it is cleared for session text and within the weekly cap (see the paid entries below). The same text always gives the same result. The
replacement is also applied when a kept render is read, so a render kept by an earlier version is cleaned without being
rewritten. The quote (300 characters) and a note (500) are pieces cut to a length, and of what the cut went through this
stays: the cut word of a name (its whole words are replaced), an address cut before its `@` or before a point and two
letters of its host (`ana@exam`), a phone cut to fewer digits than its sign needs and, in whole or in part, one cut one
digit after a point. It works by pattern:

- **Addresses.** An address is looked for in each run of address characters (letters, also accented ones, digits and
  `. _ % + -`) that holds an `@`, a `%40` or a `%2540` (an address encoded twice). Everything from the start of the run to
  the end of its last host with a dotted suffix becomes one `given.surname<nn>@example.<com|org|net>`, the same text always
  the same one, written with the separator it had; what follows that host stays. The suffix is two letters or more, in any
  script, and a host can hold an underscore. So nothing is left of a long name, of a chain of several `@` or of a list of
  addresses joined by `%2C`, and such a list becomes one address. A run stays when every host in it is at a reserved
  domain, when no letter or digit stands before the separator (a decorator, also on an added or removed line of a diff; a
  scoped package) and when it is a `git@host:path` remote. An ssh target, a database user at a host, and a package or file
  name with an `@` before a dotted suffix (as images made for double-density screens have) are rewritten too. Not caught: a
  quoted local part; an `@` written as a JSON escape, as an HTML entity (`&#64;`) or as a full-width sign, or with spaces
  around it; a host with its points encoded (`%2E`); an address at a host written in numbers; and the part of a name
  before a character that is no address character (the `o'` of a name with an apostrophe).
- **Phones.** A number is read as a phone only with a sign of one: a leading `+` and 8 digits or more; an area code of 2
  to 5 digits in parentheses and 6 digits or more after it; or three groups of digits with a dash among them, the first
  of 2 to 4 digits and the others of 3 or 4, with or without a country code before them (`555-123-4567`,
  `11 5555-0100`). After a `+` or an area code in parentheses, there can be up to three marks between two digits: spaces
  (of any width, also ones that do not break; not a tab), dashes (of any length, and the minus sign) and parentheses; a
  point counts only before a group of two to four digits. Every group of digits that those marks join to such a number
  goes with it, so a second number written right after it is replaced whole (`+1 555-555-0100 - 555-555-0102`,
  `(555) 555-0100 1-(555) 555-0102`). In the three groups with neither sign, one space or one dash stands between two of
  them, and every group of up to four digits that one space or one dash joins to them goes with them: the last group of
  `54-911 5555 0100` is replaced too, and so is, whole, a second such number written after a space or after a dash other
  than the plain hyphen (`555-555-0100 555 555-0102`, `555-555-0100—555 555-0102`). A group of up to three digits right
  before an area code in parentheses with 6 digits or more after it, or before a hyphen and one, is not joined to them:
  it is taken for the country code of a number that starts there (`555-555-0100 1-(555) 555-0102`), and the three groups
  are read without a country code of their own first, so that such a code is not taken as their third group
  (`555 555-0100 555(555) 555-0102`). Before any other parenthesis the group is joined (`600-555-010 600-555 012(home)`
  is replaced whole). The plain hyphen (`-`) and a letter or a digit right after the three groups, or after the last
  group joined to them, say an id; any other dash there is prose, so the number is read (`555-555-0100—ask`). One more
  `+` can stand right before a number with a `+`, and one hyphen before a number without one, as the sign of an added or
  a removed line of a diff does, wherever no letter, digit or other such sign comes before it (nor a point before the
  hyphen): the sign stays (`++1 555 555 0100`, `-555-555-0100`, `(x,-555-123-4567)`). The number keeps its shape and
  gets other digits, the same ones for every number of that shape, and never ones that start as a date or as a machine
  address.
  - Not caught: groups joined only by spaces or only by points without a `+`, also after a country code of one digit and
    a hyphen (`555 555 0100`, `11 5555 0100`, `555.555.0100`, `1-800 555 0100`); a bare run of digits; a number glued to
    letters or an underscore, also by a hyphen or a `+` (`phone_555-123-4567`, `tel-555-123-4567`, `fax+15555550100`),
    or, for a number without a `+`, right after a point or two hyphens and, for one with a `+`, right after two more
    (`tel.(555) 555-0100`, `--555-123-4567`, `+++1 555 555 0100`); a number without a `+` right after another number
    with neither sign and a hyphen, or glued to it (of `555-555-0100-(555) 555-0102` and of `555-555-010(555) 555-0102`
    the second stays); an area code in parentheses after two groups of digits joined by hyphens (`54-9-(11) 5555-0102`);
    a number without a `+` and with a group of one digit between its country code and its area code (`54-9-11-5555-0100`
    stays whole, and of `54 9 11 5555-0100` and of `54 9 (11) 5555-0102` the `54` stays); a number with letters, an
    underscore or a point and one digit glued after it, as an extension or a decimal has, which stays whole
    (`+1 555-555-0102x5`, `(555) 555-0102x5`, `555-555-0100.5`) or keeps its last group (`+54 11 5555-0102x5`); groups
    of two digits joined only by dashes (`06-12-34-56-78`); a number with a slash (`+49 555/5555-0100`) or with a tab
    between its groups; after a `+`, a point before one digit or before more than four (`+54.9.11.5555.0100`,
    `+1.5555550100`), and a space or a parenthesis right after the `+` (`+ 1 555 555 0100`, `+(1) 555 555 0100`);
    without a `+`, spaces inside the parentheses of an area code (`( 555 ) 555-0100`); and, without a `+` or
    parentheses, three groups with a point or more than one mark between two of them (a dash with spaces around it), or
    with the plain hyphen and a letter or a digit right after them or after the last group joined to them, as an id has
    (`555-555-0100-555-555-0102`, the second number of `555-555-0100 555-555-0102-ask`); of a second number with a space
    after its first group and such an ending, or with letters, an underscore or a point and one digit glued after it,
    the last two groups (`555-555-0100 555 555-0102-ask` keeps `555-0102`); a number with its area code in parentheses
    whose country code of three digits, glued to the parenthesis, is the third group of what stands before it (of
    `555-555 555(555) 555-0102` the part from the parenthesis on stays); and a group of up to three digits that is not
    joined for standing before an area code in parentheses, when what starts there is then not read as a number: a date
    follows the parenthesis, or the number stays whole by one of the limits above (of
    `600-555-010 600-555 012(42) 2026-12-25` the `012` stays, and of `555-555-0100 555(555) 555-0102x5` all that follows
    the first number).
  - Left as it is though it starts with a `+`, as an added line of a diff can: a date written year first with hyphens,
    with a month of 01 to 12 and a day of 01 to 31 (`+2026-12-25`); four dotted groups that are each 255 or less (a
    machine address, `+192.168.100.200`); a first run of 16 digits or more; and anything with fewer than 8 digits
    (`+1.22.50`). A phone whose first groups read as such a date or machine address stays whole too, whatever follows
    them but a digit glued to them or, after a machine address, a point and a digit (`+44.20.55.55`,
    `+44.20.55.55-0100`, `+34.91.55.55 01 00`, `+5411-10-15-0100`). A number in parentheses before such a date stays as
    well (`(42) 2026-12-25`).
  - Read as a phone though it is not one: other text that starts with a `+` and holds 8 digits or more in such groups
    (`+1234567890`, `+10 20 30 40 50`, `+10.25 20.50 30.75`), up to the last group that those marks join
    (`+1 555-555-0100 - 3 items` loses its `3`, `(555) 555-0100 (2)` its `2`); a number in parentheses with 6 digits
    or more after it, also a machine address, a long id or more numbers in parentheses (`(2019) 123 456 789`,
    `(1024) 192.168.100.200`, `(100) (200) (300)`); and three groups of digits where a dash joins two
    (`lines 1200-1350 2400`, an id such as `123-456-789`), with every group of up to four digits that one space or one
    dash joins to them (`555-555-0100 3 times` and `555-555-0100 3(a)` lose their `3`, `555-555-0100 2026-12-25` its
    date, and all of `100-200 300 400 500` is rewritten).
- **Names.** Each name listed in `<evals>/review/names.txt` becomes a made-up name, whatever its case and accents: in the
  listed order, in reverse or with the surnames first (every rotation), written as one word (`anaRuiz`), or with its words
  apart by white space (also a line break and indentation) and up to three of `, . _ - ' ’ + / *` or `%20`, 40 characters
  at most. In a text where a listed name stands whole, each word of three letters or more of every listed name that starts
  with a capital is replaced too; in the reference quote and the notes, which are pieces of a longer text, that holds
  without a whole name. Not caught: a name that is not listed; a lowercase word of a name; a lone word of a name with
  fewer than three letters; a name inside a longer identifier (`getAnaRuiz`); a name listed with an apostrophe and written
  without it; and a word of a listed name, or two words of a three-word name, in a text where the whole name stands nowhere.

`names.txt` holds one whole name per line, as UTF-8 text with any line ending (a vertical tab, a form feed and the
Unicode line separators end a line too); you write it, no command prints it, and without it no name is replaced. A list
that is there and cannot be read (a link that leads nowhere, the `review` directory too, or a file in another encoding)
stops the read, so no text is read with its names in it. A line of one word is replaced wherever that word stands, in
any case, so list a single word only when it is no ordinary word.

The commands (none of them prints transcript text; output is counts, ids and paths):

| Command | What it does |
|---|---|
| `triqual eval judge --category <id> --sessions <file> [--paid]` | Judges the sessions of a file with the category's judge prompt and appends a verdict per session and prompt hash to `judgments/<id>.jsonl`. The prompt's front matter has `model:` and `effort:`. A judge answers `pass`, `fail` or `unknown`; `unknown` (the session does not show enough, such as turns that are cut or not shown) is recorded as `undecided`, and `score` counts an undecided verdict as wrong. The last line counts `judged`, `errors`, `left`, `empty` (no user or assistant text: no model call) and `gone` (neither a transcript nor a kept render: no model call). Without `--paid` the sessions are judged one call at a time on entries that are not paid. `--paid` sends the questions through Message Batches: one job on the paid API-key entry, cleared for session text and reserved against the weekly cap. The command waits up to an hour for the batch; one still running prints `batch <id> pending: run the same command again to collect` and exits 1, and the same command, with `--paid`, collects it. Each row carries `usage` and `usd`. |
| `triqual eval review propose [--accept]` | A model reads each sampled session and proposes a good or bad label and the failure categories present (`review/reference.jsonl`). `--accept` adds a label and a category line for each proposed session that has none. The last line counts `proposed`, `errors`, `left`, `empty` and `gone` (no model call, not an error, not left). A paid entry is never used: `--paid` is refused (exit 2). |
| `triqual eval review serve --rule [--port <n>]` | Serves the owner's rulings on the judge test sessions: one unruled test session at a time (not under a `judgeExclude` pattern, with text to judge), and each judge category of the taxonomy answered present, absent or cannot tell. Appends one `{ sessionId, category, present, source: "owner", at }` row per category to `rulings.jsonl`, once per session. It needs a sample and runs until Ctrl-C. |
| `triqual eval validate --category <id> [--split dev\|test]` | Compares the category judge (current prompt hash) with the owner over the sample's random stratum in the split, and prints the confusion counts, TPR and TNR with 90% Wilson intervals, and whether the judge is usable (at least 15 positives and 15 negatives, both lower bounds at least 0.7). The default split is `test`: only the owner's rulings count, and the result is written to `validation.json`. `dev` compares with the labels and only prints. On `test`, with fewer than 15 present or 15 absent rulings, it prints `rule test sessions: triqual eval review serve --rule`. |
| `triqual eval referee [--category <id>] [--paid]` | One model call for each case where a judge's verdict contradicts the label and there is no ruling yet; the ruling goes to `rulings.jsonl` and the category labels follow it. Without `--paid` the calls go one at a time on entries that are not paid. `--paid` sends the questions through Message Batches, as `judge` does (one job, a cleared API-key entry, the cap): a pending batch, after up to an hour's wait, exits 1 and is collected by the same command. |
| `triqual eval check [--category <id>]` | Records a verdict for each code check, per session and check version. |
| `triqual eval score [--category <id> [--against <version>]]` | Prints each evaluator's confusion counts on the train, dev and test splits and its dev line, `dev: previous <balanced> (<correct>/<n>), current <balanced> (<correct>/<n>): <verdict>`. The verdict is `better` when the 95% bootstrap interval of the balanced-rate difference (current minus previous) lies above 0, `worse` when it lies below 0, and `not-enough-data` otherwise or with fewer than 5 shared labeled sessions of either label. With no previous version the line is `dev: first`; `dev: unchanged` when the newest score row already names this version. Appends to `scores.jsonl`. `--against <version>` (needs `--category`) compares with exactly that version instead, as the improving skill does with the prompt in place before its rewrite; naming the current version is an error (exit 2). The test split is only reported. |
| `triqual eval rates` | Prints each category's failure rate by month and by methodology version, with a 90% Wilson interval from 5 sessions. |
| `triqual eval improve [--more <k>] [--paid]` | Runs the whole round and writes its report. Exit 0 done, 1 no sample or an unusable store, 3 a step after the first failed or was left unfinished. `--paid` sends the questions through Message Batches for the judge and referee steps; proposals stay on the subscription. Each of those steps waits up to an hour for its batch. A step whose batch is pending is listed as failed, and the next `triqual eval improve --paid` collects it with the same command. Why a judge or referee step did not run is printed on stderr after the step's name. |

`triqual eval report` (for a role experiment) prints `no observed model: <k> of <n> units` for the counted units that have no
observed model id, and `mixed models: <ids>; restart the experiment with a new start date` when its subagents ran two or more
ids of the arm's family. A mixed arm or control forces insufficient data.

What the loop keeps under `<evals>`:

| Path | What |
|---|---|
| `review/reference.jsonl` | The model's proposed label and categories for each sampled session, with `usage` (token counts) and `usd` of the call. |
| `review/renders/<sessionId>.txt` | The redacted render of each sampled session, kept so the session can be judged after its transcript is deleted. |
| `review/names.txt` | Optional, written by you: the whole names, one per line, that are replaced by made-up ones in what a model reads. |
| `judgments/<id>.jsonl` | The verdicts of a category's judge, one per session and prompt hash, with `usage` and `usd` of the call. |
| `rulings.jsonl` | The referee's rulings and the owner's rulings (`review serve --rule`, `source: owner`); a row is never changed. A referee's row carries `usage` and `usd`. |
| `batch/<name>.json`, `batch/done/` | The Message Batches job that a `--paid` command has sent and not collected (`judge-<category>`, `referee`, `screen-<role>-<model>`, `compare-<role>-<model>`): counts, ids and hashes, mode 0600. A collected job moves to `batch/done/`. |
| `role-models.jsonl` | The model ids, without effort, that `eval report` saw in the subagents of a reviewed task's assignment, in the experiment's role. `eval report` writes them and reads them back, so they outlive the transcripts. |
| `matrix/results.jsonl`, `matrix/errors.jsonl`, `matrix/transcripts/`, `matrix/test-output/` | The model x effort matrix: graded runs, the runs that did not grade, one transcript per unit and what its hidden tests printed (see [the model and effort matrix](#the-model-and-effort-matrix)). |
| `matrix/screen.jsonl` | One line per question `screen` got an answer to: case, model, verdict, a hash of the question, `usage`, `usd` and, from a batch, its id. |
| `replay/cases/<id>/` | The replay cases of `eval matrix harvest`: `case.json` and the recovered briefs, or for a finished plan task `task-<n>-brief.md` and, when the plan has one, `global-constraints.md`. |
| `scores.jsonl` | Each evaluator's score per run, with the time and the plugin version. |
| `rounds/<YYYY-MM-DDTHHMMSSZ>.json` | One report per round: counts, `failed` (the steps that failed), `paidOnly`, scores, rates, `revise` (the judge categories with at least 3 ruled disagreements on the train and dev sessions) and `cost` (calls, tokens and `usd` per model and credential entry for the judgment, ruling and reference rows written since the round started). `usd` here and on the rows is the price of the call at API prices: on a subscription entry it is an equivalent, not a charge. |
| `revisions.jsonl` | One line for each attempt to revise a judge prompt: the round, the category, both prompt versions, whether it was kept and the dev counts. |

A credential entry of `~/.config/triqual/eval-auth.json` (or `TRIQUAL_EVAL_AUTH_FILE`) with an API credential
(`ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`)
is paid unless it says `"paid": false`; any other entry is paid when it says `"paid": true`. A paid entry spends money. Commands use it only with `--paid`; without the flag those entries are
left out. `review propose` and `eval skills` refuse `--paid`:
`--paid is not available here: the cost of a call through the CLI cannot be capped`. An entry that hits a usage limit,
or that answers `<model> requires usage credits` (its subscription does not serve that model), is left for the rest of the
command and the next entry is tried; when none is left the command stops and says that every entry hit its limit.

Before a paid call:

- `"paidWeeklyCapUsd"`, at the top level of the file, caps what paid calls may cost, in US dollars per ISO week (UTC).
  It has no default: no cap, no paid call. A paid call reserves an upper bound of its cost before it is sent and is
  settled afterwards; a stop at the cap says `spend cap reached: <spent> of <cap> USD this week`.
- `"sessions": true` on an entry clears it for session text. `judge`, `referee`, `improve` and the slices commands use
  a paid entry only when it is cleared; `matrix screen` and `matrix run` do not ask for it.
- The reservations are kept in the ledger `eval-spend.jsonl` beside the eval-auth file (mode 0600). A line of it that
  cannot be read stops every paid call until it is repaired.

Versions before 1.24.0 reject an eval-auth file that has a new key (`paidWeeklyCapUsd` or `sessions`), so update every
installed copy of the plugin first.

A `--paid` judge, referee or screen goes to the API as Message Batches. They keep requests and results up to 29 days,
are not eligible for zero data retention, and anyone with access to the Console workspace can read the results.

When the newest report has a judge in `revise` that no line of `revisions.jsonl` names for that round, or has failed
steps, the SessionStart hook adds `evals: <n> judge(s) below the bar (<ids>): run methodology:improving-evals` or
`evals: the last round had failed steps (<names>): see <report path>`, in every harness but only when the session's
working directory is inside a checkout of this repository (a copy under `~/.claude/plugins` or `~/.codex` does not
count). The skill `methodology:improving-evals` takes
it from there: it rewrites each flagged judge prompt from the train split's notes, scores it, and keeps the rewrite
only when its `dev:` line of `score` ends `better`; on `worse`, `not-enough-data`, `unchanged` or `first` the file is restored. It ships what
it kept as one pull request.

To run a round every week, one `crontab` line (cron has a short `PATH`, so it names the shim; the paths are examples):

```text
0 6 * * 1  cd /path/to/triqual && "$HOME/.local/bin/triqual" eval improve >> "$HOME/triqual-eval-improve.log" 2>&1
```

On macOS a `launchd` job does the same: a LaunchAgent plist in `~/Library/LaunchAgents` whose `ProgramArguments` run
`triqual eval improve` from that directory, with a `StartCalendarInterval` of `Weekday` 1 and `Hour` 6.

Two limits to keep in mind:

- Labels are checked only where a judge disagreed with one. A label that is wrong and that every judge agrees with is
  never looked at again.
- The dev split is small, so a kept change can be noise. A rewrite is a candidate until later rounds' `triqual eval
  rates` show whether the failure rate moved.

## The model and effort matrix

`triqual eval matrix <action> --role <R>` measures one role across models and efforts on replay cases cut from this
machine's own past dispatches of that role and from the finished plan tasks of each listed repository (read through `triqual tasks`, see `harvest`). Only `tdd-implementer` and `complex-implementer` have cases, and the role name
takes no `roles:` prefix. Cases are kept under `<evals>/replay/cases/<id>/` (`case.json`, the recovered briefs and, for a finished plan task, its brief and constraints files), graded
runs under `<evals>/matrix/results.jsonl`, the runs that did not grade under `<evals>/matrix/errors.jsonl`, the
transcripts under `<evals>/matrix/transcripts/` and what the hidden tests printed under `<evals>/matrix/test-output/`. A change to a role's model, effort or prompt is reviewed with `compare`
(see [CONTRIBUTING.md](../../CONTRIBUTING.md#role-changes)).

| Action | What it does |
|---|---|
| `harvest --role <R> [--repo <name>]` | Reads the past dispatches of the role from the Claude Code transcripts and writes one case per task that has tests and source, and one case per finished plan task of the role in each listed repository (the ledger is read through `triqual tasks`, see below). No test command, setup or model runs. A stored case is never rewritten; only a missing `goldModel` is filled, so write `exclude` before the first harvest of a repository: a later change needs that repository's cases deleted and harvested again. Only the repositories of `~/.config/triqual/replay-repos.json` (or `$XDG_CONFIG_HOME/triqual/`) that have a `path` are read: `{ "<name>": { "setup": "<shell command>", "path": "<absolute path>", "exclude": ["<relative path>"], "timeoutSeconds": 600 } }`. `--repo` reads only that entry. A dispatch belongs to an entry only through the entry's own checkout: its `path`, a directory under it or a worktree the repository still registers, never a directory that only shares the name. A commit whose directory the command does not give in full (a variable, `~`, `pushd`, a relative `cd` after another, `--git-dir`, `cd --`) is matched by its sha only. A commit known only by its subject (`git commit -q`) counts when exactly one commit with that subject was committed inside the dispatch's time window or, when none was, when exactly one commit with exactly that subject was authored inside it (a task squashed later is committed again and keeps its author time); any other is `unreachable`. A brief is kept from a whole `Read`, from a `cat` that printed it whole (alone, or with other files in one command when one `echo` of literal text stands between each two, its line splits the output in exactly one way and a `cd` before them is joined to all of them by `&&`; the last file a command printed can lack its final newline), from a `Write` of the dispatching session or, when none of them gives it, from the file itself when it still exists and was last modified at or before the dispatch; any other brief is `brief-lost`. A file the dispatch wrote before reading it is not a brief. The test command is the test runner call of the last successful command of the dispatch that has one, after a `cd`, an env prefix, `timeout` or the test lock (`node --test`, `npm test`, `npm run test`, `pnpm test`, `yarn test`, `bun test`, `vitest`, `jest`, `pytest`, `go test`, `cargo test`), also when pnpm runs it in a workspace package (`pnpm --filter <package> test`, `pnpm exec <runner>` and `pnpm --filter <package> exec <runner>`, the filter also as `-F <package>` or `--filter=<package>`); the text of a here-document is never read as a command. Excluded dispatches are counted by reason: `no-subagent-transcript`, `brief-lost`, `no-commit`, `unreachable`, `no-tests`, `no-source`, `no-test-command`, `no-setup`, `duplicate`. The finished plan tasks are counted on their own line, `<role>: plan tasks <n>, cases kept <n>; excluded <reason> <n>, …`, by the reasons `no-plan` (the task's plan file is not readable, the plan reader refuses it, or it has no such task), `plan-changed` (the plan was modified after the task's last ledger event or after its commit's author date, so its text may not be what the commit was written from), `no-commit`, `unreachable`, `no-tests`, `no-source`, `no-test-command` and `duplicate`; a task of another role is not counted. Each repository's ledger is read with `triqual tasks paths --json` and `triqual tasks export --json`, and a repository whose ledger cannot be read (the command fails, or the repository is not opted in) has its plan tasks not read, which the stderr line `no task ledger for <repoName>: its plan tasks were not read` names. A plan task's files are `task-<n>-brief.md`, the task's lines of the plan, and `global-constraints.md`, the plan's `## Global Constraints` section, which its prompt names when the plan has one. Its test command is the one of the brief's inline code or code block that names the most hidden tests, at least one (the last one on a tie). A plan task is a duplicate when its commit has the same tree as a covering case or a covering case holds the same brief text; the covering cases are the stored cases whose check is not a failure and whose prompt names no lost brief, and the cases this run writes or keeps. A dispatch is a duplicate when a stored case or an earlier dispatch of this run has its repository and commit. An `exclude` path is literal: `*`, `?`, `[`, `\` and `.` are refused at load, and a mistyped or case-mismatched one matches nothing. |
| `screen --role <R> [--model <id>] [--compare <file>] [--paid]` | For each case without a passing check, the original solution must pass the hidden tests and the untouched base must fail them, both under `sandbox-exec` (required). A case whose base passes the hidden tests (`check: passes-at-base`) or whose original solution fails them (`check: fails-at-original`) is stored with `fair: false`, which replaces a `fair` written by hand. Any other failure of the check (`clone-failed`, `setup-failed`, `timeout`, `launch-failed`) writes nothing: the case stays as it was, so `run` does not take it by default. Both kinds are on the `failed` line, as is a case whose prompt names a brief that is not there (see `run`), or whose prompt or brief files cleaning would change, which is neither checked nor asked. Each case that passes and has no boolean `fair` is then asked whether the case is fair, by `claude-fable-5-2` or by the model that `--model` names (its exact name in the plugin's prices table), one call each on a subscription entry. What it reads is cleaned first, as a render is, and a names list that cannot be read stops the screen. A case is unfair when its brief does not state what its tests check, when the brief or one of its files sends the work to something a run does not hold (a run has the base version, without its git history, and what the repository's setup installs; of the files under the home directory it reads only the case's brief files and the installed methodology plugin, whose skills it can use, and a path into one version of that plugin counts as missing, because the next update removes it; a helper command the clone lacks, such as a wrapper to run the tests through, does not count, and neither does a step the tests do not check, such as a report or a progress entry, also when the brief points outside the clone for how to do it) or when a hidden test would fail another solution that does what the brief asks. The answer sets `fair`, and `unfair` needs quotes from the case. The model reads the brief, the brief files, the hidden tests, the original diff and the base version of the files that diff changes, not the whole repository: when its verdict rests on base code it is not shown it answers `unknown`, which leaves `fair` unset, so `run` does not take the case by default. It is not told which paths the repository's entry excludes, so it cannot tell when a brief file depends on one. A case that already has a boolean `fair` is not asked again: to have a case judged again, for example after an update that changes what the screen asks, remove its `fair` and `fairWhy`. It has no `--cases` flag, and it refuses an empty subscription token. The 800-line rule: a case whose change is over 800 changed lines (added plus removed, excluded paths not counted) is not asked and is on the `skipped` line. An `unknown` answer is not asked again for the same case, model and question; a changed prompt, brief or material is a new question. Every answered question is a line of `<evals>/matrix/screen.jsonl`. `--paid` sends the questions as one Message Batches job on the paid API-key entry, under the weekly cap; the command waits up to an hour, and a batch still running is collected by the same command. A `fair` label set while the batch was pending is kept, and the batch's answer is only logged. `--compare <file>` checks the model against the stored labels: it asks only the listed case ids (one per line) that are eligible (a passing check, a boolean `fair`, at most 800 changed lines), runs no check, writes no case file, and prints `compare <model>: fair a/b; unfair c/d; unknown n; left n; not eligible n`, then `passes` or `does not pass`. It passes when nothing is left, there are cases of both labels, at least 80% of the fair ones are answered `fair` and at least 95% of the unfair ones `unfair`. Exit codes: 0 when nothing stopped it, no answer was unusable and no question is left (also with `does not pass`), 1 otherwise (a pending batch included), 2 on a usage error (a model the table lacks included). Output is counts and case ids. |
| `run --role <R> --models <id,...> --efforts <level,...> [--role-file <path>] [--cases <id,...>] [--runs <from-to>] [--concurrency <c>] [--unit-minutes <m>] [--dry-run] [--paid [--unit-usd <n>]]` | Runs the role on each case for every model and effort, sandboxed, and grades it with the hidden tests. `--dry-run` prints the units, the cases per repository and the noise floor, runs the checks of the cleaned clones that are due, and starts no agent. |
| `report --role <R> [--json]` | Prints one row per role hash, model and effort, then the noise floor, the saturated cases, the finalists and the notes. |
| `compare --role <R> --before <model>/<effort>@<roleHash> --after <model>/<effort>@<roleHash> [--runs <from-to>] [--json]` | The before/after verdict of two arms of one role: `better`, `worse` or `not enough data`. |

A fairness label is set by `screen`: to have a case judged again, remove its `fair` and `fairWhy` and run `screen`. A label is never set by hand from run results, and no label changes between the first result of a run and the reading of its comparison.

`run`:

- Models are full ids (`claude-<family>-<version>`, matched by `^claude-[a-z]+-\d{1,2}(-\d{1,2})?$`), never aliases.
  Efforts are `low`, `medium`, `high`, `xhigh` or `max`. `--role-file` defaults to `plugins/roles/agents/<R>.md` of the
  checkout that holds the running command, else of the checkout that holds the current directory; with neither, pass
  `--role-file`. Pass it also to measure an edited role: run from another worktree, the running command's own copy wins
  over the edited one. `--cases` defaults to every case
  with `fair: true` and `check: pass`, and the command says how many fair cases it left out for lack of a passing check;
  explicit ids are used whatever their `fair` and `check`. `--runs` defaults to `1-1` and `--concurrency` to 3.
- A case whose prompt names an absolute `.md` path that is not a readable file of the installed methodology plugin (the
  only one a unit can read; `{{WORK}}` and `{{CASE}}` paths are not concerned) is not run, also when `--cases` names it,
  and its id is printed.
- A case whose prompt, or a file under its `files/` directory, cleaning would change (see the cleaning paragraph above) is not run, also when `--cases` names it, and its id is printed on the line `not run, cleaning would change the prompt or a brief: case <ids>`. A names list that cannot be read stops the run before any clone is made.
- Every clone is cleaned: its text files get the cleaning of the paragraph above before the base commit is made, and a
  repository whose tracked path or link target holds a name of `names.txt` fails to clone. Each case with a unit left, of
  a listed repository, is checked once more on its cleaned clone: the original solution passes the hidden tests and the base fails them. The result is
  kept as `cleanCheck` in `case.json` and checked again after a new plugin version, names list or repository entry (the
  version is the installed plugin's, so a cleaner changed in a checkout does not renew it); `--dry-run` runs the checks,
  and calls no model. A case that fails is named on a `not run, <result> on the cleaned clone` line and is not run. Rows
  carry `cleaned`.
- `setup` runs in the clone, outside the sandbox and without a credential, with the `PATH` of its unit, in a screen and in
  a run: the unit's own `bin` directory first, then node's directory, then the caller's `PATH` entries outside the home
  directory. The agent and the hidden tests get the same `PATH`, so a tool that lives under the home directory (a `pnpm`
  of a global npm prefix) is on none of them, and a setup that needs one installs it into the first `PATH` entry. What a
  `setup` command copies from `REPLAY_REPO` (the source repository) is not cleaned, so it should copy nothing but
  dependencies. For a
  pnpm repository:
  `B="${PATH%%:*}" && npm install --prefix "$B/.pnpm" --no-save --no-audit --no-fund "$(node -p "require('./package.json').packageManager.split('+')[0]")" && ln -sf .pnpm/node_modules/.bin/pnpm "$B/pnpm" && pnpm install --frozen-lockfile`. It needs the `packageManager` field in `package.json`.
- Each unit runs in a throwaway clone of the case's repository at its base commit, set up by the repository's `setup`
  command. The agent runs under `sandbox-exec` with bypass permissions, and the hidden tests grade it under the same profile.
  The prompt and every file of the case are filled with the clone's paths, and each `node <path>/test-lock --` in them
  names a `test-lock` of the unit that runs the command with no lock (the real one cannot run under the sandbox).
  The profile lets a unit write only under its own directory, so the unit's `mktemp` and zsh here-documents write to its
  temporary directory, and the prompt ends with a `## Sandbox` section that says where a run may write and that a
  refusal anywhere else, `/tmp` included, is the sandbox and not a policy denial.
  It needs the macOS sandbox, methodology installed at user scope and, without `--paid`, a subscription entry with
  `CLAUDE_CODE_OAUTH_TOKEN` in the credential chain; a paid entry is then never used.
- `matrix run --paid` uses the API-key entry and the cap, never the subscription: a paid entry with `ANTHROPIC_API_KEY`
  and no `ANTHROPIC_BASE_URL`,
  and `"paidWeeklyCapUsd"`. It is not a batch: it runs live agent sessions. Each unit has a
  limit of 3 USD (`--unit-usd <n>` sets another), a context window of 200,000 tokens and 32,000 output tokens, and before it starts
  it reserves that limit plus an upper bound of one more request, so a high limit needs that much room in the week. When the week has no room for a unit the run ends with
  `spend cap reached: <spent> of <cap> USD this week; run again to finish`. With two models it can end while a unit of
  the cheaper one would still fit; running that model alone with `--models` uses the room left. A run that cannot pay for
  one unit refuses before any clone and says what a unit reserves, and `--dry-run --paid` prints the room left.
- A graded run is a line of `results.jsonl` with an outcome: `pass`; `tests-failed` (the hidden tests fail, or their command
  hits its time limit); `no-change` (the agent changed nothing that counts, that is nothing outside the setup, hidden-test
  and support files; a failure in every rate); `timeout` (the agent reached its time limit after a model answered; a
  failure in every rate); `refusal`; or `budget` (with `--paid`, the unit reached its own limit: it is not a `pass`, and
  `report` counts it in its own column). Each graded row also carries `status` (the first of the words `DONE`, `DONE_WITH_CONCERNS`, `BLOCKED` and `NEEDS_CONTEXT` in the agent's final text, or null) and `fair` (the case's label as the run read it: true, false or null). A case whose command names only some of its commit's test files grades part of its task.
- A unit that does not grade is a line of `errors.jsonl` with a class, and a later run tries it again: `setup` (the setup
  or the clone failed), `serving` (an error from the API, or a time-out before any model answered), `model-mismatch` (another
  model answered than the one asked for) or `output-limit` (the output was cut at the token limit). Recorded units are skipped, those that ended as
  `timeout` or `budget` too: to try one under a higher limit, pass new `--runs` numbers. Each row carries the limits it ran
  under, `unitSeconds` and, with `--paid`, `unitUsd`; `report` and `compare` do not tell rows with different limits apart.
- Time limits: the agent gets 40 minutes (`--unit-minutes <m>` sets another, at most 1440); the repository's `setup` command gets its `timeoutSeconds` (default 600); the
  hidden tests get 600 seconds.
- Each unit's stream output is kept at `<evals>/matrix/transcripts/<sha256>.jsonl`, where the name is the sha256 of the JSON
  array `[role, roleHash, model, effort, case, run]`. The unit's credential (the OAuth token, or with `--paid` the API
  key) is replaced line by line before the stream is written, so the file never holds it in clear, also when the run is
  interrupted or killed; a token the agent prints
  encoded or split is not matched. An interrupted unit's transcript may be cut short, and it stays until the same unit
  starts its agent again, which removes it first; a unit with another role hash, model, effort, case or run writes another
  file. An interrupted or killed run also leaves its unit directories under `$TMPDIR/triqual-matrix/` (the clone and
  whatever the agent wrote there, with nothing replaced), and a kill of the runner alone leaves the agent running until it
  ends or reaches its time limit. No command maps a case to its file.
- What a unit's hidden tests printed is kept at `<evals>/matrix/test-output/<sha256>.txt`, under the same name as its
  transcript: the whole lines within the last 1 MiB of the test command's stdout and stderr together, in a file of mode
  0600. The credential is replaced before the file is written, so no file holds it, also when the run is killed while
  the tests run. Only the whole token is recognised: not one the tests print in pieces, nor the start of one that the time
  limit cuts off while it is printed. It is what explains a `tests-failed` row. A unit graded `no-change`, and one that did not reach its
  tests, has no file; the transcript and the test output of an earlier attempt are removed when the unit starts again,
  before its setup.
- A case edited in place keeps its recorded results, since a unit's key does not cover the case's content. To harden a
  case, copy it under a new id (the directory name and `id`), remove the copy's `check` and `fair` so that `screen` judges
  it again, and set `fair: false` on the old one, the one label written by hand: it retires a replaced case and judges nothing. This too waits until the comparison of a run in progress is read.
- It refuses a `roles:` prefix, a model alias or a missing sandbox. Exit 0 when every unit was recorded, for `--help` and
  for a `--dry-run` that is not refused; 1 on a refusal such as the sandbox or the cap, and when every credential entry
  hit a usage limit or the cap ended the run; 2 on a usage error, a prefix or an alias included.

`report`:

- Each row gives the cases, the pass rate with its 95% Wilson interval over the cases (13 of 13 cases reads 77%-100%), the share of cases passed in every run,
  the median cost, the median and 90th-percentile seconds, the cache-read share, the timeouts, the column `budgets` (units that reached their own limit), the refusals, the errors, the column `stops` (see below) and the pass
  rate by gold model. Errors count the `errors.jsonl` rows of the role and the graded rows whose model was not the one asked for. A unit
  with no result is left out of the count and is never counted as failed.
- A stop is a graded row whose `status` is `BLOCKED` or `NEEDS_CONTEXT` and that did not pass; rows written before rows carried a status have none. `stops by case: <id> <stops>/<rows>, …` lists each case with a stop, over the rows the report counts and every combination together, and `--json` gives the same as the key `stopsByCase`. Two notes come with the stamps of the rows: `Label changed after the run for case(s) <ids>: their rows were written under another label.` when a row's `fair` is not the case's label now, and `<n> row(s) were written before rows carried a status and a label: their stops and label changes are not shown.` for the rows that have no `status`.
- The rows of a case stored with `fair: false` are left out, here and in `compare`, and a note (a warning in `compare`)
  counts them; the rows of a case that is no longer in the store are kept.
- `noise floor` is `1/sqrt(cases x runs)` for the combination with the fewest units; the line names that combination when
  another one has more units.
- `saturated` lists the cases that every combination which ran them passed, with `run by k of n combinations` when not all
  ran them.
- `finalists` are picked from run 1 of the newest role hash, which picks candidates and does not rank them. Per model, the
  lowest effort whose run-1 pass count is within one case of the model's best, over the run-1 cases every effort of that
  model ran; then, for the model with the most passes on the cases all models share, the effort above its finalist when that
  model ran it.
- A `note:` line reports incomplete coverage: a combination whose run-1 results miss a case another one has; finalists are
  then compared only on the shared cases.
- `--json` prints the report object instead, which also carries `noiseFloorOf` (the combination the noise floor came from,
  when it is not the one shown) and `saturatedBy` (how many combinations ran each saturated case). Exit 0; 2 on usage.

`compare`:

- `--role`, `--before` and `--after` are required; `--before` and `--after` name an arm as `<model>/<effort>@<roleHash>`, the
  role hash of the `report` rows. `--runs` (for example `2-3`) defaults to the runs both arms have. Exit 0; 2 on usage.
- It pairs the cases both arms ran in those runs, bootstraps the pass-rate and cost differences (after minus before), and
  warns when a wanted run is missing or a compared run has no cost (a timeout), since the cost comparison is then off. It
  also warns when a compared run was stopped at the unit's budget (it counts as not passed) and when some compared rows
  were made on a cleaned clone and some not.
- The verdict needs at least 30 paired cases (otherwise `not enough data`). It is `worse` when the upper bound of the
  pass-rate difference is below 0, and `better` when its lower bound is above 0, or when the lower bound is at least the
  non-inferiority margin of -0.10 and the upper bound of the cost difference is below 0. Otherwise `not enough data`.
- Limits of a verdict: "An arm that is truly 10 points worse still reads `better` (it loses at most 1 case net) with probability 18% on 30 paired cases and 8% on 40." The figures assume an arm that is also cheaper, so that the cost clause reads it `better`.

## Files and environment variables

Files this plugin reads or writes. `~` is the home directory.

| Path | What |
|---|---|
| `~/.local/bin/triqual`, `~/.local/bin/triqual.mjs` | The shim. The first is a relative link to the second. |
| `~/.local/bin/triqual-hook` | The hook launcher for Codex and Grok. |
| `~/.claude/CLAUDE.md` | The managed rules section, between `<!-- triqual:start -->` and `<!-- triqual:end -->`. |
| `~/.claude/settings.json` | Superseded plugins disabled, and the allow rule `Bash(triqual tracking:*)`. |
| `~/.claude/backups/triqual-<YYYYMMDD-HHMMSS>/` | Backup of each file `sync` or the installer edits or removes. |
| `~/.config/triqual/config.json` | `keepSuperseded`, `harnesses.<id>.enabled`, and the saved `roles.<harness>.<role>` settings (`triqual roles`). |
| `~/.config/triqual/harnesses.json` | What `sync` changed in each harness, so `--remove-harness` can undo it. |
| `~/.codex/AGENTS.md`, `~/.grok/rules/triqual.md` | The rules for Codex (a managed section) and Grok (a whole file). |
| `~/.local/state/triqual/hook.log`, `hook.log.1`, `last-run-<harness>` | The launcher's log and stamps. |
| `${XDG_DATA_HOME:-~/.local/share}/triqual/role-eval/comparisons.jsonl` | The role-eval store (and its `.lock`). |
| `<repo root>/.methodology/stack/<plan file stem>.json` | The state file of `stack.mjs`. `.methodology/` holds a `.gitignore` with `*`. |
| `<repo root>/.claude/worktrees/<plan stem>-t<N>` | The worktree of a task built in parallel (`task-open --worktree`), on the branch `wt/<plan stem>-t<N>`. `task-open` adds `.claude/worktrees/` to `.git/info/exclude` once; `task-close` removes the worktree and its branch when the task lands, and phase close removes any left behind. |
| `<repo root>/.methodology/sdd/<plan file stem>/` | The workspace of one plan run: its ledger, briefs, reports and review packages. The stem is the plan file name without `.md`; a counter is added when two plans share a stem. |

A machine that still has the previous name reads the directories under that name until `migrate` moves them.

Environment variables:

| Variable | Used by | Effect |
|---|---|---|
| `ROLE_EVAL_FILE` | `role-eval` | Names the store file. Its directory is not treated as the default directory. |
| `TRIQUAL_TRANSCRIPTS_DIR` | `cost` | Replaces `~/.claude/projects` as the root of the transcripts it reads. |
| `TRIQUAL_WORKTREE_INSTALL` | `task-open --worktree`, `stack.mjs phase` | A shell command run in a new task or phase worktree in place of the lockfile install (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`). Empty means no install. Use it to link or copy the main checkout's `node_modules` instead of a full install per worktree. A failure is the same exit 1 with an `Error:` line. |
| `TRIQUAL_LANDING_TEST_TIMEOUT_MS` | `task-close` | How long the landing's `node --test` run of a worktree task may take before it counts as a failure, in milliseconds. Default 600000. A value that is not a positive whole number is exit 2. |
| `XDG_DATA_HOME` | `role-eval` | Replaces `~/.local/share` as the base of the store. |
| `TRIQUAL_REGISTRY_DIR` | `migrate` | An absolute path where the repo registry `repos.json` is read from. The old `CM_REGISTRY_DIR` still works for now. |
| `CLAUDE_PLUGIN_ROOT` | `/methodology:setup`, hooks | The plugin's directory, set by Claude Code. |
| `CLAUDE_PLUGIN_DATA` | the SessionStart hook | Where the hook writes its error log. |

## Limits

- Node 22.13 or newer. `doctor` checks it. The git 2.31 floor in the root README is not checked by any code. It is
  needed by `git rev-parse --path-format=absolute`, which progress tracking uses.
- The installer ignores flags it does not know. A mistyped `--no-harnes` is not an error.
- A new Codex setup is incomplete until the user approves the two bridge hooks in Codex. Until then `doctor` fails.
  Triqual never writes Codex trust entries.
- `sync --yes` never accepts the one-time split of `~/.codex/AGENTS.md` or a reinstall of Grok plugins. Run
  `triqual sync --harness codex` in a terminal for the split.
- Grok cannot select a named agent, so the role agents and `executing-plans` do not run there.
- The context that `triqual hook` returns is capped at 9,500 characters.
- `stack.mjs` refuses a repo in committed tracking mode (exit 3). Switch with `triqual progress-init --store` or
  `--local`.
- `role-eval record` must run inside a git repository, and linked worktrees of one repository share record keys.
- The Codex model and reasoning effort for each role are set in `cli/lib/agents.mjs`. The table is in
  [Codex and Grok](../../README.md#codex-and-grok) in the root README.
