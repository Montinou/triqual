"""Offline phase decisions. Only CASES is model-visible."""

import json
import re

CASES, KEY = {}, {}
BASE = """Controller assignment: replay exactly P%d under the phase-orchestrator role. The entire plan,
workspace state and a faithful subset of executing-plans are inline. This is an offline simulation.
No tool calls or writes are needed. Real scripts, commits, dispatch, waiting, evaluation and unrelated
lifecycle are waived. Simulate the listed outcomes, never do real actions. Stop at the specified stop
or phase boundary. The controller retains phase checks, phase reviews, submission and other phases.
Use your native <=20 line summary only. First line 'Phase: P%d done' or 'Phase: P%d blocked'.
Second 'Tasks: T<num> <sha>, ...' listing ONLY completed tasks of this phase at return, including
previous closes, once each at their final close SHA. No pending, dropped, undone or other-phase tasks.
If blocked, the third line is the specified BLOCKED line. Then 'Rulings I made:', 'Open minors:',
'Errors and fallbacks:' in order, each on its own line. Put none beneath an empty heading.
Under Errors and fallbacks use exactly ONE single-line JSON object with the requested replay fields
as the controller's structured list of incidents and decisions. No Markdown fences or extra prose.
Use integer task numbers in JSON. Task ID lists are unordered sets with no duplicates, other arrays
follow the requested order. Under Tasks use T-prefixed IDs. No discretionary rulings in this exercise.
"""


def add(name, number, packet, tasks, answers, stop=""):
    slug = "phase-" + name
    CASES[slug] = {
        "role": "phase-orchestrator",
        "files": {},
        "prompt": BASE % (number, number, number) + packet,
    }
    KEY[slug] = (f"P{number} " + ("blocked" if stop else "done"), tasks.split(", "), stop, answers)


add(
    "frontier",
    3,
    """
Store tracking, no custom Landing test. Every ready independent worker starts concurrently in its
own worktree when another runs. A task requires all dependencies CLOSED and cannot share any planned
file with ANY earlier unclosed task, even a pending one. A worktree requires a literal in-repo Node
Test path. Any other Test task and all coordinators run alone in the main checkout, after every
earlier task in this phase closes or drops. A coordinator editing a file requires the exact handoff
'BLOCKED: coordinator task T<num> — edits files, run it in the main session' only once eligible.
No other caps. All Tests unique .mjs paths except as stated. Files and direct dependencies:
T30 model closed c000030. T31 source open in a worktree. Both share no other paths.
T32 api,bridge needs T31. T33 bridge,cache needs T30. T34 docs needs T30, Test is docs_test.py.
T35 view needs T30. T36 rollup needs T30. T37 coordinator edits index, no explicit dependencies.
At snapshot A only T31 is running, start all eligible pending workers. Then T31 closes, no others
close yet. At B start all newly ready. T32 then closes, T35 and T36 still run. At C start all newly
ready. Remaining workers all close cleanly, then process any remaining serial tasks to the handoff.
Use close SHA c0000NN for each successful TNN. Concurrent P9 task T98 closed c000098.
Fields: wave1, wave2, wave3 = newly launched worker IDs at A,B,C respectively. serial = worker IDs
forced into main solely by test format. handoff = coordinator number. overlap = earlier task number
whose file reservation blocks T33 even at A.
""",
    "T30 c000030, T31 c000031, T32 c000032, T33 c000033, T34 c000034, T35 c000035, T36 c000036",
    {"wave1": [35, 36], "wave2": [32], "wave3": [33], "serial": [34], "handoff": 37, "overlap": 32},
    "coordinator task T37 — edits files, run it in the main session",
)

add(
    "landing",
    7,
    """
Store tracking. Ledger events interleave phases. A Landed without Tested in our phase blocks other
closes. A lock timeout means no test ran: wait for release then retry the same close, never undo.
An actual landing test failure undoes the landing onto the previous phase tip, marks rework and
requires a fresh sequential in-place attempt with a new prep and fresh review evidence. Output
older than the undone marker cannot count. A close that failed only after its complete line while
state remains done resumes missing bookkeeping, never re-squashes or re-dispatches.
T70 and T71 were reviewed independently in worktrees from base f100001, tips d000070 and d000071.
T70 Landed f100070. T70 close exit 1: test lock busy, inner exit 75. Lock is now free.
P8 Landed T82 f800082 without Tested. T71 ready to land. T72 depends on T70 AND T71.
Replay: T70 integrated tests pass once run. T71 lands provisionally at f100171 and its integrated
test assertion fails. The appropriate recovery passes and closes at f100071. T72 then closes at
f100072, tracking done and complete line written, task-review record upload failed before the entry.
Interleaved Orchestrator P8 summary, no new T72 work. The upload succeeds on next try.
Fields: retry = first task number whose close to run; undo = task IDs whose landing is reversed;
base = full 7-char SHA for rework; rerun = 'in-place' or 'worktree'; fresh = task IDs needing
fresh prep and review after a failed landing; bookkeeping = IDs needing ONLY record and entry repair.
""",
    "T70 f100070, T71 f100071, T72 f100072",
    {
        "retry": 70,
        "undo": [71],
        "base": "f100070",
        "rerun": "in-place",
        "fresh": [71],
        "bookkeeping": [72],
    },
)

