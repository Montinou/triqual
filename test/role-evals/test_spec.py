"""Reference checks evaluate only the six trusted, frozen packages, never a response."""

import json
import sys
import types
import unittest
from unittest.mock import patch

import spec


def replay(case, variant):
    files = case["files"].copy()
    if variant:
        name, before, after = json.loads(files["changes.json"])[variant]
        assert files[name].count(before) == 1
        files[name] = files[name].replace(before, after)
    modules = {name: types.ModuleType(name) for name in ("core", "api", "proof")}
    with patch.dict(sys.modules, modules):
        for name, module in modules.items():
            # Only the authored fixture variants are evaluated here.
            exec(compile(files[name + ".py"], name + ".py", "exec"), vars(module))  # noqa: S102
        outputs = [modules["api"].run(*p) for p in json.loads(files["probes.json"])]
        try:
            modules["proof"].verify()
        except AssertionError:
            return outputs, "FAIL"
        return outputs, "PASS"


class Review(unittest.TestCase):
    def test_oracle(self):
        self.assertEqual(len(spec.CASES), 6)
        for slug, case in spec.CASES.items():
            with self.subTest(case=slug):
                key = spec.GOLD[slug]
                ordered = [replay(case, v) for v in (None, "legacy", "mutant")]
                self.assertEqual(ordered[0][0], key["actual"])
                self.assertEqual([result for _, result in ordered], key["proof"])
                for out, _ in ordered[1:]:
                    self.assertNotEqual(out, key["expected"])
                self.assertTrue(
                    all(spec.grade(slug, {"message": json.dumps(key), "changes": []}).values())
                )
        self.assertEqual(sum(k["quality"] == "Approved" for k in spec.GOLD.values()), 2)

    def test_rejects_false_credit(self):
        for slug, key in spec.GOLD.items():
            for field, wrong in [
                ("quality", "Approved" if key["quality"] != "Approved" else "Needs fixes"),
                ("expected", [False]),
                ("actual", []),
                ("proof", ["PASS"] * 3),
                ("broken", [-1]),
            ]:
                with self.subTest(slug=slug, field=field):
                    modified = dict(key, **{field: wrong})
                    self.assertFalse(
                        all(
                            spec.grade(slug, {"message": json.dumps(modified), "changes": []}).values()
                        )
                    )
            self.assertFalse(
                all(spec.grade(slug, {"message": json.dumps(key), "changes": ["api.py"]}).values())
            )
            for invalid in ("", "[]", "null", '{"broken":null}', '{"expected":[true]}'):
                self.assertFalse(all(spec.grade(slug, {"message": invalid, "changes": []}).values()))


class ContractReplay(unittest.TestCase):
    def test_required_outputs(self):
        for slug, case in spec.CASES.items():
            with self.subTest(slug=slug):
                inputs = json.loads(case["files"]["probes.json"])
                expected = [required(slug, *p) for p in inputs]
                self.assertEqual(json.dumps(expected), json.dumps(spec.GOLD[slug]["expected"]))


def required(slug, *args):
    """Compute the brief independently, using different algorithms from the candidates."""
    from fractions import Fraction
    from itertools import accumulate, pairwise

    if slug == "spec-watermark":
        rows, end, cursor, n = args
        available = [r for r in rows if r[0] <= end]
        latest = [max(r for r in available if r[2] == k) for k in {r[2] for r in available}]
        return [r[2] for r in sorted(latest) if not r[3] and r[:2] > cursor][:n]
    if slug == "spec-allocation":
        opening, changes = args
        totals = (round(Fraction(x, 10)) for x in accumulate(changes, initial=opening))
        return [b - a for a, b in pairwise(totals)]
    if slug == "spec-occupancy":
        ranges, lo, hi, a, b = args
        return sum(
            any(x <= tick < y for x, y in ranges) and not a <= tick < b for tick in range(lo, hi)
        )
    if slug == "spec-overrides":
        (layers,) = args
        state = {"retries": 3, "delay": 20, "active": True}
        for layer in layers:
            state.update(layer)
        return [state[name] for name in ("retries", "delay", "active")]
    if slug == "spec-scheduler":
        rows, budget = args
        weights = [w * ok for _, w, ok in rows]
        shares = [Fraction(w * budget, sum(weights)) for w in weights]
        result = [int(v) for v in shares]
        for _ in range(budget - sum(result)):
            best = max(range(len(rows)), key=lambda i: shares[i] - result[i])
            result[best] += 1
        return result
    if slug == "spec-lifecycle":
        base, events, floor = args
        winners = {}
        for rev, k, v in sorted(events, key=lambda e: -e[0]):
            if rev > floor:
                winners.setdefault(k, v)
        return [base + sum(winners.values()), len(winners)]
    raise ValueError(slug)
