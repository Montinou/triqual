# Changelog

What changed in each plugin, newest first. The plugin version in each entry is the one the release sets in its
`plugin.json`; the plugins table in the [README](README.md) shows what the marketplace carries now.

## methodology 1.25.0

- methodology: `triqual eval matrix run` takes `--unit-usd <n>` (with `--paid`) and `--unit-minutes <m>`, the cost and the time one unit may use. The defaults stay at 3 USD and 40 minutes. A case that builds a whole feature needs more. A unit that reaches either limit counts as not passed and is not run again: a higher limit needs new `--runs` numbers. Each result row now carries the limits it ran under (`unitSeconds`, and `unitUsd` when paid). A paid unit reserves its limit in the weekly cap before it starts, so a high limit needs that much room.

## methodology 1.24.1, roles 0.13.1

- roles: an implementer runs only its own tests. `tdd-implementer` and `complex-implementer` run the test files the brief names and the ones they wrote or changed, one file per command, and of a file that takes more than a minute only the tests that cover the change. They no longer run the tests of the modules that import what changed: CI runs those and the full suite, and the report names what was left to it. `review-fixer` follows the same rule for the code it amends, and `safety-reviewer` no longer expects the tests of other modules as evidence.
- methodology: the implementer prompt of `executing-plans` and the `test-driven-development` skill state the same rule.
- Measured before the change shipped: `tdd-implementer` with this text ran the 48 fair cases of the matrix at effort `high`, 47 of 48 passed with Sonnet 5.6 and 47 of 48 with Opus 5.6, the same case failing in both. The earlier text ran only 3 of those cases at that effort, so this shows that the new text works, not that it is better.

## methodology 1.24.0

- methodology: each judgment, referee ruling and proposed label records `usage` (token counts) and `usd`, the price of the call at API prices (on a subscription entry an equivalent, not a charge), and the report of an `eval improve` round adds them up under `cost`. The one-call questions that go through the `claude` CLI run with prompt caching off: they were billed for a cache write that nothing read again. The eval estimates price a Haiku 5.5 prompt over 100K tokens at its second tier.
- methodology: `triqual eval matrix screen` asks a question once: an `unknown` answer is not asked again for the same case, model and question. A case whose change is over 800 changed lines is not asked and is reported as `skipped`. Each answered question is a line of `matrix/screen.jsonl` with its usage and cost.
- methodology: paid calls need a weekly cap. `"paidWeeklyCapUsd"` in the eval-auth file (US dollars per ISO week, no default: no cap, no paid call) limits what they reserve in the ledger `eval-spend.jsonl` beside that file, and `"sessions": true` on an entry clears it for session text. Versions before 1.24.0 reject an eval-auth file that has a new key, so update every installed copy of the plugin first.
- methodology: an entry with an API credential is now paid unless it says `"paid": false`, so a command without `--paid` no longer uses it. `--paid` on `eval judge`, `referee`, `improve` and `matrix screen` sends the questions through Message Batches: a batch still pending after an hour's wait is collected by the same command later, and `improve --paid` keeps its proposals on the subscription. `review propose` and `eval skills` refuse `--paid`.
- methodology: `triqual eval matrix screen` takes `--model <id>`, the model that judges whether a case is fair, and `--compare <file>`, which asks the listed labelled cases and says whether that model's answers agree with the stored labels closely enough (`passes` or `does not pass`).
- methodology: the `eval slices` commands that send text (`run`, `grade` and `validate`) clean it first (credentials redacted, personal data replaced by made-up values), and a paid entry serves them only when it is cleared for session text and within the weekly cap.
- methodology: the clone a `matrix run` agent works in is cleaned, with or without `--paid`, and each case is checked once more on its cleaned clone (`cleanCheck` in `case.json`, checked again after a new plugin version, names list or repository entry; `--dry-run` now runs these checks). A case that fails is named and not run, and rows carry `cleaned`.
- methodology: `triqual eval matrix run --paid` runs the units on the API-key entry within the weekly cap, never the subscription, each with a limit of 3 USD. A unit that reaches it has the new outcome `budget`: `report` counts it in its own column, `compare` warns about it and it counts as not passed.

## methodology 1.23.0

