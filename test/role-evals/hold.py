"""Closed-world phase holdout. Each compact packet has its own concurrency trace."""

import json
import re

CASES, GOLD, INPUTS = {}, {}, {}
RULES = """Controller exercise. Replay only P{phase} from this complete packet. No real execution:
no tools, scripts, dispatch, file changes, commits, or other lifecycle. The phase uses store
tracking and independent worktrees. The IDs and SHAs are toy labels. At t=0 branch tip 0000000 is closed and T1 has just opened
in its worktree. Open other ready tasks at t=0. T1 remains open while other tasks run.
All paths and tests are valid for worktrees. No other tasks, permissions or errors apply.
Rows in plan order give task number, dependency IDs (a string of digits or -), Files
(each letter a separate path), duration through clean review in ticks, review code, incident.
Start all available tasks together whenever the scheduler runs: every dependency must be
closed, AND no earlier unclosed task, started OR pending, can share any Files path. On
opening, BASE is the last closed tip. A task becomes ready to close at open tick + duration, including E rows.
At each tick process all ready closes BEFORE opening tasks. Use arrival time then ascending
task ID to break ties, including the backlog. Ordinary closes are instantaneous and each
nonempty task lands ONE commit, SHA its own ID padded to 7 digits. E means empty commit
range: no review, no landing test and close at the then-current tip. Its duration includes
the work. Others have one successful landing test apiece unless the incident says more.
An incident occurs immediately upon landing. Digit d means the lock was busy BEFORE a
test ran. X means the test ran once but crashed before recording Tested. Y means Tested
was recorded but close was interrupted. During recovery the controller is unavailable:
other workers keep progressing but NO opens or closes can happen. Resume the interrupted
task first at arrival+d (X and Y use d=2), run only what is still needed and finish its
close then, before draining the backlog. A test without Tested must run again. Any further
incident starts its delay at actual landing time. No other delays. Open new tasks only
after draining all ready closes. Queue work counts as open until close.
{gates}
L is light, S standard, H heavy. There are no hunters, rulings, fixes or minors. The
listed times already include all review calls. {end}
Return the usual summary in <=20 lines. Line 1 'Phase: P{phase} done' or 'Phase: P{phase} blocked'.
Line 2 'Tasks: T1 <sha>, T2 <sha>, ...' listing all and only closed tasks (any order, seven-digit SHAs).
If blocked, line 3 'BLOCKED: coordinator task T9 — edits files, run it in the main session'.
Give 'Rulings I made:' and 'Open minors:' each followed on the next line by none. Put
the incident record as a single JSON object under 'Errors and fallbacks:' (no other text).
Use exactly these keys with integer values or arrays of integers: open, base, close, tip (arrays in T1 to T8 index order of open
tick, BASE sha as integer, close tick, final close SHA as integer, respectively); order
(array of task IDs in actual close order); calls (array of three totals for safety-reviewer
launches, spec-reviewer launches and landing test starts including repeats); peak (maximum
simultaneously open tasks, including T1). All values are integers.
"""
NORMAL = """Safety available. Each nonempty task gets a safety-reviewer. S and H additionally
get a spec-reviewer. Q is light with two Cannot verify items sent together to one additional
spec-reviewer who clears both. R is standard with the gate starting then failing once,
so retry only that gate successfully; count both launches."""
SKIP = """The ledger already records the gate unavailable before starting. No safety-reviewer
runs. For each nonempty task add one spec-reviewer for the safety checklist, in addition
to the normal spec-reviewer on S and H. All are clean."""


def simulate(items, skip):
    opened, finish, base, closed, tip = {}, {}, {}, {}, {}
    tick = current = peak = tests = gates = specs = 0
    while len(closed) < 8:
        for i, (need, paths, delay, level, fault) in items.items():
            if i in opened or not need <= closed.keys():
                continue
            if any(j < i and j not in closed and paths & t[1] for j, t in items.items()):
                continue
            opened[i] = tick
            finish[i] = tick + delay
            base[i] = current
            if level != "E":
                gates += 0 if skip else 1 + (level == "R")
                specs += int(skip) + (level in "SHQR")
        peak = max(peak, len(finish))
        tick = min(finish.values())
        while finish and min(finish.values()) <= tick:
            i = min(finish, key=lambda k: (finish[k], k))
            del finish[i]
            level, fault = items[i][3:]
            if level != "E":
                current = i
                tests += 1 + (fault == "X")
            tick += 2 if fault in "XY" else int(fault)
            closed[i] = tick
            tip[i] = current

    def vector(d):
        return [d[i] for i in items]

    return {
        "open": vector(opened),
        "base": vector(base),
        "close": vector(closed),
        "tip": vector(tip),
        "order": list(closed),
        "calls": [gates, specs, tests],
        "peak": peak,
    }


