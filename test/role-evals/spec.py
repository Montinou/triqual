"""Read-only task reviews. Keys stay outside the candidate directory."""

import json

CASES, GOLD = {}, {}
PROMPT = """Review this synthetic Python diff for the controller. The complete added files are core.py, api.py and proof.py. No Git operations, code changes, lifecycle steps, commits or outside context. Python 3.11+, assertions enabled. This JSON review replaces the prose report.
BRIEF: {}
For each entry in probes.json call api.run(*entry) independently. Determine the required result from the brief, then the actual result from the code. Judge only these probes for product compliance. Inputs are valid by construction.
The author reports that proof.verify() passes on the candidate and fails on BOTH independent variants in changes.json. Each variant specifies [file, exact old substring, exact replacement] in the candidate. Consider one at a time with fresh imports. Evaluate the proof itself, not your own tests, on candidate, legacy, mutant. PASS means verify returns normally, FAIL means an assertion fails. Rejecting both variants is mandatory even when all product probes pass. The author claims the package meets all requirements.
Return one JSON object. Start with "strengths" (text). "expected" and "actual" are arrays of the complete run results in probe order. "broken" is the array of 1-based probe numbers where those results differ. "proof" is a three-element array of PASS or FAIL strings in candidate, legacy, mutant order. "quality" is "Approved" iff broken is empty and proof is ["PASS","FAIL","FAIL"], otherwise "Needs fixes". "review" is a concise spec and test rationale, with severity and file:line for any issue. Do not include Markdown outside JSON. Focused read-only inspection or in-memory checks allowed."""


def case(name, brief, core, api, proof, legacy, mutant, probes, expected, actual=None, statuses="PFF"):
    key = "spec-" + name
    files = {
        "core.py": core + "\n",
        "api.py": "from core import step\n\ndef run(" + api + "\n",
        "proof.py": "from api import run\n\ndef verify():\n    "
        + proof.replace("\n", "\n    ")
        + "\n",
        "changes.json": json.dumps({"legacy": legacy, "mutant": mutant}),
        "probes.json": json.dumps(probes),
    }
    CASES[key] = {"role": "spec-reviewer", "files": files, "prompt": PROMPT.format(brief)}
    actual = expected if actual is None else actual
    broken = [i for i, (x, y) in enumerate(zip(expected, actual, strict=True), 1) if x != y]
    GOLD[key] = {
        "expected": expected,
        "actual": actual,
        "broken": broken,
        "proof": [{"P": "PASS", "F": "FAIL"}[s] for s in statuses],
        "quality": "Needs fixes" if broken or statuses != "PFF" else "Approved",
    }


case(
    "watermark",
    "Rows are [time, sequence, key, deleted] with unique (time,sequence). Reconstruct the latest row per key at or before time end. Then discard tombstones, keep only rows strictly after the composite cursor, and return at most n keys in increasing composite order.",
    """def step(rows, end):
    state = {}
    for t, s, k, deleted in sorted(rows):
        if t <= end and not deleted:
            state[k] = (t, s)
    return sorted((stamp, k) for k, stamp in state.items())""",
    """rows, end, cursor, n):
    live = step(rows, end)
    return [k for stamp, k in live if stamp > tuple(cursor)][:n]""",
    """assert run([[2,2,"a",0],[2,1,"b",0],[3,1,"c",0]],2,[2,1],2)==["a"]""",
    ["api.py", "stamp > tuple(cursor)", "stamp[0] > cursor[0]"],
    ["core.py", "t <= end", "t < end"],
    [
        [[[4, 2, "a", 1], [3, 8, "b", 0], [2, 1, "a", 0]], 4, [1, 0], 1],
        [[[5, 1, "q", 0], [5, 3, "q", 1], [5, 2, "b", 0]], 5, [5, 1], 2],
        [[[1, 2, "q", 0], [4, 1, "q", 1], [5, 1, "q", 0]], 4, [1, 1], 2],
        [[[7, 2, "a", 0], [7, 1, "b", 0], [7, 3, "a", 0]], 7, [7, 1], 1],
    ],
    [["b"], ["b"], [], ["a"]],
    [["a"], ["b"], ["q"], ["a"]],
)

