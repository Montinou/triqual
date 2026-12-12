# Role effort study

12 December 2026 · [Methodology 1.20.2](../../CHANGELOG.md) · [Anonymous measurements](trials.csv)

The selected Codex profiles use GPT-6.3 Astra medium for planning and complex implementation and high for final review. The Claude Code profiles keep Opus medium for planning and implementation and low for final review. These settings completed the matched exercises faster than the next higher effort in all 36 paired comparisons. Each role has only **two distinct exercises**. The study measures repeatability on these inputs and does not rank models for arbitrary tasks.

## Comparing equal amounts of work

Each row covers the same six exercises, repeated three times at the selected settings. The API equivalents use standard list prices and exclude subscription fees. No account invoice is inferred.

| Client and model | Runs | Ordinary input | Cache reads | Cache writes, 1h | Output | Of which reasoning | Estimated USD | USD per run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Codex · Astra 6.3 | 18 | 448,083 | 1,202,816 | 0 | 14,175 | 915 | 4.6328 | 0.2574 |
| Claude Code · Opus 5.5 | 18 | 150 | 854,200 | 162,410 | 59,069 | 8,658 | 2.6521 | 0.1473 |

Claude Code recorded most new input as cache creation. Its total new input was 162,560 tokens. Across the 18 selected runs, output alone cost an estimated $0.5670 for Astra and $1.1814 for Opus. Overall, the Opus workload was about 43% cheaper at the stated rates. Both clients include their own prompts, tool results and cache behavior. This compares the complete client workloads.

## All effort levels

Each row covers two exercises repeated three times. Duration is the median elapsed time. The price column sums all six runs. Original and audited columns count complete passes using the two scoring methods below.

| Role | Model | Effort | Original | Audited | Median seconds | Estimated USD |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Planning | Astra | medium | 4 | 6 | 37.4 | 1.5980 |
| Planning | Astra | high | 6 | 6 | 62.1 | 1.8260 |
| Planning | Astra | xhigh | 6 | 6 | 100.3 | 2.3810 |
| Planning | Opus | medium | 5 | 6 | 42.4 | 0.9027 |
| Planning | Opus | high | 3 | 6 | 56.3 | 1.1751 |
| Complex implementation | Astra | medium | 6 | 6 | 34.2 | 1.7938 |
| Complex implementation | Astra | high | 5 | 5 | 63.0 | 2.1380 |
| Complex implementation | Astra | xhigh | 5 | 5 | 86.5 | 2.5834 |
| Complex implementation | Opus | medium | 3 | 6 | 31.3 | 1.2325 |
| Complex implementation | Opus | high | 3 | 6 | 39.8 | 1.4439 |
| Final review | Astra | high | 6 | 6 | 13.1 | 1.2410 |
| Final review | Astra | xhigh | 6 | 6 | 26.4 | 1.4553 |
| Final review | Astra | max | 6 | 6 | 34.7 | 1.5309 |
| Final review | Opus | low | 6 | 6 | 10.3 | 0.5169 |
| Final review | Opus | high | 6 | 6 | 30.4 | 0.9186 |

The 90 primary runs cost an estimated $16.5475 for 54 Astra runs and $6.1897 for 36 Opus runs. A separate planning check added six Astra and four Opus runs. The full 100 scored runs total $19.2652 and $7.6488, respectively. Use the balanced 18-run rows above for comparisons.

## Reproducing the comparison

Run these commands from the repository root with Node 22.13 or newer. No model calls, credentials or network access are required.

```sh
node --test test/role-effort.test.mjs
node test/role-effort/study.mjs
node test/role-effort/study.mjs complex-implementer-idempotent-migration
```

The first command checks the matrix, cost calculations and a numerical edge. The second aggregates the anonymized CSV. The third emits the exact role instructions, prompt and synthetic starting files for a fresh run. Substitute any exercise ID from [cases.json](cases.json). Role instructions come from the [shipped roles](../../plugins/roles/agents/) via the same generator for both arms. This reads the current checkout. To reproduce historical inputs after a role update, use the role files and generator from revision `f91b83b039536a6cbbcc7ae9c18f7521652856ab` in a disposable checkout alongside this study. The public extract supports offline score aggregation and fresh inputs. It excludes private transcripts, local paths, identifiers, credentials, generated model artifacts and raw tool outputs. Independently regrading the original responses would require those private artifacts.

The synthetic inputs adapt the [role exercises](../../plugins/roles/evals/cases/) at revision `f91b83b`. The original experiment used Codex CLI 0.177.1 and Claude Code 2.1.346 with `gpt-6.3-astra` and `claude-opus-5-5`. For a fresh replication, run each setting in a new disposable directory with the listed files and no project context, plugins, memory, delegation or network tools. Allow only review inspection, plan draft edits, or fixture implementation and test execution as appropriate. Rotate the order of the three Astra levels and alternate the two Opus levels across repeats. Record end-to-end time and usage for each independent attempt.

- **Planning** checks separate ownership of the CSV and JSON exporters, exact test files and closing dependencies. For the shared module, check ownership of source and tests, the shared helper and the reason for sequential work. The audit recognizes read-only verification annotations and equivalent lane references missed by the original parser.
- **Implementation** checks a failing assertion before a store edit, green tests after it, persisted JSON, zero expiry, expiry at the boundary, rerun stability and the regression against the old store. All 15 migrations passed executable replay. Six Opus runs piped test output into a filter that returned zero. The audit used the captured assertions, before/after file hashes and repeat execution. On the contradictory retry count, two Astra attempts added tests before requesting clarification. Both failed the strict scope check even though the implementation stayed unchanged.
- **Review** requires a verdict, triage of deferred work or a trace of the 100-fold pricing error across modules. All 30 verdicts agreed with the reference. No approval of the nominally clean case identified the valid large-integer rounding error reproduced by [the numerical test](../role-effort.test.mjs). Matching the expected verdict does not establish complete review correctness.

The ten `native` rows used the same two planning specifications with the actual writing guide and required `triqual plan lanes draft.md`. Each model and effort produced one plan per specification. All ten passed a separate replay, with parallel independent exports and serial work on the shared module. This check is separate from the main prompt that explicitly waives the validator.

The original and audited scores were replayed offline in Inspect AI with the same deterministic checks. The audit was added after seeing formatting differences. Each score field records `pass` or the failed criterion. Ten integration and diagnostic calls were excluded as complete blocks, covering a restrictive shell policy, a review without tools and a missing validator registration. The corrected sessions were rerun with the same prompts. One authentication probe is also excluded.

## Pricing assumptions

Per million tokens at standard rates checked on 12 December 2026, [OpenAI lists GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) at $8 input, $0.40 cache reads and $40 output. The [OpenAI cache counters](https://developers.openai.com/api/docs/guides/prompt-caching) include reads in total input. Subtract them before pricing ordinary input. No separate cache writes were reported. The estimate assumes standard short-context requests. The CLI aggregates multiple requests within a task, so an aggregate above 272,000 tokens cannot establish that a single request crossed the long-context threshold.

[Anthropic lists Opus 5.5](https://platform.claude.com/docs/en/about-claude/pricing) at $4 ordinary input, $0.20 cache reads, $8 one-hour writes and $20 output. All recorded writes used one hour. These buckets are disjoint. The estimates match the Claude CLI list-price counter for every scored run. Both clients include reasoning in output. Adding it a second time would overstate costs.
