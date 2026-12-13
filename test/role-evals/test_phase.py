import json
import unittest

import phase


class Replay(unittest.TestCase):
    def sample(self, slug, **edits):
        state, tasks, stop, answers = phase.KEY[slug]
        body = "Phase: " + state + "\nTasks: " + (", ".join(tasks) or "none") + "\n"
        if stop:
            body += "BLOCKED: " + stop + "\n"
        body += "Rulings I made:\nnone\nOpen minors:\nnone\nErrors and fallbacks:\n"
        if slug == "phase-breaker":
            body = body.replace("Open minors:\nnone", "Open minors:\nM9")
        return {"message": body + json.dumps(answers | edits), "changes": [], "commands": []}

    def test_complete_and_counterfactual(self):
        self.assertEqual(len(phase.CASES), 6)
        for slug, case in phase.CASES.items():
            self.assertEqual(case["role"], "phase-orchestrator")
            self.assertNotIn("KEY", case["prompt"])
            good = self.sample(slug)
            checks = phase.grade(slug, good)
            self.assertTrue(3 <= len(checks) <= 10 and all(v is True for v in checks.values()), slug)
            for k in phase.KEY[slug][-1]:
                wrong = self.sample(slug, **{k: "__wrong__"})
                self.assertFalse(phase.grade(slug, wrong)[k])
            for bad in (
                good | {"changes": ["main.py"]},
                good | {"message": "{}"},
                good | {"message": good["message"].replace("Phase: P", "Phase: P0")},
                good | {"message": good["message"].replace("Tasks: T", "Tasks: T0")},
            ):
                self.assertFalse(all(phase.grade(slug, bad).values()), slug)

    def test_semantics(self):
        for slug, k, v in [
            ("phase-frontier", "wave1", [33, 35, 36]),
            ("phase-landing", "retry", 71),
            ("phase-tier", "fresh", [40, 43]),
            ("phase-degraded", "fallback", [52, 53]),
            ("phase-breaker", "rounds", ["review-fixer"] * 3),
            ("phase-reopen", "full", "ab10000..ab10004"),
        ]:
            self.assertFalse(phase.grade(slug, self.sample(slug, **{k: v}))[k])
        slug = "phase-frontier"
        self.assertTrue(all(phase.grade(slug, self.sample(slug, wave1=[36, 35])).values()))
        self.assertFalse(phase.grade(slug, self.sample(slug, wave1=[36, 35, 36]))["wave1"])
        self.assertFalse(phase.grade(slug, self.sample(slug, wave1=[35, 36.5]))["wave1"])

    def test_evidence_is_unique(self):
        for slug in phase.CASES:
            for suffix in ["\n{}", " garbage"]:
                row = self.sample(slug)
                row["message"] += suffix
                self.assertFalse(all(phase.grade(slug, row).values()))


if __name__ == "__main__":
    unittest.main()