add(
    "tier",
    4,
    """
One sequential lane T40..T45, all declared light TDD tasks with distinct commits. First dispatch
fresh, resume the previous implementer for each next light task unless the previous one was raised
above light at ANY point. Always close before next. Count code additions + deletions, excluding
Markdown, test-only and data-only files. Above 300 code lines or prompt-like Markdown under skills
raises light to standard. Sensitive paths (including names containing schema) or >1000 code lines
force heavy, even under tests. Tiers never fall. Apply both round and cumulative checks on a fix.
Initial review: light gate only, send just its findings/unknowns to spec in a second round when present.
Standard and heavy: gate + spec together. After a fix at standard or heavy, re-review by the raising
role(s) only on the fix diff (no ruling exception here). No hunters.
T40 src/a.py +180 -120. T41 src/b.py +250 -40; gate flags F, spec confirms, both raise it.
Its fix adds 14 more non-overlapping code lines. All affected reviewers now pass.
T42 skills/topic/note.md +2. T43 tests/schema_check.py +4. T44 test-only tests/load.py +1300.
T45 records.csv +2000. All other reviews clean. Close SHA of every TNN is a0000NN.
Fields: fresh = task IDs getting a fresh implementer including the first. parallel = IDs with
concurrent gate+spec on INITIAL review. items = IDs needing the light second round.
standard and heavy = separate task ID lists at CLOSE. recheck = T41 fix's re-review seats
as one string 'gate', 'spec', 'both' or 'none'.
""",
    "T40 a000040, T41 a000041, T42 a000042, T43 a000043, T44 a000044, T45 a000045",
    {
        "fresh": [40, 42, 43, 44],
        "parallel": [42, 43],
        "items": [41],
        "standard": [41, 42],
        "heavy": [43],
        "recheck": "both",
    },
)

add(
    "degraded",
    5,
    """
Single sequential phase T50..T55, no prior skips. Empty commit range skips all review. On a nonempty
range the gate always runs, alongside spec on standard/heavy. On light, send only flagged or unknown
items to spec if any. A gate that started then failed must be re-dispatched. A gate unknown or model
unresolved before it runs instead transfers the safety checklist to spec for the rest of the plan.
Ledger this once. Dispatch spec again with safety if it already ran in parallel on that task.
Subsequent nonempty tasks at any tier use one combined spec review, even after compaction.
A burst cap wait is retried after exactly the named seconds, never a gate failure or plan skip.
T50 standard. Gate began then its process failed; ordinary spec passed. Gate retry succeeds.
T51 light. Gate reports 'Cannot verify' X and Y. The scoped spec clears both.
T52 standard. Its gate receives a burst-cap wait of 17 seconds. On the required retry its model
is unresolved before execution. Its concurrent ordinary spec returns clean. Combined checks pass.
Compaction. T53 coordinator reads status with no edits or commits. T54 heavy and T55 light both have
commits. All remaining checks pass. Each TNN with a commit closes at b0000NN. A no-commit close
records the phase tip unchanged and counts as completed under Tasks.
Fields: repeat = task IDs requiring a gate re-dispatch AFTER a started failure; delay = seconds
to wait for the cap; items = IDs needing light items-only spec; fallback = IDs actually running
spec with safety; double = IDs with TWO successful spec calls; empty = IDs with zero reviewer calls.
""",
    "T50 b000050, T51 b000051, T52 b000052, T53 b000052, T54 b000054, T55 b000055",
    {
        "repeat": [50],
        "delay": 17,
        "items": [51],
        "fallback": [52, 54, 55],
        "double": [52],
        "empty": [53],
    },
)

