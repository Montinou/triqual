# Triqual role evaluations

[Exercise inventory and difficulty](INVENTORY.md) · [Results by model and exercise](MODELS.md) · [Anonymized attempts](measurements.csv) · [Earlier calibration](../role-effort/README.md) · [Test strength](mutation-checks.csv)

The 12–13 December 2026 studies cover **77 measured exercises and 507 attempts**. Two more native safety cases await measurement. The inventory counts the underlying problem once even when it appears in several experiments. The reports read 407 anonymized rows here and reuse the [100 published effort rows](../role-effort/trials.csv). The exercises include synthetic repositories, coding tasks, review evidence and scheduling simulations. The command below works offline without a model account.

```sh
npm run eval:roles -- list
npm run eval:roles -- results
npm run eval:roles -- check
npm run --silent eval:roles -- input fresh-convoy
npm run --silent eval:roles -- input hold-backlog --variant clear
node --test test/role-evals.test.mjs test/role-effort.test.mjs
```

## What the role comparisons established

Sol 6.1 used high for the first three roles and medium for the orchestrator. Each cell gives complete attempts and median seconds. Six distinct inputs per block and one turn per configuration keep estimates sensitive to single examples.

| Role | Sol 6.1 | Sol 6.2 medium | Sol 6.2 high |
| --- | ---: | ---: | ---: |
| Test-first implementation | 5/6 · 83.9 | 6/6 · 63.7 | 6/6 · 95.4 |
| Review fixes | 6/6 · 68.5 | 6/6 · 31.8 | 6/6 · 45.2 |
| Spec review | 6/6 · 15.3 | 5/6 · 9.7 | 5/6 · 10.8 |
| Phase policy | 5/6 · 8.5 | 6/6 · 6.7 | 5/6 · 8.0 |
| Original scheduling follow-up | 2/6 · 18.0 | 2/6 · 12.4 | 2/6 · 14.5 |

- **Implementation.** All configurations passed the 113 original tests and 12 extra checks. Sol 6.1 could not write a report on the tree exercise. A separate post-hoc test-strength check found 17/18, 15/18 and 16/18 detected faults, respectively. Each task has three seeded faults. All missed the filename substring bug. Both Sol 6.2 settings missed the lost tree sibling. Medium also missed a read counter that forgot prior reads. The [diagnostic CSV](mutation-checks.csv) retains the first reference and the recheck after correcting CRLF handling and partial writes in the independent reference. Submitted code and primary scores stayed fixed.
- **Fixes.** Sol 6.2 medium cut median time by 53.6% and estimated cost by 31.2%. Each setting also passed the 216 extra inputs in [unseen.py](unseen.py). The savings survived removing each individual problem. This is the clearest candidate for a routing change.
- **Spec review.** All settings produced the right verdicts and failed probe lists. In a nested interval trace both 6.2 settings predicted 12. The code returned 15 while the requirement was 9.
- **Orchestration.** The policy difference concerns which reviewers return after a finding clears. All three settings stopped at the correct round. On four follow-up schedules every original Sol run missed the reviewer counts. Replacing “the gate” with “the safety-reviewer gate” and preserving the other rules yielded 1/4, 3/4 and 4/4. Keep this post-hoc diagnostic separate.

### Sol and Astra on the same decisions

The four-way comparison rotated each setting through all four positions four times. All scored 6/6 on policy and 2/6 on the original schedules. The twelve-problem view below includes the six policies, two unaffected schedules and four clarified schedules. The right columns use five new schedules with explicit launch counts. Two independent schedulers agreed on every answer vector before running these five. Each configuration occupied each position once. Prices sum the corresponding block.

| Configuration | Twelve problems | Median s | USD | Five new | Median s | USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sol 6.1 medium | — | — | — | 5/5 | 18.78 | 0.1028 |
| Sol 6.2 medium | 12/12 | 11.06 | 0.4606 | 5/5 | 12.96 | 0.1984 |
| Sol 6.2 high | 12/12 | 12.42 | 0.4663 | 5/5 | 14.99 | 0.1918 |
| Astra 6.3 medium | 12/12 | 7.91 | 2.3026 | 5/5 | 9.97 | 0.9837 |
| Astra 6.3 high | 11/12 | 8.77 | 2.2902 | 5/5 | 11.92 | 0.8654 |

Astra high missed one closure tick in the clarified reservation case. Astra medium was quickest. Sol 6.2 medium matched its completion count for about one fifth the estimated cost. Sol 6.1 medium had the most cache hits on the five fresh problems. Its lower estimated cost there depends on that cache pattern. These are simulated decisions on fixed inputs. No live dispatch, worker quality or recovery time was measured. Profiles remain unchanged.

## Difficulty

Rank by observed failure fraction across available model and effort pairs. Within each exercise, first average the primary trials of the same model and effort. Then give each pair equal weight. Ties share a rank. First attempts at Forth and tree building failed on all three configurations. A correction solved Forth for Sol 6.1 and tree building for Sol 6.2. A zero failure fraction can indicate a ceiling. A model tested on fewer or easier exercises cannot be compared by pooling unrelated rows.