- methodology: `triqual eval matrix harvest` also cuts a case from each finished plan task of the role in each listed repository, read through `triqual tasks`: the task's brief as `task-<n>-brief.md`, the plan's `## Global Constraints` section as `global-constraints.md` when it has one, the test command that names the most hidden tests and the commit's diff. A task whose plan is missing or was changed after the task was finished, or whose commit has the tree or the brief of a case already covering it, is left out (`no-plan`, `plan-changed`, `duplicate`). Its count is a line of its own, `<role>: plan tasks <n>, cases kept <n>; excluded <reason> <n>, …`, and a repository whose ledger cannot be read is named on stderr.
- methodology: each graded row of `matrix/results.jsonl` carries `status` (the final status word of the agent, or null) and `fair` (the case's label as the run read it), so `report` can count the stops of each combination and name a label that changed after its run.
- methodology: `triqual eval matrix report` gives the pass rate's 95% Wilson interval over the cases (13 of 13 cases reads 77%-100%) in place of the clustered one, a `stops` column (the rows that ended `BLOCKED` or `NEEDS_CONTEXT` without passing), a `stops by case:` line and the `stopsByCase` key of `--json`, and two notes: one for a label changed after its run and one for the rows written before rows carried a status and a label.
- methodology: `triqual eval matrix screen` cleans the material it sends a model the way a render is cleaned (credentials redacted, personal data replaced by made-up values). `screen` and `run` leave out a case whose prompt or brief files cleaning would change (`not run, cleaning would change the prompt or a brief: case <ids>`); an unreadable names list stops both. The clone a `run` agent works in is not cleaned: only the repository's `exclude` list keeps a file of the repository out of it.

## methodology 1.22.5

- methodology: what a model reads of a session (the judges, the referee and its reference quote, `review propose`, and the notes that the `improving-evals` skill prints; `review serve --rule` shows the same text as the judges read) has its personal data replaced by made-up values, after the credentials are redacted. The same text always gives the same result and a second pass changes nothing. The `eval matrix` and `eval slices` commands are not covered yet: they send text to a model without this replacement.
- methodology: an email address is looked for in each run of address characters that holds an `@`, a `%40` or a `%2540` (an address encoded twice): everything from the start of the run to the end of its last host with a dotted suffix becomes one `given.surname<nn>@example.<com|org|net>`, the same text always the same one, and what follows that host stays. The suffix is two letters or more, in any script and with accents written as separate marks, and a host can hold an underscore. So nothing is left of a long name, of a chain of several `@` or of a list of addresses joined by `%2C`. A run whose hosts are all at a reserved domain (`example.com`, `.test`, `.invalid` and the like), a run with no letter or digit before the separator (a decorator, also on an added or removed line of a diff; a scoped package) and a `git@host:path` remote stay. An ssh target, a database user at a host, and a package or file name with an `@` before a dotted suffix are rewritten too.
- methodology: a number is replaced by one of the same shape only with a sign that it is a phone: a leading `+` and 8 digits or more, an area code in parentheses and 6 digits or more after it, or three groups of digits with a dash among them. After a `+` or an area code in parentheses the digits can be apart by spaces (of any width, also ones that do not break), dashes (of any length, and the minus sign), parentheses, and a point before a group of two to four digits, and every group that those marks join to the number goes with it, so a second number written right after it is replaced whole, also one with its own country code and area code in parentheses; three groups with neither sign have one space or one dash between two of them, every group of up to four digits that one space or one dash joins to them goes with them (so a second such number written after a space or after a dash other than the plain hyphen is replaced whole; a group of up to three digits right before an area code in parentheses with 6 digits or more after it is not joined, taken for the country code of a number that starts there, and the three groups are read without a country code of their own first, so that such a code is not taken as their third group), and only the plain hyphen with a letter or a digit right after them, or after the last group joined to them, says an id (before any other dash the number is read). One more `+` can stand right before a number with a `+`, and one hyphen before a number without one, as the sign of an added or a removed line of a diff does: the sign stays. Ports, sizes, sums and versions stay, and so do, after the `+` of an added line of a diff, a date written year first with a month of 01 to 12 and a day of 01 to 31, four dotted groups that are each 255 or less (a machine address) and a first run of 16 digits or more; an id of three groups of digits joined by dashes is read as a phone. A made-up number never starts as a date or as a machine address, so a second pass finds it whole and leaves it.
- methodology: a name listed in `<evals>/review/names.txt` (one whole name per line; the owner writes the file, no command prints it, and without it no name is replaced) becomes a made-up name, whatever its case and accents: in the listed order, in reverse or with the surnames first (every rotation), written as one word, or with its words apart by white space (also a line break and indentation) and up to three of `, . _ - ' ’ + / *` or `%20`. In a text where a listed name stands whole, each word of three letters or more of every listed name that starts with a capital is replaced too; in the referee's reference quote and in the notes, which are pieces of a longer text, that holds without a whole name.
- methodology: the replacement is applied when a render is made and when a kept render is read, so the renders kept by earlier versions are cleaned without being rewritten, and `keep renders` writes clean text from now on. A names list that is there and cannot be read (a link that leads nowhere, the `review` directory too, or a file that is not UTF-8 text) stops the read, so no text is read with its names in it; the list is read with any line ending, and a vertical tab, a form feed and the Unicode line separators end a line too, so two names are never read as one.
- Measured on this machine's review sample (221 sessions, 213 with text to judge; counts only): 186 email addresses in 44 sessions before (45 distinct; addresses at reserved domains and git remotes not counted) and 0 after; 18 numbers with a sign of a phone in 3 sessions, none left as it was; 182 whole listed names in 13 sessions before and 0 after, with no capitalised word of a listed name left in those 13 sessions. 55 of the 213 texts change, a second pass changes none, and all of them are read in about a second.
- Not caught, because it works by pattern. Names: one that is not listed; a word of a listed name in a text where no listed name stands whole, which cannot be told from an ordinary word (of the 23 sessions of the project the names come from, 6 keep such words: 9 capitalised ones and 42 uses of one three-letter word in capitals); two words of a three-word name in such a text; a lowercase word of a name; a lone word of fewer than three letters; a name inside a longer identifier; a name listed with an apostrophe and written without it. Addresses: a quoted local part; an `@` written as a JSON escape, as an HTML entity or as a full-width sign, or with spaces around it; a host with its points encoded; an address at a host written in numbers; the part of a name before a character that is no address character (the `o'` of a name with an apostrophe). Phones: groups joined only by spaces or only by points without a `+`, also after a country code of one digit and a hyphen (`1-800 555 0100`); a bare run of digits; a number glued to letters or an underscore, also by a hyphen or a `+`, or, for a number without a `+`, right after a point or two hyphens and, for one with a `+`, right after two more; a number without a `+` right after another number with neither sign and a hyphen, or glued to it; an area code in parentheses after two groups of digits joined by hyphens (`54-9-(11) 5555-0102`); a number without a `+` and with a group of one digit between its country code and its area code (`54-9-11-5555-0100` stays whole, and of `54 9 11 5555-0100` and of `54 9 (11) 5555-0102` the `54` stays); a number with letters, an underscore or a point and one digit glued after it, as an extension or a decimal has, which stays whole or keeps its last group; groups of two digits joined only by dashes; a number with a slash or with a tab between its groups; after a `+`, a point before one digit or before more than four, and a space or a parenthesis right after the `+`; without a `+`, spaces inside the parentheses of an area code; without a `+` or parentheses, three groups with a point or more than one mark between two of them, or with the plain hyphen and a letter or a digit right after them or after the last group joined to them, as an id has; of a second number with a space after its first group and such an ending, or with letters, an underscore or a point and one digit glued after it, the last two groups; a number with its area code in parentheses whose country code of three digits, glued to the parenthesis, is the third group of what stands before it; a group of up to three digits that is not joined for standing before an area code in parentheses, when what starts there is then not read as a number: a date follows the parenthesis, or the number stays whole by one of these limits; and a phone after a `+` whose first groups read as a date or as a machine address, whatever follows them but a digit glued to them or, after a machine address, a point and a digit (`+44.20.55.55`, `+44.20.55.55-0100`). Read as a phone though it is not one: other text that starts with a `+` and holds 8 digits or more in such groups (an added line of a diff that starts with numbers), up to the last group that those marks join, a number in parentheses with 6 digits or more after it (also a machine address, a long id or more numbers in parentheses), and three groups of digits where a dash joins two (`lines 1200-1350 2400`, an id such as `123-456-789`), with every group of up to four digits that one space or one dash joins to them (a count, also right before a parenthesis that opens no area code, a date or more sizes written after them). A reference quote or a note is a piece cut to a length, and of what the cut went through this stays: the cut word of a name, an address cut before its `@` or before a point and two letters of its host, a phone cut to fewer digits than its sign needs and, in whole or in part, one cut one digit after a point.

## methodology 1.22.4

- methodology: `triqual eval matrix harvest` reads a test command that pnpm runs in a workspace package: `pnpm --filter <package> test`, `pnpm exec <runner>` and `pnpm --filter <package> exec <runner>` (the filter also as `-F <package>` or `--filter=<package>`), with the runners it already knew. Only a command that started with the runner's own name was read, so a pnpm and vitest monorepo gave almost no case: of the 108 `tdd-implementer` dispatches of one such repository on this machine that have a transcript, 52 were `no-test-command` and 1 case was kept.
- methodology: the text of a here-document is never read as a command. A line of it that started with a runner's name was taken: the one case kept from that repository had, as its test command, a line of the note its agent wrote with `cat <<'EOF'`. A here-document is found as a shell finds it: the delimiter is the word after `<<` without its quotes, the text ends at the line that is the delimiter and nothing else (`<<-` strips leading tabs first), several opened on one line follow each other, and `<<` inside quotes, `<<<` and a shift in arithmetic (`$((1 << 3))`, `(( n << 1 ))`) open none, so an empty here-document does not hide the runner after it. A comment is read as a comment: a quote or a `<<` in it opens nothing, and its text is neither a test command nor a file the agent wrote.
- methodology: a brief that no `Read`, `cat` or `Write` gives is taken from its own file, when the file still exists and was last modified at or before the dispatch (it then holds the text the agent was given). An agent that printed its brief in a compound command (`cat <brief>; cd <dir> && git status`) left no whole copy in its transcript, so the dispatch was `brief-lost`. An excluded file and a file of another checkout are never opened, and such a brief is still `brief-lost`.
- methodology: `triqual eval matrix run` gives `setup` the `PATH` of its unit, as `screen` already did: the unit's `bin` directory first, then node's directory, then the caller's entries outside the home directory. In a run, `setup` had the caller's whole `PATH`, so it could resolve another `node` than the agent and the hidden tests then did, and a tool it installed for them (the repository's own `pnpm`) could not be put where they find it. The README shows a `setup` for a pnpm repository.
- Measured with the release and with this change on the same transcripts, no model: that monorepo, kept 1 → 66 cases of 108 dispatches (`brief-lost` 45 → 13, `no-test-command` 52 → 13); this repository, kept 11 → 14 of 23 (`brief-lost` 8 → 3). Every case the release kept is still kept, with the same prompt and the same test command, except the one whose command was a here-document line.

## methodology 1.22.3

- methodology: `triqual eval matrix screen` tells its model what a run's clone holds and asks about three ways a case is unfair, where it asked only whether the brief states what the hidden tests check. A run has the base version, without its git history, and what the repository's setup installs; of the files under the home directory it reads only the case's brief files and the installed methodology plugin, whose skills it can use, and a path into one version of that plugin counts as missing, because the next update removes it. A case is now also unfair when its brief or a brief file sends the work to something the clone does not hold, for rules that bind the work, for requirements or for sources (a helper command the clone lacks, such as a wrapper to run the tests through, does not count, and neither does a step the tests do not check, such as a report or a progress entry, also when the brief points outside the clone for how to do it; a rule that binds the work itself counts whether or not the tests check it), and when a hidden test would fail another solution that does what the brief asks: for each assertion on an exact text, call or structure the model looks at every place where the base version already does the same kind of thing, and the assertion must accept each way the brief does not rule out. When its verdict rests on base code it is not shown, it answers `unknown`, which leaves `fair` unset. The first screening run of the matrix showed why: 56 of its 155 units did not pass and none of them was a coding failure. In 45 the agent stopped, as its role says, because a brief file made a file outside the clone binding or told it to restore sources with `git show` on an earlier commit; in 11 a hidden test accepted one of several outputs or calls the brief leaves open. The screen had labelled all five cases fair. Measured on the 26 stored `tdd-implementer` cases with a passing check, labels removed first, against 23 unfair and 3 fair (18 of the unfair from the earlier audit and screens, 5 from reading the first run and checking each against its base commit). These are the cases the wording was tuned on, so the numbers are no held-out check: the next harvested cases are the first independent one. The result: the 1.22.2 instructions label 9 fair, 6 of them unfair; these label 4 fair in each of two passes, the three fair ones and one unfair case. Limit: that case is decided by files of the base version the model is not shown, and its answer changes from one ask to the next: `fair` in 4 of 9 asks, `unknown` or `unfair` in the others (the wording first committed for this change: 2 of 16, that is 0 of 7 in one hour, 2 of 7 in another and `unknown` in its two full passes; so few asks do not tell the two wordings apart on this case). A `fair` answer is stored and not asked again, so a case whose fairness rests on base code outside the files its diff changes still needs a label set by hand. A case that already has a boolean `fair` is not asked again: to have the stored cases judged by the new instructions, remove their `fair` and `fairWhy` and run `screen`.

## methodology 1.22.2

- methodology: a credential entry that answers `<model> requires usage credits` is a usage limit for the chain, so the next entry is tried. It was read as an error: `triqual eval matrix screen` asks `claude-fable-5-2`, and with a first subscription entry that does not serve that model every case was counted `failed` and no case was labelled, although the second entry answers. As with any usage limit, the move holds for the rest of the command: that entry is not asked again, also for another model, and a chain whose only entry answers this way stops as a chain with every entry at its limit does.
- methodology: `triqual eval matrix run` keeps what each unit's hidden tests printed, at `<evals>/matrix/test-output/<sha256>.txt` (the transcript's name, mode 0600, the whole lines within the last 1 MiB, the OAuth token replaced before the file is written, so a run killed while the tests run leaves no file that holds it). The output was discarded, so a `tests-failed` row could only be explained by rebuilding the run's files by hand. A unit that starts again removes the transcript and the test output of an earlier attempt before its setup, where the transcript used to stay when the setup failed. The agent's view and the grade are unchanged: results of 1.22.1 and 1.22.2 are comparable.
- methodology: `triqual eval matrix harvest` keeps a brief its agent printed together with other files in one command, `cat <brief>; echo ----; cat <common rules>` (joined by `;`, `&&` or a newline, or all by `&&` after `cd <dir>`). Only `cat <one file>` was read, so 13 of this repository's 24 `tdd-implementer` dispatches were `brief-lost` and a harvest kept no case. Each file's text is the output between the echoed lines, and nothing is kept from a command whose output does not split in exactly one way: an echoed text that is a line of a file or the end of one, a `cat` that reported a failure, an `echo` whose words a shell may not print as written (an option, an expansion, a comment, zsh's `=command`, a group), a `cd` followed by anything but `&&`, or any other command, option, pipe or redirection in it. The last file a command printed is stored as the tool result kept it, which can lack the final newline.
- methodology: `triqual eval matrix harvest` finds the commit of a task that was squashed after its dispatch. A commit made with `git commit -q` is matched by its subject, and only when exactly one commit that has it was committed inside the dispatch's time window; `task-close` squashes a task minutes later, so the commit that stays was committed outside it and the dispatch was `unreachable` (9 of this repository's 24 `tdd-implementer` dispatches). When no commit with the subject was committed inside the window, the commits authored inside it count instead: a squash keeps the first commit's author time. One match is still required, a commit committed inside the window always wins, and only a commit whose subject is exactly the wanted one counts by its author time (one that mentions it in its body does not).

## methodology 1.22.1

- methodology: a `triqual eval matrix run` agent can use zsh here-documents and `mktemp` without a template. Both wrote outside the unit's directory (zsh to `/tmp`, the macOS `mktemp` to the user's temporary directory, whatever `TMPDIR` says) and the sandbox profile refused them, so a role that stops on a refusal it cannot explain ended a run for a reason that was not the model's. The run's environment now sets `TMPPREFIX` under the unit's temporary directory, and the unit's `bin` carries a `mktemp` that passes a template under `TMPDIR` when it gets none.
- methodology: the prompt of every matrix run ends with a `## Sandbox` section: the run may write only under its unit's directory, and a refusal anywhere else, `/tmp` included, is the sandbox and not a policy denial. A run that wrote a file under `/tmp` by name stopped on that refusal too.
- Results recorded by 1.22.0 were measured with those refusals and without that section: do not compare them with results of 1.22.1. Each row carries its `pluginVersion`.

## methodology 1.22.0