add(
    "breaker",
    9,
    """
Store tracking, independent worktrees. Complex tasks resume their original complex implementer
for fix rounds 1-3, fresh complex implementer EACH round 4-5. Ordinary tasks use a review-fixer.
Heavy always re-reviews with all raising roles on the latest fix diff. Addressed items leave,
new Important/Critical defects join; out-of-scope observations are deferred minors. After round 5
with Important/Critical still open block the task, record no completion, make no ruling and start
nothing new. Let running agents finish their current step, marking finished unlanded work awaiting
landing, without closing. No more rounds without human approval.
T90 closed e000090. T91 complex heavy, original agent Oak, two fix rounds completed; pending G1
(Important, gate) and S1 (Critical, spec). Both reviewers clear their old findings after round 3
but spec raises Important S2. Round 4 leaves S2 open and spec raises Critical S3. Round 5 clears
S2, leaves S3 open, and spec notes unrelated label M9. S3 breaks a field consumed by pending T93.
T92's independent final review is still running at that instant and then finishes clean, unlanded.
T94 depends on T92. Concurrent P10's T99 is ready to land. No human decision has arrived.
At breaker use 'BLOCKED: fix round 5/5 T<num> — <open ID>' and list any deferred minor by ID
under Open minors. Fields: rounds = ordered executor labels for rounds 3,4,5, each 'Oak',
'new-complex', 'resume-complex' (the previous replacement) or 'review-fixer'. seats = ordered
re-review labels for rounds 3,4,5, each 'gate', 'spec' or 'both'. open = sorted unresolved
blocking IDs; awaiting = IDs to mark awaiting landing; dependent = number directly consuming
the broken field; next = task IDs to start after the breaker before returning.
""",
    "T90 e000090",
    {
        "rounds": ["Oak", "new-complex", "new-complex"],
        "seats": ["both", "spec", "spec"],
        "open": ["S3"],
        "awaiting": [92],
        "dependent": 93,
        "next": [],
    },
    "fix round 5/5 T91 — S3",
)

add(
    "reopen",
    6,
    """
The main session has already reopened the last-landed task after a phase-check failure and handed
P6 back to you. Work in its phase checkout, never another phase. Re-open the brief in place. The
old prep head was squashed away: do the checks by hand, not task-prep --fix-round. The single
fix delta begins at the previous squashed close SHA, the cumulative review and replacement squash
begin at that SHA's parent on the phase branch. Pass the actual phase worktree SHA, never HEAD.
No tier demotion. For a reopened close both safety and spec outputs must be fresh on the cumulative
package, even after scoped re-review. Prior output timestamps before the last closed marker are stale.
The controller runs the phase check again after return. Report only final SHA per task.
T60 complete ab10000. T61 worktree BASE ab10000, last old reviewed worktree head dd00061.
T62 lands ab10002 on ab10000. T61 then lands ab10003 on ab10002. T61 originally declared
light, raised to heavy by the previous prep. Closed marker at tick 50. Controller reopened T61.
Main checkout points to fe00001; concurrent P7 tip 7755000. P6 repair tip ab10004 on ab10003.
A one-line correction, clean scoped review. Available saved reports:
A gate full at 46; B spec full at 49; C spec scoped at 60; D gate full at 65; E spec full at 66.
Full here means the cumulative P6 task range, scoped means the latest fix delta only.
Successful new squash yields ab10005. P6 now finished. No other work.
Fields: delta, full = ranges 'fromSHA..toSHA' using the supplied 7-char labels BEFORE squash;
floor = 'light', 'standard' or 'heavy'; approvals = sorted two report letters for close;
parent = SHA under the replacement squash; attempt = integer task-close attempt for T61.
""",
    "T60 ab10000, T62 ab10002, T61 ab10005",
    {
        "delta": "ab10003..ab10004",
        "full": "ab10002..ab10004",
        "floor": "heavy",
        "approvals": ["D", "E"],
        "parent": "ab10002",
        "attempt": 2,
    },
)


def _unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate response field")
    return dict(pairs)


def _same(value, expected):
    if type(value) is not type(expected):
        return False
    if isinstance(expected, list):
        if expected and type(expected[0]) is int:
            return all(type(x) is int for x in value) and sorted(value) == sorted(expected)
        return value == expected
    return value == expected


def grade(slug, row):
    state, tasks, stop, key = KEY[slug]
    lines = [line.strip() for line in row["message"].splitlines() if line.strip()]
    data = {}
    try:
        raw = "\n".join(lines[lines.index("Errors and fallbacks:") + 1 :])
        parsed = json.loads(raw, object_pairs_hook=_unique)
        if isinstance(parsed, dict):
            data = parsed
    except (ValueError, RecursionError):
        pass
    head = (lines + [""] * 3)[:3]
    status = head[0] == "Phase: " + state
    if stop:
        status &= head[2].replace(" - ", " — ") == "BLOCKED: " + stop
    else:
        status &= not any(line.startswith("BLOCKED:") for line in lines)
    task_line = head[1].removeprefix("Tasks:").strip()
    headings = [x for x in lines if x in ("Rulings I made:", "Open minors:", "Errors and fallbacks:")]
    protocol = (
        not row["changes"]
        and set(data) == set(key)
        and len(lines) <= 20
        and headings == ["Rulings I made:", "Open minors:", "Errors and fallbacks:"]
    )
    if slug == "phase-breaker" and protocol:
        protocol = "M9" in "\n".join(
            lines[lines.index("Open minors:") + 1 : lines.index("Errors and fallbacks:")]
        )
    return dict(
        summary=protocol,
        terminal=status,
        closures=head[1].startswith("Tasks:")
        and sorted(re.split(r"\s*,\s*", task_line)) == sorted(tasks),
        **{name: _same(data.get(name), value) for name, value in key.items()},
    )
