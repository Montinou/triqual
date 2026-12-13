import copy
import unittest
from collections import Counter

import catalog


class Inventory(unittest.TestCase):
    def test_attempts(self):
        data = catalog.load()
        catalog.validate(data)
        self.assertEqual(len(data), 507)
        self.assertEqual(len({r["exercise"] for r in data}), 77)
        for broken in (data[1:], data + [data[0]], data[:-1]):
            with self.assertRaises(ValueError):
                catalog.validate(broken)
        edited = copy.deepcopy(data)
        edited[0]["input"] = -1
        with self.assertRaises(ValueError):
            catalog.validate(edited)
        self.assertEqual(Counter(r["suite"] for r in data)["repair"], 15)
        self.assertEqual(sum(r["outcome"] == "timeout" for r in data), 1)

    def test_pricing(self):
        row = {"input": 1000000, "read": 1000000, "write": 0, "output": 1000000, "reasoning": 500000}
        for model, expected in [
            ("gpt-6.3-astra", 48.4),
            ("gpt-6.2-sol", 12.1),
            ("claude-opus-5-5", 24.2),
        ]:
            self.assertAlmostEqual(catalog.cost(dict(row, model=model)), expected)
        self.assertIsNone(catalog.cost(dict(row, model="unpriced")))

    def test_variants_and_ranking(self):
        rows = catalog.load()
        base = catalog.rank(rows)
        self.assertEqual(base, catalog.rank(rows + [r for r in rows if r["suite"] == "repair"]))
        self.assertNotIn("final-adversarial-reviewer-clean-branch", base)
        self.assertNotIn("phase-breaker", base)
        self.assertNotIn("hold-braid", base)
        self.assertEqual(base["code-forth"], 1)
        self.assertEqual(base["code-poker"], 1 / 3)
        subset = [
            {
                "exercise": "code-forth",
                "suite": "coding",
                "model": m,
                "effort": "high",
                "outcome": status,
            }
            for m, status in [("a", "pass"), ("a", "pass"), ("b", "fail")]
        ]
        self.assertEqual(catalog.rank(subset)["code-forth"], 0.5)
        with self.assertRaises(ValueError):
            catalog.packet("hold-checklist", "clear")
        with self.assertRaises(ValueError):
            catalog.packet("../unknown")

    def test_fresh_controls(self):
        import fresh
        import test_hold

        for name, (_, (_, _, skip, items), key) in fresh.DATA.items():
            self.assertEqual(test_hold.replay(items, skip), key)
            self.assertIn("R uses (2,1)", catalog.packet(name)["prompt"])
        self.assertFalse(
            any(r["suite"] == "repair" and r["outcome"] == "timeout" for r in catalog.load())
        )

    def test_grade_packet(self):
        import json

        import reading
        from grading import score
        from test_phase import Replay

        self.assertEqual(
            score(
                "read-alpha",
                {"message": json.dumps({"answers": list(reading.CASES["read-alpha"]["gold"])})},
            )["exact"],
            1,
        )
        self.assertTrue(all(score("phase-frontier", Replay().sample("phase-frontier")).values()))
        self.assertFalse(
            all(score("phase-frontier", Replay().sample("phase-frontier", wave1=[])).values())
        )
        with self.assertRaises(ValueError):
            score("fix-graph", {})
        with self.assertRaises(ValueError):
            score("unknown", {})

    def test_historical_design_and_native_planner(self):
        rows = catalog.load()
        next(r for r in rows if r["suite"] == "explorer")["model"] = "invented"
        with self.assertRaises(ValueError):
            catalog.validate(rows)

    def test_native_guide(self):
        packet = catalog.packet("planner-lanes-disjoint", "native")
        self.assertIn("writing-plans/SKILL.md", packet["files"])
        self.assertNotIn("writing-plans/SKILL.md", catalog.packet("planner-lanes-disjoint")["files"])