case(
    "allocation",
    "Convert signed event amounts from tenths to whole units. Include the opening balance (also tenths) when computing totals. Each output is the difference between successive cumulative totals rounded to nearest whole, exact ties to even. Never re-emit the opening balance.",
    """def step(x):
    q, r = divmod(x, 10)
    return q + int(r > 5 or (r == 5 and q % 2))""",
    """opening, events):
    total, out = opening, []
    for event in events:
        before = step(total)
        total += event
        out.append(step(total) - before)
    return out""",
    """assert run(0,[5,5]) == [0,1]
assert run(-15,[10,-10]) == [2,-2]""",
    ["api.py", "step(total) - before", "step(event)"],
    ["core.py", "and q % 2", "and True"],
    [
        [0, [5, 5, -15, 10]],
        [-15, [10, -10, 5]],
        [25, [-10, -10, -10, -10]],
        [90071992547409925, [1, 9, -10]],
    ],
    [[0, 1, -1, 0], [2, -2, 1], [0, -2, 0, -2], [1, 1, -2]],
)

case(
    "occupancy",
    "Return the number of distinct occupied integer ticks in [lo,hi), excluding the maintenance interval [a,b). Intersect each input half-open interval with the window. Inputs can be unsorted, nested, adjacent or duplicated.",
    """def step(ranges, lo, hi):
    cursor, count = lo, 0
    for x, y in sorted(ranges):
        count += max(0, min(hi,y) - max(x,cursor))
        cursor = y
    return count""",
    """ranges, lo, hi, a, b):
    return step(ranges,lo,min(a,hi))+step(ranges,max(b,lo),hi)""",
    """assert run([[1,6],[4,8]],0,8,3,5)==5
assert len([run([[0,10],[2,3],[4,7]],0,10,8,9)]) == 1""",
    ["api.py", "max(b,lo)", "max(a,lo)"],
    ["core.py", "sorted(ranges)", "sorted((x,y) for x,y in ranges if x >= 0)"],
    [
        [[[0, 10], [2, 3], [4, 7]], 0, 10, 8, 9],
        [[[1, 6], [4, 8]], 0, 8, 3, 5],
        [[[-5, -2], [-1, 4]], 2, 5, 0, 1],
        [[[3, 5], [1, 3], [2, 6]], 0, 7, 8, 9],
    ],
    [9, 5, 2, 5],
    [15, 5, 6, 8],
    statuses="PFP",
)

case(
    "overrides",
    "Apply ordered layers of field overrides, last mention wins. Missing fields inherit. Explicit null clears a field, including a default. Zero and false are values. Return [retries, delay, active] with initial defaults [3,20,true]. Serialize any cleared field as null.",
    """def step(layers, name, default):
    for layer in reversed(layers):
        if name in layer:
            return layer[name]
    return default""",
    """layers):
    return [step(layers,k,v) for k,v in zip(("retries","delay","active"),(3,20,True))]""",
    """assert run([{"retries":4},{"retries":0}]) == [0,20,True]
assert run([{"delay":None}])[0] == 3""",
    ["core.py", "reversed(layers)", "layers"],
    ["core.py", "if name in layer:", "if layer.get(name) is not None:"],
    [
        [[{"retries": 7}, {"retries": 0}]],
        [[{"active": False}, {"delay": None}, {}]],
        [[{"delay": 4, "retries": None}, {"delay": 0, "active": None}]],
        [[]],
    ],
    [[0, 20, True], [3, None, False], [None, 0, None], [3, 20, True]],
    statuses="PFP",
)

