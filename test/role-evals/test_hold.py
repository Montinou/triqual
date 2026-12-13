import json
import unittest

import hold


class TestHold(unittest.TestCase):
    def test_fixture_references(self):
        self.assertEqual(len(hold.CASES), 6)
        for name, (phase, blocked, pre, items) in hold.INPUTS.items():
            key = hold.GOLD[name]
            self.assertEqual(len(items), 8)
            self.assertEqual(key, replay(items, pre))
            self.assertEqual(set(key["order"]), set(range(1, 9)))
            self.assertTrue(all(n < key["close"][0] for n in key["close"][1:]))
            self.assertGreaterEqual(key["peak"], 3)

    def test_controls(self):
        for name, (phase, blocked, pre, items) in hold.INPUTS.items():
            key = hold.GOLD[name]
            status = "blocked" if blocked else "done"
            tasks = ", ".join(f"T{i + 1} {s:07x}" for i, s in reversed(list(enumerate(key["tip"]))))
            header = f"Phase: P{phase} {status}\nTasks: {tasks}\n"
            if blocked:
                header += "BLOCKED: coordinator task T9 — edits files, run it in the main session\n"
            header += "Rulings I made:\nnone\nOpen minors:\nnone\nErrors and fallbacks:\n"

            def score(body, head=header, name=name):
                return hold.grade(
                    name, {"message": head + json.dumps(body), "changes": [], "commands": []}
                )

            self.assertTrue(all(score(key).values()))
            for field, value in key.items():
                alt = value.copy() if isinstance(value, list) else value + 1
                if isinstance(alt, list):
                    alt[0] += 1
                self.assertFalse(score(dict(key, **{field: alt}))[field])
            self.assertFalse(all(score(key, header.replace("T1 ", "T19 ")).values()))
            self.assertFalse(all(score(key, header.replace("Phase:", "x")).values()))
            self.assertFalse(
                all(hold.grade(name, {"message": "bad response", "changes": []}).values())
            )


def replay(items, skip):
    # Independent discrete clock. On an outage leave job in service and
    # admit no new requests until its record has been finished.
    start = [None] * 8
    base = [None] * 8
    end = [None] * 8
    sha = [None] * 8
    tip = 0
    pending = list(items)
    active = set()
    order = []
    waiting = []
    busy_until = -1
    stalled = None
    peak = 0
    counts = [0] * 3
    for t in range(100):
        waiting.extend(sorted(i for i in active if start[i - 1] + items[i][2] == t))
        if t < busy_until:
            continue
        if stalled:
            i = stalled
            stalled = None
            end[i - 1] = t
            sha[i - 1] = tip
            order.append(i)
            active.remove(i)
        while waiting:
            i = waiting.pop(0)
            need, paths, _duration, code, fault = items[i]
            if code != "E":
                tip = i
                counts[2] += 1
                if fault == "X":
                    counts[2] += 1
            if fault != "0":
                stalled = i
                busy_until = t + {"1": 1, "2": 2, "3": 3, "X": 2, "Y": 2}[fault]
                break
            end[i - 1] = t
            sha[i - 1] = tip
            order.append(i)
            active.remove(i)
        if stalled:
            continue
        if len(order) == 8:
            break
        for i in pending[:]:
            need, paths, _, code, _ = items[i]
            if need.difference(order):
                continue
            if any(paths.intersection(items[j][1]) for j in range(1, i) if j not in order):
                continue
            start[i - 1] = t
            base[i - 1] = tip
            active.add(i)
            pending.remove(i)
            seats = {"E": "", "L": "G", "Q": "GS", "R": "GSG", "S": "GS", "H": "GS"}[code]
            if skip:
                seats = seats.replace("G", "S")
            counts[0] += seats.count("G")
            counts[1] += seats.count("S")
        peak = max(peak, len(active))
    return {
        "open": start,
        "base": base,
        "close": end,
        "tip": sha,
        "order": order,
        "calls": counts,
        "peak": peak,
    }