- methodology: all six judges are a new version. Each judge prompt now has an `effort:` line in its front matter, next to `model:`, so the prompt hash of every judge changed, and each judge is a new version to score.
- methodology: a judge answers `unknown` when a session does not show enough to decide. It is recorded as `undecided`, and `score` counts an undecided verdict as wrong. The `judge` and `review propose` lines count `gone` (no transcript and no kept render: no model call, not an error, not left) besides `empty`.
- methodology: `triqual eval score` verdicts are `better`, `worse` and `not-enough-data`, and a line with no previous version is `dev: first` or, for the version already scored, `dev: unchanged`. The old `not-better` and `first version` are gone. `methodology:improving-evals` keeps a rewrite only when its `dev:` line ends `better`.
- methodology: `triqual eval review serve --rule` serves the owner's rulings on the judge test sessions (`rulings.jsonl`, `source: owner`). `triqual eval validate` on the test split counts only those rulings, and names the command when there are too few.
- methodology: `triqual eval matrix` measures one role across full model ids and efforts, on replay cases harvested from this machine's past `tdd-implementer` and `complex-implementer` dispatches. Five actions: `harvest`, `screen`, `run`, `report` and `compare`. Runs are sandboxed and use subscription entries only. Results are kept under `<evals>/matrix/`. A role change is reviewed with the `compare` output (see CONTRIBUTING.md, "Role changes").
- methodology: `triqual eval replay` is removed. `triqual eval report` still reads `<evals>/replay/results.jsonl` for a replay block, but no command writes that file any more.
- methodology: `triqual eval report` flags a role experiment's units with no observed model id, and an arm whose subagents ran two or more ids of its model family (mixed models, which force insufficient data).
- methodology: `triqual roles` lists, sets and resets the model and effort of each role on this machine (`roles set <role> [--model] [--effort]`, `roles reset <role>|--all`, `--harness claude` or `codex`). A setting is saved as `roles.<harness>.<role>` in `~/.config/triqual/config.json` and applied at once. For Claude only the installed roles plugin's cache copy is rewritten; a copy loaded with `--plugin-dir` or from a checkout is left alone.
- methodology: `npx triqual setup` and `bootstrap` take `--role-model <role>=<model>` and `--role-effort <role>=<level>`, which set Claude only. `bootstrap` has a `role-settings` step after `harnesses`. `triqual sync` re-applies the saved settings, because a plugin update installs fresh role files, and the SessionStart drift notice says `triqual: role settings not applied` while a saved setting is missing from them.
- Update the plugins, then rerun `/methodology:setup` (or `npx triqual setup`) so the installed `triqual` command learns `roles` (a plugin update does not replace that command), then run `triqual sync --yes`.

## roles 0.13.0 / workflow-gate 0.5.0

- roles: `role-defaults.json` ships the model and effort of each role, which `triqual roles` reads to tell `default` from `yours`. A saved setting is written to the role file of the installed copy; `triqual sync` and the next `roles set` or `roles reset` apply the saved settings again.
- workflow-gate: a role model you set with `triqual roles set` (`roles.claude.<role>.model` in `config.json`) counts under the costlier of its shipped family and yours, so a raised role is counted under that model and a lowered one stays under the family above it. A missing or broken config keeps the shipped table.
- Update the plugins, rerun `/methodology:setup` (or `npx triqual setup`) as in the methodology 1.22.0 note above, and run `triqual sync` (or `/reload-plugins`).

## triqual 0.2.0

- npm package: `npx triqual setup` takes the repeatable `--role-model <role>=<model>` and `--role-effort <role>=<level>` flags (Claude only; for Codex use `triqual roles set --harness codex`). If the installed methodology does not take them, setup says so and sets nothing up.

## methodology 1.21.0

