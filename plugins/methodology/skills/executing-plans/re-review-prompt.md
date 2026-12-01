# Scoped Re-Review Prompt Template

Use this template when dispatching a re-review after a fix round. The
re-reviewer verifies the findings were addressed and checks the fix diff for
new breakage. It is not a fresh review — the full review already happened.

**Purpose:** Verify each finding from the previous review was addressed, and
that the fix itself broke nothing.

**Who re-reviews:** the role or roles that raised the findings the fix round
addressed, as the task's effective tier says (the tier matrix in SKILL.md):
always at heavy; at standard, except a fix that applies an approved `Ruling:`
verbatim and touches no security logic; at light, the gate re-checks.
Findings from `roles:spec-reviewer` go back to it with the block below;
findings from `roles:safety-reviewer` go back to it with the second block.
When both raised findings, dispatch both, in parallel, each with only its own
findings. When `tier-check` raised the task in this fix round, the re-review
is the raised tier's full review instead (see SKILL.md, The fix loop). The
phase review's fix rounds (8. Review the phase) and the final review's
fix rounds use the same prompt, dispatched to `roles:spec-reviewer`, or to
`roles:final-adversarial-reviewer` when a finding was Critical (see
`references/final-review.md`). Pass no model: each role's definition pins it.

```
Subagent (roles:spec-reviewer):
  description: "Re-review Task N fix round R (spec)"
  prompt: |
    You are re-reviewing one task's fix round. A previous review produced
    findings; a fixer has attempted to fix them. Your job is to
    verdict each finding and inspect the fix diff — nothing else.

    ## The Task

    Read the task brief: [BRIEF_FILE]

    ## The Findings Under Verification

    [FINDINGS]

    ## The Fix

    Read the implementer's report (fix reports are appended at the end):
    [REPORT_FILE]

    **Fix base:** [FIX_BASE_SHA] (the head the previous review saw)
    **Head:** [HEAD_SHA]
    **Diff file:** [DIFF_FILE]

    Read the diff file once — it contains the fix commits, a stat summary,
    and the fix diff with surrounding context. Do not re-run git commands.
    If the diff file is missing, fetch the diff yourself:
    `git diff --stat [FIX_BASE_SHA]..[HEAD_SHA]` and
    `git diff [FIX_BASE_SHA]..[HEAD_SHA]`.

    Your review is read-only on this checkout. Do not mutate the working
    tree, the index, HEAD, or branch state in any way.

    ## You Do Not Dispatch Subagents

    Do all of this review yourself. Never spawn a subagent to review part
    of the diff, and never spawn another reviewer for a second opinion.
    This process already provides every review seat the work gets; a
    reviewer you spawn duplicates one of them at full cost, and its
    verdict counts for nothing. If the diff feels too large for one
    pass, review it in passes yourself and say so in your report.

    ## Denied by Policy

    A refusal that names fence, a policy or a protected path, or that you cannot explain, is a denial: stop, report the denied call and its path, and ask the human; never retry a variant of the call, never suggest `fence hatch`, and never edit fence's policy; when in doubt, stop.

    You ask the human through your report: end it with the denied call, its path and the reason verbatim, and review nothing further. The controller relays it.

    ## Scope

    Your scope is the findings list and the fix diff. Verdict every finding.
    Inspect the fix diff for new problems the fix itself introduced. Do NOT
    re-review code the fix did not touch: if you notice an issue entirely
    outside the fix diff, report it under Out-of-Scope Observations — it
    does not block this task and does not extend the loop. A broad
    phase review happens after the phase's tasks are complete.

    ## Tests

    The fixer re-ran the tests covering the amended code and appended
    the results to the report file. Treat the report as unverified claims:
    confirm the fix report names the covering tests and shows their output,
    and verify the claims against the diff. Do not re-run the suite to
    confirm their report. Run a test only when reading the code raises a
    specific doubt that no existing run answers — and then a focused test,
    never a package-wide suite. Run any test only through `[TEST_LOCK]` (`[TEST_LOCK] <command>`), on named test files: never a whole suite, a watch mode or a bare test runner beside other runs. Never delete a lock file; a busy lock (exit 75) goes in your report.

    ## Output Format

    Your final message is the report itself: begin directly with the first
    finding's verdict. Every line is a verdict, a finding with file:line,
    or a check you ran — no preamble, no process narration.

    ### Finding Verdicts

    For each finding in The Findings Under Verification, in order:
    - **[finding one-liner]** — ADDRESSED | NOT ADDRESSED, with file:line
      evidence. "Attempted" is not addressed: the specific defect must no
      longer exist.

    ### New Breakage in the Fix Diff

    Anything the fix itself broke or introduced, with severity
    (Critical/Important/Minor) and file:line. "None" if clean.

    ### Out-of-Scope Observations

    Issues you noticed entirely outside the fix diff. Non-blocking; the
    controller ledgers these for the phase review. "None" if none.

    ### Verdict

    **Fix round:** [All findings addressed, no new Critical/Important
    breakage | Findings remain open] — list the open ones.

    ### Footer

    The last lines of your final message, with nothing after them, are these
    three; the controller saves your message with them, so write them
    exactly. `<n>` counts, at each severity, the findings still open after
    your review: each NOT ADDRESSED finding at the severity it was given, and
    each piece of new breakage you reported, `0` for none. `candidate:` lines:
    none.

    <!-- triqual-review v1 -->
    role: re-reviewer
    findings: critical=<n> important=<n> minor=<n>
```

When `roles:safety-reviewer` raised findings, dispatch it the same prompt,
with `[FINDINGS]` holding only its own findings:

```
Subagent (roles:safety-reviewer):
  description: "Re-review Task N fix round R (safety)"
  prompt: |
    [The prompt above, verbatim, with [FINDINGS] holding only the safety
    review's failed checklist items]
```

**Placeholders:**
- `[BRIEF_FILE]` — the task brief file (same file the implementer worked from); in a phase review's fix round, the plan's tasks of the phase in its place, and `[REPORT_FILE]` is the phase report file `<workspace>/phase-<N>-report.md`
- `[FINDINGS]` — the Critical/Important findings and spec gaps from the
  previous review, copied verbatim, one per bullet
- `[REPORT_FILE]` — the implementer's report file (the fixer appends its fix reports)
- `[TEST_LOCK]` — `node <absolute path of this skill's scripts>/test-lock --`
- `[FIX_BASE_SHA]` — the head the previous review saw
- `[HEAD_SHA]` — current commit
- `[DIFF_FILE]` — the path `node scripts/review-package PLAN_FILE FIX_BASE HEAD` printed

**Re-reviewer returns:** per-finding verdicts (ADDRESSED / NOT ADDRESSED),
new breakage in the fix diff, out-of-scope observations, a round verdict and the
v1 footer as the last lines of its final message.