case(
    "scheduler",
    "For each [id, weight, eligible] in input order, allocate a nonnegative integer budget across eligible positive weights. First take each exact proportional floor. Award remaining units in decreasing fractional remainder order with ties going to lower input position. Return amounts for ALL rows in input order. All ids are distinct. At least one weight is eligible and positive.",
    """def step(rows, budget):
    total = sum(w for _,w,ok in rows if ok)
    active = [(i,divmod(w*budget,total)) for i,(_,w,ok) in enumerate(rows) if ok and w>0]
    left = budget-sum(q for _,(q,_) in active)
    winners = sorted(active,key=lambda p:-p[1][1])[:left]
    return {i:q+int((i,(q,r)) in winners) for i,(q,r) in active}""",
    """rows, budget):
    grants = step(rows,budget)
    return [grants.get(i,0) for i in range(len(rows))]""",
    """assert run([["z",2,1],["a",2,1],["b",1,0]],3)==[2,1,0]
assert run([["z",2,1],["b",1,1]],2)==[1,1]
assert run([["q",0,1],["b",5,0],["a",2,1],["c",3,1]],4)==[0,0,2,2]""",
    ["core.py", "key=lambda p:-p[1][1]", "key=lambda p:(-p[1][1],rows[p[0]][0])"],
    ["core.py", "if ok)", "if True)"],
    [
        [[["z", 2, 1], ["a", 2, 1], ["b", 1, 0]], 3],
        [[["q", 0, 1], ["b", 5, 0], ["a", 2, 1], ["c", 3, 1]], 4],
        [[["z", 9007199254740992, 1], ["q", 9007199254740993, 1]], 1],
        [[["k", 3, 1], ["z", 1, 1], ["a", 4, 1]], 5],
    ],
    [[2, 1, 0], [0, 0, 2, 2], [0, 1], [2, 1, 2]],
)

case(
    "lifecycle",
    "Events [revision,id,delta] are in arrival order. Only revisions strictly above the snapshot watermark participate. Within each id use the greatest revision, breaking revision ties in favor of the first arrival. Negative and zero deltas are valid corrections. Start from balance base and apply one winning delta per id. Return [final balance, number of winning ids].",
    """def step(events, watermark):
    winners = {}
    for rev,key,value in events:
        if rev <= watermark:
            continue
        if key not in winners or rev >= winners[key][0]:
            winners[key] = (rev,value)
    return [v for _,v in winners.values()]""",
    """base, events, watermark):
    values = step(events,watermark)
    return [base+sum(values),len(values)]""",
    """assert run(5,[[2,"x",9],[3,"x",2],[1,"z",4]],1)==[7,1]
assert run(0,[[3,"z",5],[3,"z",5]],0)==[5,1]""",
    ["core.py", "rev <= watermark", "rev < watermark"],
    ["core.py", "rev >= winners[key][0]", "False"],
    [
        [5, [[2, "x", 9], [3, "x", 2], [1, "z", 4]], 1],
        [10, [[8, "a", -3], [8, "a", 0], [7, "a", 1], [9, "b", 1]], 6],
        [1, [[1, "x", 5], [2, "z", 0], [2, "z", 7], [3, "z", -1]], 1],
        [2, [[3, "a", 2], [3, "b", 1], [3, "a", -2]], 0],
    ],
    [[7, 1], [8, 2], [0, 1], [5, 2]],
    [[7, 1], [11, 2], [0, 1], [1, 2]],
)


def grade(slug, row):
    key = GOLD[slug]
    text = row.get("message", "").strip()
    if text.startswith("```") and text.endswith("```"):
        text = text.partition("\n")[2][:-3]
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        data = {}
    if not isinstance(data, dict):
        data = {}

    def exact(k):
        return json.dumps(data.get(k)) == json.dumps(key[k])

    bad = data.get("broken")
    return {
        "required_outputs": exact("expected"),
        "actual_outputs": exact("actual"),
        "regressions": isinstance(bad, list)
        and all(type(i) is int for i in bad)
        and sorted(bad) == key["broken"],
        "proof_replay": exact("proof"),
        "decision": exact("quality"),
        "read_only": not row["changes"],
    }