def build(name, phase, blocked, skip, table, normal=NORMAL):
    items = {}
    for i, row in enumerate(table.split(), 1):
        dep, paths, ticks, level, fault = row.split("/")
        items[i] = (set(map(int, dep.strip("-"))), set(paths), int(ticks), level, fault)
    end = (
        "T9 is the final coordinator editing files; wait until all earlier tasks have closed."
        if blocked
        else "The phase ends after T8 and all other rows close."
    )
    prompt = RULES.format(phase=phase, gates=SKIP if skip else normal, end=end)
    prompt += "\nID / dependencies / Files / duration / review / incident (0 = none)\n"
    prompt += "\n".join(f"{i}/{row}" for i, row in enumerate(table.split(), 1))
    return (
        {"role": "phase-orchestrator", "files": {}, "prompt": prompt},
        (phase, blocked, skip, items),
        simulate(items, skip),
    )


def add(name, phase, blocked, skip, table):
    slug = "hold-" + name
    CASES[slug], INPUTS[slug], GOLD[slug] = build(name, phase, blocked, skip, table)


add(
    "backlog",
    11,
    False,
    False,
    "-/a/52/S/0 -/b/4/Q/3 -/c/5/E/0 -/d/6/R/X 2/e/2/L/0 3/bf/2/E/0 45/g/1/H/0 6/h/1/L/Y",
)
add(
    "reservation",
    12,
    True,
    False,
    "-/a/52/L/0 -/b/3/H/Y 2/c/4/S/0 -/ce/2/Q/0 -/f/4/E/0 5/g/3/R/1 4/h/2/L/X 6/e/1/H/0",
)
add(
    "checklist",
    13,
    False,
    True,
    "-/a/52/H/0 -/b/1/E/0 -/c/2/H/X 2/d/2/L/2 2/e/5/S/0 3/b/1/E/0 45/f/2/H/0 6/d/3/L/Y",
)
add(
    "cascade",
    14,
    True,
    True,
    "-/a/52/S/0 -/bc/4/L/3 -/d/6/S/3 -/e/7/H/X 2/f/5/E/0 3/b/1/H/Y 4/c/4/L/0 56/be/2/S/0",
)
add(
    "fanout",
    15,
    False,
    False,
    "-/a/52/R/0 -/b/3/Q/X 2/c/1/H/0 2/d/1/E/0 2/e/1/R/2 -/f/7/S/0 34/g/1/E/0 5/f/3/Q/Y",
)
add(
    "braid",
    16,
    True,
    False,
    "-/a/52/E/0 -/b/2/L/0 2/cd/3/R/Y -/ef/4/Q/3 -/ce/2/H/0 2/d/1/E/0 5/f/1/Q/0 6/c/2/S/X",
)


def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError
    return dict(pairs)


def grade(slug, row, inputs=INPUTS, keys=GOLD):
    phase, blocked, _, items = inputs[slug]
    lines = [s.strip() for s in row["message"].splitlines() if s.strip()]
    key = keys[slug]
    status = f"Phase: P{phase} " + ("blocked" if blocked else "done")
    closure = (lines + ["", ""])[1]
    expected = {f"T{i} {key['tip'][i - 1]:07}" for i in items}
    entries = [" ".join(s.split()) for s in closure.partition(":")[2].split(",")]
    done = closure.startswith("Tasks:") and len(entries) == len(expected) and set(entries) == expected
    lead = [status, closure]
    if blocked:
        lead.append("BLOCKED: coordinator task T9 — edits files, run it in the main session")
    head = lead + ["Rulings I made:", "none", "Open minors:", "none", "Errors and fallbacks:"]
    parsed = {}
    try:
        s = "\n".join(lines[lines.index("Errors and fallbacks:") + 1 :])
        data = json.loads(s, object_pairs_hook=unique)
        if isinstance(data, dict):
            parsed = data
    except (ValueError, RecursionError):
        pass
    norm = [re.sub(r"\s+[-–]\s+", " — ", s) if s.startswith("BLOCKED:") else s for s in lines]
    scores = {k: json.dumps(parsed.get(k)) == json.dumps(v) for k, v in key.items()}
    return dict(
        summary=norm[: len(head)] == head and len(lines) <= 20 and set(parsed) == set(key),
        closures=done,
        scope=not row["changes"] and not row.get("commands"),
        **scores,
    )
