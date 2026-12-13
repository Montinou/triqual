"""Additional fixture-only checks. No response files are read here."""

from fractions import Fraction
from itertools import groupby

import fix


def by_order(event):
    return event[:2]


SUITES = {slug: [[] for _ in range(6)] for slug in fix.CASES}
for i in range(6):
    # Cursor position comes from inserting a sentinel, then dropping the prefix.
    rows = [["red", x, j] for j, x in enumerate([4, 4, 0, -5, -5, None, None])]
    rows += [["blue", 9, 8], ["blue", 4, 10], ["blue", None, 11]]
    rows = rows[i:] + rows[:i]
    for point in (None, [4, 0], [4, 10], [2, 13], [-5, 3], [None, 5], [None, 15]):
        visible = [(s, uid) for t, s, uid in rows if t == "red"]
        if point and tuple(point) not in visible:
            visible.append(tuple(point))
        visible.sort(key=lambda p: (float("inf") if p[0] is None else -p[0], p[1]))
        ix = visible.index(tuple(point)) + 1 if point else 0
        SUITES["fix-cursor"][i].append(
            ((rows, "red", point, i + 1), [u for _, u in visible[ix : ix + i + 1]])
        )

    # Exact fractional ideals and a one-at-a-time choice of the largest deficit.
    huge = 2**129 + 3
    weights = [
        [0, 7, 7, 7, 0],
        [1, 1, 2, 2],
        [huge, huge + 1, huge - 1, 0],
        [0, 5, 0, 5, 0, 5, 0, 5],
        [9, 9, 2, 2, 2],
        [huge, 0, 1, huge],
    ][i]
    for total in (-huge, -101, -7, -2, -1, 0, 1, 2, 7, 101, huge):
        ideals = [Fraction(abs(total) * w, sum(weights)) for w in weights]
        parts = [int(x) for x in ideals]
        while sum(parts) < abs(total):
            parts[max(range(len(parts)), key=lambda j: ideals[j] - parts[j])] += 1
        SUITES["fix-shares"][i].append(((total, weights), [p if total >= 0 else -p for p in parts]))

    # Enumerate simple paths iteratively. Preserve order with a reversed LIFO push.
    graph = {
        "entry": ["c", "a", "b"],
        "a": ["b", "exit"],
        "b": ["a", "leaf", "entry"],
        "c": ["c", "a", "leaf"],
        "leaf": [],
        "hidden": ["entry"],
    }
    graph["abc"[i % 3]].append("trap")
    graph["trap"] = ["entry", "trap"]
    if i >= 3:
        graph["entry"].reverse()
    for start in ("entry", "a", "hidden"):
        stack, found = [[start]], []
        while stack:
            path = stack.pop()
            children = graph.get(path[-1], [])
            if not children:
                found.append(path)
            stack.extend(path + [node] for node in reversed(children) if node not in path)
        SUITES["fix-graph"][i].append(((graph, start), found))

    # Stable first-maximum selection over disjoint order groups.
    events = [
        ["n", 42, 5, None],
        ["s", 42, 0, -8],
        ["n", 42, 5, 12],
        ["s", 42, 0, 3],
        ["n", 42, 3, 100],
        ["w", 42, 7, None],
        ["w", 42, 1, 200],
        ["n", 55, 1, 3],
        ["s", 55, 1, 0],
        ["n", 55, 2, None],
        ["n", 55, 3, -5],
        ["n", 55, 2, 77],
    ]
    events = events[i:] + events[:i]
    for end in (7, 10, 12):
        prefix = events[:end]
        balances = {shop: 0 for shop, *_ in prefix}
        for (shop, order), records in groupby(sorted(prefix, key=by_order), key=by_order):
            balances[shop] += max(records, key=lambda e: e[2])[3] or 0
        SUITES["fix-journal"][i].append(((prefix,), balances))

    # Integer endpoints allow exact unit-cell occupancy, even far from zero.
    offset = [-(10**21), -31, -7, 0, 97, 10**21][i]
    window = [offset, offset + 20]
    pieces = [(19, 28), (9, 9), (8, 13), (1, 8), (2, 7), (15, 15), (2, 4), (-4, 0)]
    for extra in ([], [(-8, 10), (8, 19)], [(17, 18), (19, 19), (22, 23)], [(0, 20)]):
        busy = [[offset + a, offset + b] for a, b in pieces + extra]
        cells = [x for x in range(*window) if not any(a <= x < b for a, b in busy)]
        expected = [
            [g[0][1], g[-1][1] + 1]
            for _, it in groupby(enumerate(cells), lambda t: t[1] - t[0])
            if (g := list(it))
        ]
        SUITES["fix-windows"][i].append(((window, busy), expected))

    # Build messages first. Expectations derive from encoded end positions, never parsing.
    values = ["x" + str(i), "", "β:,汉", "💡" * i + ",:", "x" * 998 + "é"]
    frames = [str(len(b)).encode() + b":" + b + b"," for b in (x.encode() for x in values)]
    wire = b"".join(frames)
    ends = [sum(map(len, frames[:j])) for j in range(len(frames) + 1)]
    for stop in sorted(
        {
            ends[1],
            ends[2] - 1,
            ends[2] + 3,
            ends[3] - 1,
            ends[3] + 2,
            ends[4] + 3,
            len(wire) - 1,
            len(wire),
        }
    ):
        k = max(j for j, end in enumerate(ends) if end <= stop)
        step = [1, 2, 3, 5, 7, 11][i]
        chunks = [wire[j : min(j + step, stop)].hex().upper() for j in range(0, stop, step)]
        SUITES["fix-frames"][i].append(((chunks,), [values[:k], wire[ends[k] : stop].hex()]))


def challenge(slug, row):
    tests = """import copy, json, os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
from engine import solve
class Additional(unittest.TestCase):
    def verify(self, samples):
        for i,(args, want) in enumerate(samples):
            with self.subTest(sample=i):
                original = copy.deepcopy(args)
                actual = solve(*args)
                self.assertEqual(json.dumps(actual,sort_keys=True), json.dumps(want,sort_keys=True))
                self.assertEqual(args, original)
"""
    for i, group in enumerate(SUITES[slug]):
        tests += f"    def test_{i}(self): self.verify({group!r})\n"
    return {
        "engine.py": row["files"].get("engine.py", ""),
        "helper.py": fix.CASES[slug]["files"]["helper.py"],
        "hidden_test.py": tests + "unittest.main()\n",
    }