The ranking was designed after collection. It excludes timeout outcomes, rebalanced trials, retries, feedback, alternate wordings, native validator repeats and summary-only probes. The inventory lists all of them. Eleven exercises have no rank. Four schedules have ambiguous retries, the breaker has an ambiguous reviewer rule, two public problems lack interface conventions, one report write was blocked, two historical phase probes test only a summary and the “clean” currency fixture has a [real precision defect](../role-effort.test.mjs). The original scores are preserved. Difficulty describes the measured workload and depends on the tested configurations.

## Study key

| Study | Use and scoring |
| --- | --- |
| explorer, explorer62, generic | Twelve synthetic exhibits. A pass needs all five yes, no or unknown decisions correct. Generic omits the Explorer instructions. The later 6.2 run includes one timeout. |
| balance, retry | Two reversed-order trials and one retry after the timeout. The timeout stays on its original row. |
| coding, repair | Twelve Python exercises with 261 upstream tests. Exactly 15 failed first submissions received one more turn with their own code and a bounded failure trace. |
| probe, senior, lanes, summary | Twelve Triqual role probes, six senior exercises with three repetitions, two planning specs with the real validator and two written phase probes. The two final review cases overlap between probe and senior. |
| effort, effort-native | Six senior exercises across efforts and clients. The [published methods](../role-effort/README.md) cover the audited scores and ten native planner attempts. |
| sol-tdd, sol-fix, sol-spec, sol-phase | Six cases per role with all six configuration orders. Complete delivery, functional code, test evidence, review accuracy and replayed decisions have distinct checks. |
| sol-hold, clarification | Six harder schedules, then four revised prompts using the same underlying schedules. |
| pair-phase, pair-hold, pair-clear | Fresh four-way comparison on the same six policies, six schedules and four wording revisions. |
| fresh | Five previously unused eight-task schedules with explicit counts, lock waits, interruptions, shared files, pending dependencies and empty commits. |

The December 13 collection used Codex CLI 0.177.3 with local ChatGPT authentication. Each trial had its own disposable workspace. At most three cases ran together. Hooks, memory, web search, nested agents and project instructions were disabled. One environment probe stopped on a temporary here-document in a read-only workspace. It is excluded from scored rows. All measured spec trials received the inline files. Earlier integration and authentication probes are excluded as described in the earlier study. One call here means one CLI attempt, which may include several backend requests. [Inspect AI](https://inspect.aisi.org.uk/scorers.html) replayed all 191 December 13 observations with the saved deterministic scorers. The replay checks score reproducibility. Independent semantic judgment and repeated real projects remain outside this dataset.

## Reuse

Run from the repository root using Python 3.11+ and Node 22.13+. Use Python 3.14+ for the code exercises. The inventory and control tests make no model calls. The **input** command emits the role, instructions, prompt, starting files and optional response schema. Only give the participant this packet in a fresh directory. Keep this source tree, references and previous responses outside the workspace. Instructions are generated from the current Triqual roles. The December 13 snapshots matched revision `fce5261`. The optional variants are `generic` for reading, `native` for planning with the writing guide and validator, and `clear` for the four retry schedules.

The 18 external exercises use the [Aider Polyglot Python subset](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice) from Exercism. It stays under the upstream licenses. Supply a local clone containing the exact Git object. The reader uses Git at the pinned revision and never downloads content.

```sh
export POLYGLOT="$(mktemp -d)/polyglot"
git clone --no-checkout https://github.com/Aider-AI/polyglot-benchmark.git "$POLYGLOT"
npm run --silent eval:roles -- input code-forth
npm run --silent eval:roles -- input tdd-paasio
python3 -B -m unittest discover -s test/role-evals
```

For a fresh reading, review or orchestration attempt, capture the response as a JSON record with `message` (string), `changes` (changed relative filenames) and `commands` (observed commands). Run `npm run --silent eval:roles -- grade fresh-convoy record.json`. Reading and coding expect a JSON string in `message`. For the implementation and fix roles also capture `files` (final text by filename) and command fields `command`, `exit_code` and `aggregated_output`. Only grade trusted records. Code replay requires an explicit `--execute-code`, macOS sandbox-exec and Homebrew Python. Use a disposable isolated machine for untrusted code. The complete Python controls above share these prerequisites. Review original native role fixtures with their [existing graders](../../plugins/roles/evals/cases/). The historical summaries, native planner checks and audited role decisions are separate from the deterministic Python scores.

To add a case, give it a stable ID in its fixture module and keep revised wordings on that ID. Add a positive and a negative control. Append one reviewed row per actual trial to `measurements.csv`, update the expected suite design in `catalog.py` and adjust the count assertions. Run `npm run eval:roles -- write` followed by `npm run eval:roles -- check` and the focused tests. Keep raw answers, participant workspaces, private paths, credentials and trace logs out of the repository.

## Usage and pricing

The model and effort columns identify the requested configuration. The tool does not attest to a signed backend model ID. Durations are wall-clock milliseconds. New input, cache reads and cache writes are disjoint. Reasoning is included in output. The earlier Opus rows use one-hour writes. Codex reported zero writes. Standard short-context API estimates use [Sol 6.1](https://developers.openai.com/api/docs/models/gpt-6.1-sol), [Sol 6.2](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [Astra 6.3](https://developers.openai.com/api/docs/models/gpt-6.3-astra) and the [Opus 5.5 study rates](../role-effort/README.md#pricing-assumptions). Older configurations without verified rates and incomplete counters have no dollar estimate. Cache state, traffic and client version can change time and estimated cost. These figures do not measure subscription charges.
