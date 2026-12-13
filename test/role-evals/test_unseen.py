"""Fixture-only controls for held-out repair tests."""

import unittest

import fix
import unseen
from sandbox import execute


class RegressionControls(unittest.TestCase):
    def test_exercises(self):
        self.assertEqual(set(unseen.SUITES), set(fix.CASES))
        for slug, groups in unseen.SUITES.items():
            with self.subTest(slug=slug):
                self.assertEqual(len(groups), 6)
                self.assertTrue(all(groups))
                previous = [args for args, _ in fix.PRIVATE[slug]]
                inputs = [args for g in groups for args, _ in g]
                self.assertTrue(all(args not in previous for args in inputs))
                self.assertEqual(len(inputs), len(set(map(repr, inputs))))

    def test_opposite_controls(self):
        for slug, case in fix.CASES.items():
            for gold in (False, True):
                with self.subTest(slug=slug, gold=gold):
                    files = fix.GOLD[slug] if gold else case["files"]
                    fixture = unseen.challenge(slug, {"files": files})
                    self.assertEqual(set(fixture), {"hidden_test.py", "engine.py", "helper.py"})
                    result = execute(fixture, expected=6)
                    self.assertEqual(result["n"], 6, result)
                    self.assertEqual(result["passed"], gold, result)
                    if not gold:
                        self.assertIn("AssertionError", result["log"], result)