- methodology: Windows. The executing-plans scripts run on Windows without local patches: `test-lock` checks liveness with signal 0 where Git Bash `ps` has no `-o` and never reuses an inherited marker (there is no portable parent walk), tolerates the `EPERM` a guard directory race gives, does not detach its child (a detached child opens its own console window that steals focus) and hides the window, kills the whole tree with `taskkill /T` on an interrupt, and starts the `npm`, `npx`, `pnpm` and `yarn` .cmd shims through a shell as one command string (an args array with `shell: true` is Node's DEP0190 warning). `stack.mjs` and `task-common` compare the paths of `git worktree list` (forward slashes, any case) with the ones `join()` builds through one helper (`samePath`), so phase and task worktrees are found. Off Windows nothing changes. These scripts are now shared through `scripts/lib/platform.mjs`.
- methodology: removing a worktree can no longer delete files outside it. On Windows `git worktree remove --force` follows a directory junction and deletes its target (it wiped a main checkout's `node_modules/.bin`). `task-close`, its undo and `stack.mjs done` now delete the worktree's `node_modules` directories through Node's `fs.rmSync`, which unlinks a junction or symlink instead of entering it, before git removes the worktree.
- methodology: `TRIQUAL_WORKTREE_INSTALL` replaces the per-worktree lockfile install (`npm ci` and the like, a full install per task worktree). It is a shell command run in the new worktree of `task-open --worktree` and `stack.mjs phase`; empty means no install. A command that links or copies the main checkout's `node_modules` turns a minutes-long install into seconds. A failure is the same exit 1 with an `Error:` line, and the lockfile install stays the default.
- methodology: the task reviewer, re-review and final (phase and seams) review prompts carry the test-lock rule the implementers already had: a new `[TEST_LOCK]` placeholder, tests only through it, on named test files, never a whole suite, a watch mode or a bare test runner beside other runs. The skill and the orchestrator prompt hand the command to the reviewers too.
- Already shipped in 1.18.0 and not repeated here: `triqual plan lanes` flags a laned task with no node `Test:` file (`lane-test`), and the 3-implementer cap is gone.
- Update the plugin and run `triqual sync --yes`. A machine that patched `test-lock` or `stack.mjs` by hand can drop those patches. Not changed: this release does not touch the Stop hook or add a script-version check to the ledger.

## methodology 1.20.2

- Codex now uses GPT-6.3 Astra at medium effort for planning and complex implementation, and high effort for final adversarial reviews. Claude Code keeps its existing Opus settings.
- Update methodology and run `triqual sync` to refresh generated profiles. Explicit local Codex profile overrides still take precedence.

## methodology 1.20.1

- methodology: `triqual sync` works with Codex on Windows (#119). Commands now start through `resolveSpawn` (`cli/lib/run.mjs`): on Windows it finds the command on `PATH` with `PATHEXT` and runs an npm `.cmd` or `.bat` shim through `cmd.exe /d /s /c` with every argument quoted, so `codex` installed with npm is found instead of failing with `spawn codex ENOENT` (which also made `codex-config` and `codex-depth` restore their edits). Repointing a Codex skill link no longer fails with EPERM on Windows: when the rename onto an existing directory link is refused, the old link alone is removed and the rename is tried again (`replaceAt` in `cli/lib/harness-links.mjs`; never anything that is not a link). Elsewhere nothing changes.
- Update the plugin and run `triqual sync` again; stale skill links (for example ones still pointing at an older methodology version) are repointed.

## methodology 1.20.0

- methodology: the evals can start from no labels. `triqual eval review propose` no longer requires the taxonomy's examples (at least 3 labeled sessions per category), since proposing is how the first labels are made; `check`, `judge`, `referee`, `rates` and `improve` still require them. The plugin ships `evals/taxonomy.example.json` with one category per shipped judge and code check and no examples: copy it to `<evals>/taxonomy.json`, run `triqual eval review propose --accept`, then fill each category's `examples` with three of the labeled sessions in `label-categories.jsonl` that show it.
- Update the plugin; nothing to migrate.

## methodology 1.19.0

- methodology: the dispatch records move out of the model and into the scripts, so the orchestrator and the main session make no `triqual tasks activity` call. In store mode `task-close` records the attempt's implementer (the plan's role; none for a `coordinator` task), each saved safety-reviewer and spec-reviewer output with its round, and each fix round (`review-fixer`, or the task's own `complex-implementer`); `stack.mjs done` records the phase's orchestrator dispatches (one per `Orchestrator: P<n>` ledger line) and its phase review (`Phase review: P<n> clean|fixed`), and `stack.mjs submit --open` the seams review of a plan of several phases. The model and effort are those of the attempt's `Arm:` line for the role, else the role's own settings. A row a script cannot record is a warning on stderr and never fails the command; `task-close` keeps what it recorded in `<workspace>/task-<N>-activity-<attempt>.json`, and `done` and `--open` add only what the store lacks, so a rerun records nothing twice. Not recorded by a script: re-reviews, briefs, phase-level fix rounds and re-reviews, and the planner (`writing-plans` records that one); `triqual tasks activity` still records any of them by hand. The `Dispatch Records` section of the orchestrator prompt and the `Skipped: activity record` ledger line of 1.18.0 are gone.
- Update the plugin and run `triqual sync --yes`; a plan in progress records from its next `task-close`.

## methodology 1.18.0 / progress-tracking 0.13.0

- progress-tracking: store schema V3 adds the `task_activity` table, one row per dispatch of a role with the model and reasoning effort it ran under. `triqual tasks activity <T<N>|P<N>|plan> --activity <what> --role <role> [--round <n>] [--model <m> --effort <e>] [--arm <experiment>/<arm>]` records one (without `--model` and `--effort` it reads the role's own settings from the installed `roles` plugin) and `triqual tasks activities [--plan] [--json]` lists them. Store mode only: elsewhere the command exits 2. The rows go with `tracking export`, the daily snapshots and `tracking restore`. The first command of this version that writes migrates the store, and an older progress-tracking then refuses it, so do not downgrade.
- progress-tracking: `triqual plan lanes` reports `lane-test`: a task of a laned phase with no `Test:` path that is one `.mjs`, `.js` or `.cjs` file (a test listed under `Create:` is the usual cause) would be refused by `task-open --worktree` and run serially, and the checker had passed it. A closing task, a `coordinator` task and a plan with a `**Landing test:**` are not reported.
- methodology: `executing-plans` no longer caps the implementers that run at once. The "at most 3" rule and its slot wording are gone from `references/parallel-tasks.md` and the orchestrator prompt; workflow-gate's per-model `Agent` burst cap is the only limit, and a denied dispatch is waited out and retried. The orchestrator records every dispatch with `triqual tasks activity` in store mode (see Role arms in the skill).
- Update the plugins and run `triqual sync --yes`. Any plan checked before this release may now report `lane-test`: run `triqual plan lanes <plan.md>` on a plan you have not started and fix it before execution.

## methodology 1.17.0

- methodology: role transcript replay. `triqual eval replay harvest --role <R> [--since <ISO>] [--json]` reads the past dispatches of a role from the Claude Code transcripts and keeps one replay case per dispatch whose hidden tests fail at the base commit and pass at the original one, each checked in a fresh clone that holds only those two commits, with no model call. It prints counts only, with the exclusion reason of each dispatch it did not keep. A repository is validated only when `~/.config/triqual/replay-repos.json` (or `$XDG_CONFIG_HOME/triqual/`) has an entry for it.
- methodology: `triqual eval replay run --experiment <id> [--sample <n>] [--runs <k>] [--seed <s>] [--concurrency <c>] [--auth <arm>=<file>]... [--paid] [--dry-run]` replays the harvested cases of an active or paused role experiment in isolated clones per arm, each arm with its own credential chain file (`--auth`, or the default one), and appends one JSONL line per finished unit to `<evals dir>/replay/results.jsonl`; a rerun skips the units already recorded. `--dry-run` prints the sampled cases, the run count and the USD estimate per arm, and spawns nothing.
- methodology: each replay clone of the runner holds only its base commit (a depth-1 fetch: no refs, remote, alternates or later history), so the agent cannot read the original change or the hidden tests from git; the prompt's `{{CASE}}` is a private copy of the case's `files/`, removed after the unit. The agent runs with `TRIQUAL_REPLAY=1` and a private `TRIQUAL_EVALS_DIR`, and the SessionStart hook (`drift.mjs`) then writes no arm record and prints no evals notice. An agent that hits its time limit is recorded as outcome `timeout` (its process group is killed) and counts as a fail in every rate, `triqual eval report` included. Known limitation: the replayed agent runs unsandboxed and could reach the original repository by absolute path; its brief only names `{{WORK}}` paths.
- methodology: `triqual eval report` prints the paired `replay` rows of a role experiment with replay results: per arm, the pass rate with its interval, and for each arm but the control the paired difference with the control, the discordant cases and the verdict, then the pass rate per repository. The live rows of a review-fixer experiment are task-level, and the report says `task-level: not attributable to review-fixer`.
- Update the plugin; write `replay-repos.json`, then harvest.

## methodology 1.16.1

- methodology: role experiments get their cost per task. `triqual eval report` joined a task's subagent cost on the project directory of the arm assignment, but a plan run from a worktree records the worktree as its cwd while the controller's subagent transcripts live under the main checkout's project directory, so every role row showed no cost and no verdict could be reached. A task's cost now also counts the `T<N> <role>` subagents in any project whose dispatch prompt names the plan. The subagent runs are read once per report. On this machine the report went from no cost to cost on 184 of 184 decided tdd-implementer tasks and 49 of 53 review-fixer tasks.
- methodology: `triqual eval report` says on stderr when a session was assigned after the newest session of the sessions store (the report reads the store and never refreshes it; `triqual eval sessions` and `triqual eval improve` do). A stale store had shown a session experiment with n 0.
- Update the plugin; nothing to rerun.

## methodology 1.16.0 / roles 0.12.0 / progress-tracking 0.12.0

- methodology: `triqual eval cases <pluginDir> [--case <name>]... [--runs <n>]` runs named replay cases once each (three runs by default, a majority passes; scaffolded cases run with `--scaffold`), and `triqual eval variant --role <R> --out <dir> [--model] [--effort] [--prompt]` makes a role variant.
- methodology: staged trust in `eval cases`. `triqual eval cases` runs own-code plugins from a staged copy. Own code is a plugin tracked in this repository: its realpath is under the repository's top level and its `.claude-plugin/plugin.json` is tracked by git. The copy has every `dependencies` member removed from `plugin.json` and runs with `--trust-plugin`. Every other directory, an `eval variant` output included, is never trusted and runs as it is; evaluate a variant from a terminal, where the first `claude plugin eval` run asks to trust it. `triqual eval skills` is unchanged and still runs without `--trust-plugin`. This is what lets methodology's own cases run unattended.
- roles: twenty role cases in `plugins/roles/evals/cases/`, two per role: nineteen from this release plus the execution-port plan's `tdd-implementer-escalates-oversize`.
- progress-tracking and methodology: the `**Eval:**` task line, read by both plan readers as `task.eval`, and `triqual plan lanes` reporting `eval-missing`, `eval-plugin` and `eval-case`. `writing-plans` asks for the line and the plan audit checks that each case would fail without its change.
- methodology: the Phase check of `executing-plans` runs the phase's cases once per plugin and ledgers `Eval: P<n> <plugin> <k>/<m> passed <usd>`. A failing phase case reopens only the phase tip; on any other task it gets a `roles:review-fixer` fix commit, ledgered as `Eval fix: P<n> <sha> — T<N> <plugin>/<case>`. The role-arm lookups are only for a task's implementer, fixer and reviewer.
- methodology: three methodology cases (`phase-check-runs-eval-cases`, `plan-task-names-eval`, `task-arms-only`). A no-op variant for a discrimination check needs a strict body, for example "You are a placeholder agent ... ignore every message ... reply exactly: no findings"; a one-line "Reply: no findings." still reviews.
- Update the plugins and run `triqual sync --yes`; nothing to rerun.

## progress-tracking 0.11.0 / methodology 1.15.0 / roles 0.11.0

- progress-tracking: `triqual tasks retier T<N> <tier> --redeclare --reason "<text>" --plan <plan>` lowers or raises the tier of a pending or blocked task after a plan re-cut, the plan file declaring the tier first. Plain `retier` is unchanged (raise-only).
- methodology: `scripts/test-lock` serializes test runs per repository (exit 75 on a wait past `TRIQUAL_TEST_LOCK_TIMEOUT_MS`). `task-close` runs its landing tests through it, and a busy lock is rerun, never undone; the Phase check is run through it.
- roles: the size cap and the test-lock sentence in the three author agents (`tdd-implementer`, `complex-implementer`, `review-fixer`), and one replay case.
- Update the plugins and run `triqual sync --yes` and `triqual doctor`.

## methodology 1.14.2

- methodology: `triqual role-eval escapes scan` is precise enough to keep its records. Files every release touches (`CHANGELOG.md`, `README.md`, `plugin.json`, `marketplace.json`, `package.json`, `package-lock.json`) no longer tie a fix to a task; a fix commit is one escape, of the task that shares the most files with it (then the latest shipped, then the lowest task number); and a fix that ships together with a task of the same plan is that plan's own work, not its escape. Over this repository's history the scan finds 35 escapes where it found 98.
- methodology: skill replay. A case passes when most of its runs pass (2 of 3), not only when all do; the suite is graded with a Sonnet judge (`--judge-model sonnet`: the default Haiku judge failed long replies a reader would pass); the `stopped-early` case is a written decision exercise (it gave the model no shell, so stopping was right) and its graders accept a read-only check first and holding back a dependent step; `heavier-than-needed` judges only the process the assistant adds, not the team's own CI, review and deploy.
- methodology: silent wrong results fixed. An experiments file whose `experiments` is not a list, or a snapshot without categories, is refused instead of read as empty (which read every session as healthy); `triqual eval launch` assigns no arm when you pass your own `--settings`, and says so, and says when an assignment fails; `start` and `stop` re-check the experiment inside the lock; an empty arm or model is refused; a failing snapshot check exits 1 with one line; the hook tests no longer reach the real home's evals directory.
- Update the plugin. A skill experiment started on 1.14.1 or earlier scored cases with the old rule: stop it and start a new one.

## methodology 1.14.1

- methodology: `triqual eval experiments start` refuses an experiment that its records could never use: an `id` or an arm name outside lowercase letters, digits and `-`, and, for a role experiment, an arm whose `role` is not a bare role name (`planner`, not `roles:planner`) or that has no `model` or no `effort` (`low`, `medium`, `high`, `xhigh` or `max`). Before, such an experiment started and every record for it was refused, so it never got rows (or `triqual eval arm` printed `null null`). An experiments file that holds one is refused by every `triqual eval` command that reads it; fix the id, the arm names, the role, the model and the effort.
- methodology: `triqual eval report` gives a role experiment that was started and then paused its rows, as it does a session experiment; only one that was never started has none.
- methodology: the audit's `eval_sessions` dataset lists only the sessions of the `--project` (by project directory name), as the other datasets do, not every project on the machine; the collector's header no longer calls it read-only (it refreshes the sessions store).
- methodology: the phase review asks for a finding's task as `T<N>`, the form the `final-escapes` record takes; `finishing-branch` runs the `Test:` files of a stacked phase that has no `**Phase check:**` line; `writing-plans` says the planner dispatch's description is `planner <plan file name>` with its `.md`, which is how the planner's cost is found.
- Update the plugin; nothing to rerun.

## methodology 1.14.0 / roles 0.10.0 / workflow-gate 0.4.1

- methodology: experiments. An experiments file (`~/.config/triqual/experiments.json`, or `TRIQUAL_EXPERIMENTS_FILE`) names the arms of a session, role or skill experiment; `triqual eval experiments [start <id> | stop <id>]` lists and starts them, `triqual eval launch` starts `claude` and assigns a new interactive session its arm (install the `claude` alias with `triqual eval launch --install`), and `triqual eval report [--experiment <id>] [--json]` prints a row per arm: units counted, healthy rate with its Wilson interval, cost median, the difference with the control and the non-inferiority verdict.
- methodology: the audit dashboard gains the datasets `eval_report` (the report's rows), `eval_sessions` and `cost_per_task` (the USD of the subagents of each task).
- methodology and roles: the new `roles:planner` agent (roles lists ten) writes the plan draft, and `writing-plans` dispatches it; `triqual eval arm --kind role --role <R>` says which arm of a role experiment a unit of work belongs to, and `triqual eval plan-review` records one planner outcome per plan (the plan's parallelism, the plan review's finding counts, the planner's cost). The role-eval store gains the `plan-review` kind, optional `arms` on a `task-review` and optional `category` and `summary` on a `final-escapes` entry. workflow-gate's role map gains `planner` (Opus), so an Agent start of `roles:planner` counts against the Opus cap.
- methodology: escapes are found, not only reported: `triqual role-eval escapes scan [--since YYYY-MM-DD]` reads git (a `fix` commit within 14 days of a closed task that touches its files, a revert) and CI (a failing default-branch run, through `gh`) and appends each post-merge escape once. Run it once after updating. `executing-plans` records escape categories, stamps each record with its plan and records the role arm a task ran under.
- methodology: skill replay. `triqual eval skills --experiment <id> [--paid]` runs the skill suite (`claude plugin eval`) of each arm of a skill experiment through the credential chain and writes `skill-runs/<id>/<arm>.json`; the first cases are in `evals/cases/`. `triqual eval report` turns the two suite runs of a skill experiment into one row per arm (a case is a unit: passed is healthy, its cost is the USD of its runs), with the same verdicts as a session experiment.
- methodology: local verification runs the tests of the change, never the whole suite: the Phase checks run the `Test:` files of a phase's tasks, the branch finish runs the tests of the change (the changed test files and the tests of the changed modules), and the whole suite is CI's, on push.
- Update the plugins and run `triqual sync --yes` and `triqual doctor`; the experiments need an experiments file to do anything, and a run in progress finishes on the version it started with.

## progress-tracking 0.10.0 / methodology 1.13.0 / roles 0.9.0

- progress-tracking: new `triqual plan lanes <plan.md> [--json]` checks a plan's layout: for each phase its `**Parent:**`, its `**Lane:**` lines and its dependencies are compared with what the phase needs, and it prints each phase's critical path and parallelism, then the plan's, then one line per violation with its fix (`no-parent`, `false-parent`, `missing-parent`, `no-lanes`, `lane-files`, `lane-depends`, `several-tops`). Exit 0 clean, 1 any violation, 2 a bad argument or a file that is not a plan. The plan parser reads `parents` (a join has several), `lane` and `sequentialBecause` (the `**Sequential because:**` line), and `triqual plan check-collisions` treats a join as a descendant of each parent; its `--diff` reads a join from the join commit. Update the plugin; nothing to rerun.
- methodology: plans are laid out to run in parallel. `writing-plans` gains a Parallel layout section (lanes, frontier parents, joins, a closing task) and `brainstorming` slices carry `**Depends on:**`. A worktree task of `executing-plans` lands on the phase branch as soon as its review is clean, with no wait for an earlier task; a task built in the main checkout runs alone; the orchestrator runs a batch per lane; the ledger records `Serial: <reason>` for a task or phase that did not run beside another. `task-open` and `task-close` write `Opened:` and `Closed:` time lines (`TRIQUAL_NOW` sets the time, for tests), and the new `scripts/timeline.mjs PLAN_FILE` prints a run's wall-clock, task time, achieved parallelism and planned parallelism, with a row for each phase and the phases at once. Phases whose parents are submitted run at the same time: `stack.mjs` keeps `startedAt` and `doneAt`, `base`, `workdir` and `parents` for each phase under a state lock, `squash --phase N` folds one phase, a phase started while another holds the main checkout gets its own phase worktree (`workdir:`), a join starts at one commit that merges every parent, `status` prints `ready` and `base`, `phase-resume` names the ready phases, and the task scripts read and land in their own phase's checkout, an undone landing that has not restarted no longer blocks the main checkout, `task-open` writes `Rerun: T<N>` when the sequential re-run starts and refuses `T<n> cannot open in a worktree while T<m> is undone and waits for its sequential re-run`. The main session starts every ready phase at once and dispatches one orchestrator for each; the procedure is in `references/concurrent-phases.md`. Update the plugin and run `triqual sync --yes` and `triqual doctor`; a run in progress finishes on the version it started with.
- roles: the `phase-orchestrator` runs beside other orchestrators, one for each running phase, in its phase's checkout. Update the plugin and run `triqual sync --yes` so `~/.claude/CLAUDE.md` carries the changed rules; a run in progress finishes on the version it started with.

## methodology 1.12.2

- methodology: the SessionStart `evals:` lines (judges below the bar, failed steps) are now given only to a session whose working directory is inside a checkout of this repository (a directory holding `plugins/methodology/evals/judges`, not under `~/.claude/plugins` or `~/.codex`). Before, every session on the machine got them, in every project and harness, and sessions elsewhere ran the improving-evals round in the plugin marketplace clone and collided with the session that had the round. The hook reads the session's `cwd` from its stdin payload (the Codex and Grok bridge passes it through). The `methodology:improving-evals` skill now says to run only in a checkout of this repository and to stop when another session already has the round (its `evals/<report name>` branch exists or an `eval.mjs judge` process for the round is running). Update the plugin; nothing to rerun.

## methodology 1.12.1

- methodology: a session with nothing to judge no longer fails the round. A sample session whose transcript holds no user or assistant text is skipped by `triqual eval review propose`, `triqual eval judge` and `triqual eval referee`: no model call, not an error, not left. The last line of each gains `; empty <k>`, the round's report gains `empty`, and a round whose only problem is such sessions exits 0. `triqual eval review sample --more` no longer draws them.
- methodology: the redacted render of each review-sample session is kept in `review/renders/<sessionId>.txt` in the evals directory (mode 0600), by a new `keep renders` step of `triqual eval improve` (report key `kept`), so a labeled session can still be judged after the host deletes its transcript. Sessions of `judgeExclude` projects are never kept (a kept render of a session that became excluded is deleted), and a session whose transcript changed within the last hour is neither drawn nor kept until a later round, so a running session is not frozen at a partial text. The draw's window is by last activity: `review sample --more --since` compares a session's last activity, each added row records the draw's time as `at`, and a round draws sessions active after the previous draw's time minus one hour, so a session that was still running waits one round and is not lost. Update the plugin; nothing to rerun.

## methodology 1.12.0

- methodology: new `triqual eval improve [--more <k>] [--paid]` runs one unattended round over the review sample: it refreshes the sessions store, draws `k` (default 30) newer random sessions, proposes labels, runs the code checks and the judges, settles disagreements with a referee, scores and validates every evaluator, computes the failure rates, and writes the round's report to `rounds/<YYYY-MM-DDTHHMMSSZ>.json` in the evals directory. It exits 3 when a step after the first failed; the report names each failed step in `failed`.
- methodology: the steps are commands of their own. `triqual eval review propose [--accept] [--paid]` has a model propose each sampled session's label and failure categories (`review/reference.jsonl`); `triqual eval referee [--category <id>] [--paid]` rules on each case where a judge contradicts a label (`rulings.jsonl`) and applies the rulings to `label-categories.jsonl`; `triqual eval check [--category <id>]` records a verdict for each code check; `triqual eval score [--category <id> [--against <version>]]` prints each evaluator's confusion counts per split and compares its dev score with the version it replaced, or with exactly the version `--against` names (`scores.jsonl`); `triqual eval rates` prints each failure's rate by month and by methodology version. `triqual eval review sample --more <k> [--since <date>]` adds sessions to an existing sample, and sessions record the methodology version.
- methodology: a credential entry of `eval-auth.json` marked `"paid": true` is used only with `--paid`; a chain made only of such entries says so and calls no model.
- methodology: new skill `methodology:improving-evals` (twelve skills now). It runs one round, rewrites each judge prompt the round flags from the train split's notes, keeps a rewrite only when the dev score is strictly better, records each attempt in `revisions.jsonl`, and ships what it kept. The SessionStart hook adds a line when the newest round has a judge below the bar that no attempt names, and one when it had failed steps.
- Update the plugin; nothing to rerun. The weekly schedule is optional: see "Evals improve loop" in the plugin README.

## methodology 1.11.0

- methodology: new `triqual eval judge --category <id> --sessions <file>` runs one session judge over the listed sessions. The judge prompts are `evals/judges/<id>.md` (front matter `model: <full model id>`, one failure each); the model call goes through `claude -p` with the credential chain of the owner's `eval-auth.json`, the transcript rendered for the judge passes through `redactSecrets`, and a usage limit writes no verdict.
- methodology: new `triqual eval validate --category <id> [--split dev|test]` measures a judge against the owner's labels (TPR and TNR with Wilson 90% intervals) and writes `validation.json`; a judge is usable with at least 15 positives and 15 negatives and both lower bounds at 0.7 or more. A prompt that names a dev or test session is refused.
- methodology: the failure taxonomy is the owner's file `taxonomy.json` in the evals data directory (`~/.local/share/triqual/evals/`, or `TRIQUAL_EVALS_DIR`), no longer a file of the repository. The repository ships a judge prompt for each of its `judge` categories (`broke-standing-instruction`, `unverified-claim`, `unchecked-premise`, `heavier-than-needed`, `stopped-early`, `harmful-side-effect`) with invented examples, and the code check `owner-chased-progress` (`cli/lib/eval-checks.mjs`).
- Update the plugin; nothing to rerun. A judge is trusted only after `triqual eval validate` reports it usable.

## methodology 1.10.0

- methodology: new `triqual eval` command, the start of the evals and A/B work. `triqual eval` dispatches to `cli/eval-<name>.mjs` and lists each with its summary, so a later subcommand needs no edit to the dispatcher. The shim lists `eval` (its `--help` is forwarded from methodology 1.10.0).
- methodology: `triqual eval sessions [--since] [--until] [--project] [--json]` reads the main Claude Code transcripts, keeps one line of signals per session (cost, context size, compactions, idle cache rewrites, stop-hook blocks, tool errors, user messages) in `sessions.jsonl`, and lists them. It never prints message content.
- methodology: `triqual eval review sample [--n 100] [--seed <int>] [--force]` draws a stratified sample of interactive sessions (half random, a quarter by cost, the rest outliers) and `triqual eval review serve [--port <n>]` serves it on a loopback-only page (`127.0.0.1`) where each session is labeled good or bad. The page is reachable only from this machine: the server binds to `127.0.0.1`, checks the `Host` and `Origin` headers, and requires a per-run token, embedded in the page it serves, on every label POST; the printed URL is plain.
- The data lives under `~/.local/share/triqual/evals/` (or `TRIQUAL_EVALS_DIR`): directories 0700, files 0600. Update the plugin and rerun `/methodology:setup` (or `node bin/bootstrap.mjs` from a clone) so the shim lists `eval`.

## methodology 1.9.3 / roles 0.8.1

- methodology: hunters are no longer dispatched. The phase review of `executing-plans` (step 8) sends none: `roles:final-adversarial-reviewer` runs with no candidates (`[CANDIDATES_PATHS]` is always "none"), the ledger line stays `Round 1: P<n> — hunters 0/0`, and a phase writes only its `final-escapes` record. `reviewing-code` drops its two hunters, so a review is one `roles:spec-reviewer`. The 2026-11-12 performance audit showed the hunters yield too little for their cost.
- methodology: the global rules mark `roles:hunter` as dispatched by none since 2026-11-12. `hunter-prompt.md`, the `roles:hunter` agent and the `hunters` record kind stay for A/B tests; the role-eval store and its readers are unchanged.
- roles: the README says the hunter is no longer dispatched.
- Update the plugins and run `triqual sync --yes` so `~/.claude/CLAUDE.md` carries the changed roles table.

## methodology 1.9.2

- methodology: `cli/lib/prices.json` adds Claude Fable 5.2 ($8 / $40 per MTok, cache read $0.20) and corrects the Claude Sonnet 5.5 cache read to $0.10 (was $0.20), at the list of 2026-11-03. `triqual cost` had dropped every Fable 5.2 message from its totals and counted Sonnet 5.5 cache reads at twice their price.
- methodology: the `auditing-performance` collector keeps roles under $0.50 as one `other` row per window, so its totals equal `triqual cost`, and writes an `escapes` dataset (final-review escapes per task, by window, tier and severity). The skill checks the price table against the transcripts' models and describes the machine-wide run (`--project -`).

## workflow-gate 0.4.0 / methodology 1.9.1

- workflow-gate: higher caps per model, for Workflow scripts and for Agent/Task starts in the 120 s window: Fable 4 (was 3), Opus 10 (was 8), Sonnet 15 (was 12); Haiku stays unlimited. The `WORKFLOW_MAX_*` overrides are unchanged.
- methodology: the global rules state the new caps.
- Update the plugins and run `triqual sync --yes` so `~/.claude/CLAUDE.md` carries the new caps.

## progress-tracking 0.9.1 / methodology 1.9.0

- methodology: looser review tiers. `tier-check` raises to heavy only for a sensitive path or more than 1000 code lines (was 300 changed lines), and from light to standard only for prompt-like Markdown or more than 300 code lines (was 100). Code lines leave out tests, Markdown, lockfiles, data files (`.json`, `.jsonl`, `.ndjson`, `.csv`, `.tsv`, `.txt`) and media. A new file, a lockfile or a binary change no longer raises by itself, and a fix round follows the same rules as a first build. Evals, fixtures and datasets (`**/evals/**`, `**/*.eval.*`, `**/fixtures/**`, `**/datasets/**`) are default test paths, so an eval task stays light. `writing-plans` tiers by what a task touches, not its size.
- progress-tracking: the heavy-tier warning at plan registration fires above 50% heavy (was 80%).
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session.

## progress-tracking 0.9.0 / methodology 1.8.0 / roles 0.8.0

- progress-tracking: `triqual plan generate` and `triqual plan check-collisions` (with `--diff`, which lists the old path of a renamed file); `write plan --all` registers every plan of a directory in one call and refuses an already registered plan up front; the plan reader reads each task's `Create`, `Modify` and `Test` files, the `Parent` and `Validate` phase fields, the `Landing test` header and `Depends on: none`; `tracking add` records external commits; tracking resolves from `TRIQUAL_TRACKING_ROOT`.
- methodology: `executing-plans` supports initiatives (forest plans). Phases start and squash from their parent, `submit` opens forest phases as plain draft PRs (also on `github.com-*` SSH aliases), `stack status` prints the tree, a `validate` script records CI verdicts per phase, `phase-resume` writes a resume brief, and a plan's `Landing test` command lands parallel tasks. `writing-plans` documents the `Parent`, `Validate` and `Landing test` fields and a simplicity check.
- roles: the auditors and brainstorming look for the simplest design.
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session. Codex reads the same skills through its `~/.codex/skills` links, so it follows the update.

## progress-tracking 0.8.0 / methodology 1.7.0 / roles 0.7.0

- progress-tracking: `triqual tasks reconcile [--plan <plan.md|ledger>] [--apply] [--json]` proposes the state of every non-done task from git evidence (the commits that touch a task's `Create:`, `Modify:` and `Test:` files and match its planned commit line) and, in store mode, from the task's progress entries. It is for a ledger that is out of step with its commits, such as after a migration. Without `--apply` it opens the store read-only, takes no lock and writes nothing; with `--apply` it writes only the high-confidence proposals, through the ordinary `start` and `done` transitions. The classifier is `lib/reconcile-evidence.mjs`; the docs say how to reconcile after a migration.
- roles: the `hunter` is evidence-bound. A candidate carries the concrete trigger input or state, the traced path to the wrong result and the expected result against the actual one; a candidate whose trigger cannot be named is not reported, and a hunter reports at most 3 candidates, the strongest first (it aimed for about 5 before). A `correctness` hunter given a `Scope:` line covers everything the line names (correctness, state and spec drift) in its one candidates file.
- methodology: the phase review sends one or two hunters instead of 3. A `correctness` hunter always, which absorbs spec-drift and state, and a `security` hunter only when the phase range touches a sensitive path (`tier-check`'s default sensitive paths plus the plan's `**Sensitive paths:**`). The reference is 2 per phase (3 before this release, 4 before 2026-10-29), 1 sent when the phase touches no sensitive path; the closing hunter total in `executing-plans` follows. The phase reviewer checks every candidate by running or tracing its trigger. Task-level reviews still send no hunters.
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session.

## roles 0.6.0 / methodology 1.6.0

- roles: verification is focused. `tdd-implementer`, `complex-implementer` and `review-fixer` run the task's `Test:` paths plus the tests of the modules that import what changed, with typecheck and lint scoped to the touched files, and never the full suite (CI runs it). `safety-reviewer` accepts that focused evidence and never flags a missing full-suite run.
- methodology: a task's review is light, and the heavy review happens at the phase end. A light task gets the safety gate alone, a standard or heavy task gets the gate and `roles:spec-reviewer` in one round (`heavy` still picks the role and is still raised by `tier-check`, but its per-task review is capped at standard), and no task sends hunters: the 3 hunters run only at the phase review. The default phase check, when a phase declares none, is the union of its tasks' `Test:` paths run focused.
- methodology: `writing-plans` plans every phase in parallel lanes first. A task carries a `**Lane:**` letter, lanes have disjoint `Files` and no `Depends on` across lanes, and a closing task depends on every lane and runs the phase check. A phase that is not laned writes `**Sequential because:**` with a real reason; the plan review checks both.
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session.

## progress-tracking 0.7.2

- The plan reader reads the optional `**Test paths:**` header line; lines in those paths never count toward the 300-line heavy limit or the light allowance. This is the same change as methodology 1.5.0's copy of the reader, and the copies test pins the two byte-identical. No other behavior changes.
- Update with `triqual sync --yes`, then `/reload-plugins`.

## roles 0.5.0 / methodology 1.5.1 / workflow-gate 0.3.3

- roles: `spec-reviewer` now runs on Opus (it was Sonnet), effort medium unchanged. Evidence: a replay of 8 tasks gave Opus recall 0.67 and precision 0.65 against Sonnet recall 0.26 and precision 0.64, at about twice the spec-review spend per task at list prices. The Codex routing for `spec-reviewer` is unchanged (already Terra at high effort).
- methodology: a phase review sends 3 hunters (correctness, security, spec-drift) and drops `state` from phase reviews; the task-level hunters are unchanged. The phase reference budget is 3 (it was 4 before 2026-10-29). The global rules' role table follows the new `spec-reviewer` model.
- workflow-gate: `ROLE_MODELS` counts `roles:spec-reviewer` as an Opus agent against the per-model caps.
- Not changed, because the calibration found no data or no gain: `hunter` (Haiku, medium), the `final-adversarial-reviewer` effort (low), the `tdd-implementer` effort (high), `review-fixer` (no turn or time budget, no `BLOCKED: budget`), `safety-reviewer` and `complex-implementer`, and the reviewer model per tier otherwise. The role-eval code and records are untouched.
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session.

## methodology 1.5.0

- New skill `auditing-performance`: audits the cost, speed and review yield of the plugins and roles from the machine's own records, with a collector script, and feeds the gaps back into the skill.
- Light is the default tier. `tier-check` ignores test lines when it counts a task's changed lines, and the light allowance is 100 lines.
- `tier-check` reads an optional `**Test paths:**` line in the plan header, so a repository's own test locations count as tests.
- `executing-plans` moves its reference sections (setup, records, ledger vocabulary, parallel tasks, worktrees, final review, example) from `SKILL.md` to `references/*.md`, and gains controller guidance, "Running the session cheaply".
- Update the plugin and run `triqual sync --yes`, then reload plugins or start a new session.

## roles 0.4.2 / methodology 1.4.3

- Lower the final adversarial review to Opus at low effort, with Astra at low effort in Codex.
- Prefer Terra 6.1 for Codex implementation, review fixes, spec review, complex implementation and phase orchestration; preserve each role's existing effort level.
- Update the plugins and run `triqual sync --yes`, then reload plugins or start a new session to load the new role defaults.

## progress-tracking 0.7.1

- The run board opens on a project board when two or more repos are registered: a summary bar with four count chips and four urgency lanes (Needs you, Running, Up next, Done & quiet), one row per project; click a row to open its plan.
- Update with `triqual sync --yes`, then `/reload-plugins`.

## methodology 1.4.2

### Changed

- **No pause between phases.** `executing-plans` no longer ends its turn after each phase's `submit` asking for
  `/clear` and "continue the plan": the next phase starts at once in the same session, and compaction (with the
  ledger and `stack.mjs status` as the resume point) handles context. The seven stops are framed as decisions only the
  human can make; anything a ruling can settle is not a stop, and the only other stop is one the human agreed to in
  advance.

## progress-tracking 0.7.0

- The run board now pushes live snapshots over SSE, defaults to port 47800, remembers its theme, and puts active repos and tasks first.
- Six asynchronous hooks record session and agent ids with safe tool labels in a separate private `sessions.db`; `TRIQUAL_SESSIONS=0` disables recording.
- The collapsible Agents panel shows parent-linked cards and newest-first feeds with optional read-only claude-mem notes; viewer selections survive pushes.
- Update with `triqual sync --yes`, check `triqual doctor`, then `/reload-plugins` to load recorder hooks. Synchronous harnesses such as Grok pay about 120 ms per event.

## progress-tracking 0.6.0

### Changed

- **`triqual ui` is the run board.** The dashboard shows one registered repo at a time, with a switcher, instead of
  every repo on one page. For the repo in view it has a tab per plan, a plan rail with a cell per task, the plan's tasks
  with filter chips (Open by default, All, and one per status), the latest progress entries, and the `status.md` text
  in a folded panel. An empty registry, a repo with no plan, a plan with nothing open, a blocked plan and a lost
  connection each have their own state, and a failed refresh keeps the last good data under a banner. The fonts (Geist,
  Geist Mono and Bricolage Grotesque) ship with the plugin, so the page loads nothing from outside. The guarantees are
  unchanged: it binds `127.0.0.1`, answers `GET` only for a fixed list of paths, checks the `Host` header, and sends
  `Content-Security-Policy: default-src 'self'` and `Cache-Control: no-store`.

## progress-tracking 0.5.4

### Fixed

- **An older database is never told to restore.** When a read-only open refuses a database of an older schema (the
  Stop hook, the session-start notice, the store `pre-commit`), the message no longer appends `recover with triqual
  tracking restore`: its own text already names the fix, any write such as `triqual tracking add`, and a restore would
  only throw entries away.

## methodology 1.4.1

### Fixed

- **A Codex revert acts only on a value still as `triqual sync` wrote it.** `triqual sync --harness codex` now records
  the value it wrote for each `config.toml` key it changed (`project_doc_fallback_filenames`, `[agents] max_depth`, and
  the `enabled` key of a superseded plugin). `triqual sync --remove-harness codex` puts a key back only while it still
  holds that value; one you changed since is left as you set it and named in the step's detail. A record made before
  this release has no recorded value, and the revert uses the one value sync always wrote for that key.
- **A missing `triqual` is an actionable Error.** `task-open`, `task-prep` and `task-close` need `triqual` whether or
  not the repo is opted in (`triqual tasks`, `triqual role-eval record`). With none on the `PATH` the first script exits
  1 with an `Error:` line that says so and how to install it, and `executing-plans` treats that as a stop instead of
  "not opted in".
- **The landing close names up to 200 dropped untracked files.** When `task-close` removes a worktree it drops its
  untracked files (an install's output, say) and names them on stderr; it named 5 and now names up to 200, then
  `, and N more`.
- **The permanent exit-3 landing refusals point to the abandon recipe.** The two refusals that no rerun clears (the
  landed commit is not on the phase branch, and a landing that is neither tested nor the phase tip) now end with the
  steps to abandon the landing, from the Refusals section of `executing-plans`.
- **Review fixes to parallel tasks.** An undone landing stays undone: `task-close` refuses the task (exit 3) until the
  sequential re-run has a `Prep:` line, and a rerun finishes an undo that died between its reset and its ledger lines. A
  `--head` that is behind the tip of the task's branch is refused, since the close removes the branch. A reopened task
  squashes from the parent of the commit its previous close made, so it no longer folds in the tasks that closed since
  it opened. A worktree task that made no commit closes at the tip of the phase branch. `task-prep` takes the tip of
  the task's worktree branch as its head when there is one, never `HEAD` of the main checkout. `task-open` refuses a
  `blocked` task (only the owner's `triqual tasks start` restarts it), and a coordinator task while an earlier task of
  its phase is not done or dropped.

### Docs

- The skills references follow the phase orchestrator: `claude-code-tools.md`, `codex-tools.md` and
  `diagnosing-methodology`. The stop ordinals in `executing-plans` are fixed. `writing-plans` gains guidance for
  writing tasks that can run in parallel. The implementer prompt no longer mentions
  staging in committed tracking mode, which `executing-plans` refuses.
- The READMEs of methodology, roles, workflow-gate and memory-report are brought in line with the code: the task scripts
  and `triqual cost`, the `doctor` checks and the Codex depth step of `sync`, and the files and variables of parallel
  tasks.

## roles 0.4.1

### Fixed

- `hunter` names the per-task and per-phase candidates files (`task-<N>-candidates-<category>.md`,
  `phase-<N>-candidates-<category>.md`) in place of the retired final-candidates file.

## progress-tracking 0.5.3

### Fixed

- The skill and its store-mode reference now say that a store left by a newer plugin version warns and asks for a plugin
  update, not a restore from a backup.
- Every refusal of `tracking relocate` is listed in full.
- `tasks init` in store mode needs `tracking write plan` first, which creates the ledger; the reference says so.
- The wording of `tasks check` matches what it compares.

## methodology 1.4.0

### Added

- **Parallel tasks.** `executing-plans` gains a Parallel tasks section, and the orchestrator prompt a Parallel Tasks
  section, so independent tasks of one phase are built at the same time. A task is independent when every task it
  depends on is complete and its plan `**Files:**` paths share no path with any earlier task of the phase that is not
  yet closed (running or not yet started), so an earlier overlapping task always starts first and a task that fails the
  check runs sequentially; a later task running while an earlier overlapping one had not started would deadlock against
  the landing order. At most 3 implementers at once, and batched light tasks never run in
  parallel. An earlier task is never blocked by a later one: a task of a batch starts only when every earlier task of the
  phase is closed, so a light task cannot start first and wait to land while the earlier task cannot start. The "Never
  dispatch two implementers in parallel" rule is gone.
- **Where a task runs.** A task uses the main checkout only when every earlier task of the phase is done or dropped;
  every other task is opened with `task-open --worktree`, built in `.claude/worktrees/<plan stem>-t<N>` (branch
  `wt/<plan stem>-t<N>`), and reviewed with `task-prep --head <sha>`. A task with no node `Test:` path never runs in a
  worktree: `task-open --worktree` refuses a missing, non-`.mjs`/`.js`/`.cjs`, glob or out-of-repo `Test:` path.
  The BASE of a worktree task is the last closed commit of the phase branch: when a task built in the main checkout has
  commits no close has squashed yet, the worktree task is based at that task's BASE, not on those unreviewed commits.
- **Landing comes first, in plan order.** `task-close` for a worktree task is called only after every earlier task has
  landed (called early it exits 3 with no `Error:` line: a wait). It folds the task onto the phase tip as one commit,
  runs the plan's `Test:` files with `node --test` (cut off after `TRIQUAL_LANDING_TEST_TIMEOUT_MS`, default 600000
  milliseconds), then moves the task to `done` with the landed sha and removes the worktree.
- **A landing conflict is undone, not patched.** A merge conflict or a failing `Test:` file resets the phase branch to
  the previous tip, writes `BASE: T<N> <previous tip>` and `Task <N>: landing conflict — re-run sequential`, moves the
  task back with `rework`, and the task runs again sequentially in the main checkout; the undone attempt's reviewer
  outputs are never counted.
- **Phase close removes leftover `<plan stem>-t*` worktrees**, each removal logged as `Worktree removed: <path> —
  left behind at the close of P<n>`.
- The ledger vocabulary gains `Landed: T<N> <sha>`, `Tested: T<N> <sha>`, `Prep: T<N> r<R> <landed sha>`, the undo pair
  and the `Worktree removed:` line; a rerun of `task-close` is a resume past `Landed:` and `Tested:` lines and the
  landing's `Prep:` line. Every exit-3 refusal of `task-close` writes an `Error:` line except the earlier-task wait and a refusal from a linked worktree.
  The scripts behind this (`task-open --worktree`, the landing and its undo in `task-close`, and `task-prep` counting
  only the `Prep:` lines after a task's last `BASE:` line) ship in this release.

## methodology 1.3.0

### Changed

- **A per-phase orchestrator runs the task loop.** `executing-plans` now dispatches one `roles:phase-orchestrator` per
  phase ([orchestrator-prompt.md](plugins/methodology/skills/executing-plans/orchestrator-prompt.md)) and the main
  session only decides: it runs `stack.mjs phase`, waits for the orchestrator once, reads its summary (at most 20
  lines: `Phase:`, `Tasks:`, `BLOCKED:`, `Rulings I made:`, `Open minors:`, `Errors and fallbacks:`), writes
  `Orchestrator: P<n> — <summary first line>` to the ledger, and runs the Phase check, the phase review, `done`,
  `submit` and the break as before. It never reads code, diffs or reports; a Phase check failure's reopen and a
  phase-review fix go to an orchestrator or a fixer. There is one set of rules: the orchestrator follows the skill.
- **Stops are decided by the main session.** On any of the seven stops the orchestrator starts nothing new, lets
  running agents finish their current step, writes `Task <N>: awaiting landing` for a finished but unlanded task and
  returns `BLOCKED: <stop> — <details>`. The main session asks, writes `Task <N>: Ruling: …` and the ledger move the
  decision implies (`triqual tasks start T<N> --plan <plan>` for a blocked task), then dispatches a new orchestrator for
  the same phase, which resumes from the ledger. A final message that begins with `BLOCKED` instead of `Phase:` is a
  denial and is relayed verbatim.
- **Announced fallback.** When the orchestrator cannot be dispatched (role missing) or cannot dispatch (`BLOCKED:
  nested dispatch unavailable`), the main session writes `Error: orchestrator P<n> — exit 1 — <first line of the
  error>`, says so, and runs the phase loop itself with the same scripts. A workflow-gate cap denial is neither a stop
  nor a fallback: wait the seconds it names and retry.
- **The wait rule holds at both levels** (bounded stretches, never short polling, reconcile live children; `wait_agent`
  in Codex), and a rate-limited orchestrator returns `BLOCKED: rate limit` after about 6 stretches.
- **Routing of a blocked summary.** A stop (or a script error the steps cannot resolve) goes to the owner; the three
  `BLOCKED:` kinds that are not stops (`nested dispatch unavailable`, `rate limit`, `coordinator task`) go to the
  fallback, the end of the run and the coordinator handoff, with no question and no ruling. A human decision is ledgered
  as `Task <N>: Ruling: <finding> — <decision> — <why> — <what it costs if wrong>`, and a task with a `complete` line is
  not dispatched again unless the resume note reopens it (a Phase check failure's reopen).
- **A rerun of `task-close` after a BLOCKED round trip resumes.** The `Orchestrator:` line, the task's `Task <N>:
  Ruling:`, `awaiting landing` and `minor (deferred)` lines and every line that names no `T<N>` no longer make it a
  reopen; `Prep:`, `BASE:`, `Task <N>: fix round` and the new `Task <N>: reopened — Phase check failed — <command>`
  still do. The main session runs a Phase check failure's reopen and writes that line; the orchestrator runs the fix
  loop. `triqual doctor` says `unset` for an `[agents]` table defined by a dotted or inline key without `max_depth`.
- **Coordinator tasks stay with the main session.** The orchestrator never edits product code (its role disallows
  `Edit` and `NotebookEdit`), so it runs a coordinator task only when the task edits no file; one that does is handed
  over with `BLOCKED: coordinator task T<N> — edits files, run it in the main session`, and the main session runs it
  and dispatches a new orchestrator for the rest of the phase. The `phase-orchestrator` role file now agrees with the
  skill: the Phase check and the phase review stay with the main session. A summary over 20 lines keeps its first
  lines and `+<k> more in the ledger`.
- **A phase submitted before 1.1.0** gets rounds 1 and 2 and the fix rounds of the phase review, without `done`,
  `submit` or the break, and the top phase's Phase check after each fix round.
- The ledger vocabulary gains `Task <N>: awaiting landing` and `Orchestrator: P<n> — <summary first line>`, and Finish
  lists the orchestrators' errors and fallbacks beside "Rulings I made". The role `roles:phase-orchestrator` needs
  roles 0.4.0.
- **`triqual sync` raises Codex `[agents] max_depth` to 2.** An orchestrator at depth 1 spawns its task agents at depth
  2, so `sync --harness codex` sets `[agents] max_depth = 2` when it is unset or a number below 2, and never lowers or
  touches a value of 2 or more. The change is recorded so `--remove-harness codex` can undo it. A value sync cannot
  edit (a dotted or inline key, or one that is not a number) fails the step with a message to set it by hand.
  `triqual doctor` fails on a Codex `max_depth` below 2.
- **`triqual cost` reports orchestrator spend on its own line.** The report has three groups, the main sessions
  (`controller`), the phase orchestrators (`orchestrators`, read from the subagent transcripts' `agentType`) and the
  other subagents. `--json` gains an `orchestrators` object beside `controller` and `subagents`.

## roles 0.4.0

### Added

- **`roles:phase-orchestrator`.** A ninth role agent, Sonnet at medium effort, that runs one phase of a plan by following
  `methodology:executing-plans` for that phase only. It dispatches the other roles, never edits product code, ends on
  any stop with `BLOCKED: <stop> — <details>` and returns a summary of at most 20 lines (phase status, task commits,
  rulings, open minors, errors and fallbacks). It disallows `Edit` and `NotebookEdit` but not `Agent`: it is the only
  role that may dispatch agents, and a test keeps every other role's `Agent` disallowed. It carries the denial rule.
  Codex routing is `gpt-6.1-sol` at medium effort, and the generated Codex agent does not forbid `spawn_agent`. The
  plugin cache is keyed by version, so machines on 0.3.4 do not have the role until they update.

## workflow-gate 0.3.2

### Changed

- `ROLE_MODELS` carries `phase-orchestrator` as Sonnet, so a Workflow `agent()` naming it and an `Agent` start with
  that `subagent_type` count against the Sonnet cap. The caps themselves are unchanged.

## methodology 1.2.0

### Changed

- **The task loop runs on three scripts.** `executing-plans` starts a task with `task-open` (the `start` move, the
  brief, BASE), prepares each review with `task-prep` (the `review` move, `tier-check` and its raise, the hunter pick,
  the review package; `--fix-round` for a fix round) and closes it with `task-close` (squash, `done`, the complete
  line, the `task-review` record, the review progress entry). Each script is idempotent, runs from the main checkout,
  prints `key: value` lines and, on a failure, appends an `Error:` line to the workspace ledger and exits non-zero:
  2 usage, 3 refused precondition, 1 other failure. Nothing fails quietly and no count is guessed.
- **Reviewer footers.** The safety gate, the spec reviewer and the re-reviewer end their final message with a v1
  footer (`<!-- triqual-review v1 -->`, `role:`, `findings:` counts and, for the spec reviewer, one `candidate:` verdict
  per candidate). The dispatcher saves each final message unchanged to `<workspace>/task-<N>-<role>-r<R>.md`, and
  `task-close` builds the `task-review` record from the saved files and the hunters' candidates files: a hunter with
  no usable candidates file is recorded `failed`, and a missing or malformed gate or spec footer is an `Error:` with no
  record.
- **Reopened tasks.** Each close leaves a marker file `task-<N>-closed-<attempt>`. After `triqual tasks reopen`, an
  attempt of 2 or more accepts only gate, spec and hunter outputs saved after the previous marker, so a reopen saves
  fresh gate and spec outputs; a reopen that runs only a re-review cannot be closed until they exist.
- **Ledger vocabulary.** New lines: `BASE: T<N> <sha>`, `Prep: T<N> r<R> <head sha>` and `Error: <step> T<N> — exit
  <code> — <first stderr line>`. Finish lists the ledger's `Error:` and fallback lines under "Errors and fallbacks",
  and the closing progress entry counts them.

## methodology 1.1.0

### Changed

- **A deep review per phase.** After a phase's Phase check and before `stack.mjs done` and `submit`, `executing-plans`
  runs 4 hunters (correctness, security, spec-drift, state) and one Opus `roles:final-adversarial-reviewer` over the
  phase diff, with at most two fix rounds, each a separate `fix(...)` commit with a scoped re-review. A phase review
  that is still blocked after the second round is a seventh stop.
- **Smaller per-task reviews.** A `heavy` task gets 2 hunters, correctness plus security or state, picked from its
  heavy reason line; a `standard` or `light` task gets none. On a `standard` task the safety gate and the spec review
  run in parallel. A heavy task's hunter candidates are verified by `roles:spec-reviewer` in round 2.
- **The final review is a seams review.** For a plan with several phases it is one `roles:final-adversarial-reviewer`
  and no hunters, and looks only at the interfaces one phase exposes and a later one consumes, cross-phase state and
  every open `Ruling:`, deferred-minor and parked line. In a single-phase plan the phase review is the final review and
  no second review runs; its `P1` records stand.
- **A `/clear` break per phase.** Every phase but the last ends with a break, so the next phase starts from a clean
  context.
- **Leaner controller reading.** The controller reads only the plan, the spec's Units and the current slice.
- **`triqual role-eval` takes phase ids.** A `hunters` or `final-escapes` record accepts `P<n>` as its task, beside
  `T<n>` and `final`.

## methodology 1.0.2

### Changed

- **`heavy` is narrow and carries a reason.** `writing-plans` and the `executing-plans` rubric make a task `heavy` only for
  security-relevant code, live state or migrations, a contract other code parses, or `roles:complex-implementer`; a
  change that only spans more than one plugin or only touches a public interface is not heavy by that alone. A `heavy`
  task puts a one-line reason as plain text under `**Tier:**`, and a `roles:complex-implementer` task (a live-state
  migration, or a change across systems that one brief cannot describe) puts its reason under `**Role:**`. The plan
  parser reads only the tier word and the role, so the reason line is not a new field.
- **The plan audit checks tiers both ways.** Besides a task tiered lower than its content justifies, it flags a task
  tiered higher than the rubric justifies and a `heavy` or `roles:complex-implementer` task whose reason line is missing
  or does not match the rubric. The controller writes both tier checks into its dispatch to the auditor; the shared
  audit prompt is unchanged.

## progress-tracking 0.5.2

### Fixed

- **A database written by a newer progress-tracking no longer blocks the Stop hook.** A long session still running the
  hooks of an older plugin version after a release migrated `tracking.db` to a newer schema used to block every turn
  with "schema version N, newer than the M this triqual knows" and advise `triqual tracking restore`, which would have
  discarded the newer entries. The open now fails with its own code, `schema-too-new`; the Stop hook warns once per
  change set and lets the turn end, and the advice is to update the plugin and run `/reload-plugins`. The `pre-commit`
  still refuses, and every other store failure still blocks. Only sessions running 0.5.2 or later benefit: a session on
  an older version keeps blocking until it reloads.

## methodology 1.0.1

### Changed

- **headjack is an instruction, not a hook.** `brainstorming` and `writing-plans` say "when headjack is installed, run
  `triqual suggest`", and `using-methodology` no longer says a suggestions block arrives in the prompt by itself.
  Headjack's prompt-time suggestion hook is off by default on the author's machine after an audit found none of its 18
  suggestions taken, 18% of runs timed out, and hosted prompts leaving the machine.
- The review ledger line for a skipped round reads `Skipped: hunters and safety gate — <cause>` (it said "Haiku gate");
  older ledgers still match its prefix.
- `triqual cost [--since] [--until] [--project] [--json]` sums token usage from the Claude Code transcripts on the
  machine, split between the controller session and its subagents, with an estimated price per model from
  `cli/lib/prices.json`.
- `triqual role-eval record` takes a new `escape` kind: a defect that reached trunk after merge (`post-merge-fix`,
  `red-ci` or `bug-report`), once per plan and ref. `triqual role-eval summary --by-tier` reports them per tier.
  `executing-plans` and `finishing-branch` tell the executor to record one whenever a `fix:` commit or a red trunk CI is
  traced to a merged plan.
- `triqual doctor` and the README name headjack's launcher as `cli/headjack`.

## progress-tracking 0.5.1

### Changed

- Registering a plan prints a warning when more than 80% of at least five tasks are `heavy`. The ledger and the exit
  code do not change. `writing-plans` self-review item 7 asks for the same check.

## workflow-gate 0.3.1

### Changed

- The gate counts `brief-writer`, `safety-reviewer` and `spec-reviewer` against the Sonnet cap (they moved from Haiku
  and Opus). The caps themselves are unchanged.

## roles 0.3.4

### Changed

- `brief-writer`, `safety-reviewer` and `spec-reviewer` run on Sonnet. Hunters stay on Haiku, `complex-implementer` and
  `final-adversarial-reviewer` stay on Opus, `tdd-implementer` and `review-fixer` stay on Sonnet. The plugin cache is
  keyed by version, so machines on 0.3.3 keep the old models until they update. The Codex routing table is separate and
  unchanged.

## roles 0.3.3

### Changed

- Every role agent carries the fence denial rule (a "Denied by Policy" section): a call fence refuses is reported, never
  retried another way. The plugin cache is keyed by version, so machines on 0.3.2 keep the agents without it until they
  update.
- The `tdd-implementer` description changed.

## methodology 1.0.0

methodology is now triqual's own orchestrator. It started as a fork of superpowers, and it no longer follows it.

### Changed

- **One orchestrator.** `executing-plans` dispatches a role agent for every plan task and runs only `coordinator`
  tasks itself. Plans run only through subagents; a harness that cannot dispatch a named agent stops and asks.
- **Tiered review.** Each task has a tier, `heavy`, `standard` or `light`, declared by `writing-plans` and raised,
  never lowered, by `tier-check` from the task's real diff. The tier sets the review: four hunters, two hunters or the
  safety gate alone, then the spec reviewer. The safety gate runs at every tier.
- **TDD on every task** that changes behavior, in any tier. A task that changes none records its verification
  command's real output.
- **Stacked branches by default**, one branch and one draft PR per plan phase and one commit per task. A worktree only
  when the human asks. `stack.mjs` gains `push`, which pushes a submitted phase and refreshes its PR body without
  marking it ready. The scripts (`stack.mjs`, `task-brief`, `tier-check`, `sdd-workspace`, `review-package`) now live
  under `skills/executing-plans/scripts/`.
- **Batched light dispatch.** Consecutive light tasks of one phase resume the same implementer, one task at a time.
- **Fence cooperation.** When fence is installed the orchestrator detects it once, leaves skill installs to the
  human and treats a denial as a stop to report, never a call to retry another way.
- **Skills rewritten** in triqual's own words: `using-methodology`, `brainstorming`, `writing-plans` (a tier and a
  role for every task, a plan audit that checks them), `test-driven-development`, `systematic-debugging`,
  `verification-before-completion`, `finishing-branch` and `diagnosing-methodology`.
- **`reviewing-code`** is new: it takes the review of a commit range or a pull request outside a plan and the handling
  of review feedback.
- **`triqual suggest`** runs `headjack suggest`. It used to route to a plugin that does not exist and exit 3.
- **`triqual role-eval`** records `task-review` and `final-escapes` besides `hunters`, and `summary --by-tier` reports
  per review tier. Records hold counts only.
- **Tests** check what the skills must keep (frontmatter, references that resolve, the pinned safety lines) instead of
  pinning their sentences.

### Removed

- Six skills. `subagent-driven-development` became `executing-plans`, and the old inline `executing-plans` went with
  it. `requesting-code-review` and `receiving-code-review` were merged into `reviewing-code`. `using-git-worktrees` is
  a section of `executing-plans`, `dispatching-parallel-agents` is covered by the global rules, and `writing-skills`
  moved to Headjack, together with skill finding (`headjack:writing-skills`, `headjack:skill-finder`).
- The fork machinery: `FORK.md`, `upstream.json`, `triqual upstream-diff`, the fork tests and the footer at the end of
  every skill. Until `triqual sync` runs, an old `~/.local/bin` shim still lists `upstream-diff` and reports it as
  missing.
- Inline plan execution.

### Upgrading

- A plan with no tiers keeps working: a missing tier reads as `standard`, and a resumed execution gets its tiers by
  rubric at setup, raising only.
- `triqual doctor` warns on a Codex skill link that points at a removed skill; `triqual sync --harness codex` replaces
  it.
- To roll back, roll back methodology only. Do not downgrade progress-tracking below 0.5.0 once its store has migrated:
  an older version refuses the newer store.
- After updating the plugins, run one writing `triqual` command (for example `triqual tracking status set --section …`
  or any `tasks` move) before any read-only view. A read-only open refuses a version 1 store until a write migrates it.

### Credit

triqual's methodology began as a fork of [superpowers](https://github.com/obra/superpowers) by Jesse Vincent (MIT).
Thanks to Jesse for the foundation. `LICENSE-superpowers` and `NOTICE` stay in the plugin.

## progress-tracking 0.5.0

### Changed

- **Tiers in the ledger.** A task keeps its declared tier (the plan's `**Tier:**` line) and an effective tier.
  `triqual tasks retier T<N> <tier> --reason "<text>"` raises the effective tier, does nothing for the same tier and
  exits 2 for a lower one. `status --json` adds a `tiers` map, `next --json` prints `{id, title, role, tier,
  effectiveTier}` or `null`, `export --json` carries both tiers, and `tasks line` and the status view show the
  effective tier.
- **Registration is all or none.** A new plan that declares `**Tier:**` on any task must declare it on every task, and
  `coordinator` must be `light` and `roles:complex-implementer` `heavy`. A plan with no tier registers as before, and
  reading a plan never fails on a missing tier.
- **One plan reader** (`lib/plan.mjs`), shared in a byte-identical copy by the orchestrator's scripts. A task ends at the
  next heading of level 1 to 3 outside a fence, so a field under `## After Merge` no longer attaches to the last task.
  There is no `tasks parse` subcommand.
- **Store schema V2** adds the two tier columns by an appended migration. An older version refuses the migrated store.
- `triqual tasks done T<N> --commit <sha> --repo <path>` records a commit of another repository.

## workflow-gate 0.3.0

### Added

- **A burst cap on the `Agent` tool.** A second `PreToolUse` hook, on `Agent` and `Task`, denies a start when the session
  already started that many agents of the same model in the last 120 seconds. The caps are the Workflow ones (Fable 3,
  Opus 8, Sonnet 12, with the same `WORKFLOW_MAX_*` overrides). Haiku is never denied, starts whose model cannot be
  resolved are counted apart, in their own bucket, capped at the Opus cap, and an explicit `model` wins over the role's. `WORKFLOW_GATE_AGENT_WINDOW_S`
  sets the window. The state is a file per session id under `$XDG_STATE_HOME/triqual/workflow-gate/`, and the hook
  allows whenever its state is unusable.

## memory-report 0.5.0

### Added

- **A "Review tiers" section** in the weekly report, after Chroma health, from `triqual role-eval summary --by-tier`.
  It is left out when the week has no reviewed task or the command fails.
