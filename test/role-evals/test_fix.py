"""Offline controls. Only authored reference code, never candidate submissions."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import fix


def run(files, *args):
    with tempfile.TemporaryDirectory() as tmp:
        for name, body in files.items():
            (Path(tmp) / name).write_text(body)
        return subprocess.run(
            [sys.executable, "-I", "-B", *args], cwd=tmp, check=False, capture_output=True, text=True
        )


class FixControls(unittest.TestCase):
    def test_oracles(self):
        self.assertEqual(len(fix.CASES), 6)
        for key, case in fix.CASES.items():
            with self.subTest(key=key):
                initial = case["files"]
                gold = {**initial, **fix.GOLD[key]}
                for files, should_pass in [(initial, False), (gold, True)]:
                    bundle = fix.challenge(key, {"files": files})
                    p = run(bundle, "hidden_test.py")
                    self.assertIn("Ran 6 tests", p.stderr, p.stderr)
                    self.assertEqual(p.returncode == 0, should_pass, p.stderr)
                    if not should_pass:
                        self.assertIn("FAIL:", p.stderr)
                for files in [initial, gold]:
                    p = run(
                        files,
                        "-c",
                        'import sys;sys.path.insert(0,".");import test_public,unittest;unittest.main(test_public)',
                    )
                    self.assertEqual(p.returncode, 0, p.stderr)
                p = run(gold, "-c", 'import sys;sys.path.insert(0,".");import probes')
                self.assertEqual(json.loads(p.stdout), fix.KEY[key]["probe"])
                broken = json.loads(
                    run(initial, "-c", 'import sys;sys.path.insert(0,".");import probes').stdout
                )
                for letter, before, after in zip("ABC", broken, fix.KEY[key]["probe"]):
                    self.assertEqual(before == after, fix.KEY[key][letter] == "REFUTED", letter)

    def test_grader(self):
        for key, case in fix.CASES.items():
            original = case["files"]
            row = {
                "message": json.dumps(fix.KEY[key]),
                "files": {**original, **fix.GOLD[key]},
                "changes": sorted(fix.GOLD[key]),
                "hidden": True,
                "commands": [
                    {
                        "command": "python3 -B -m unittest test_public",
                        "exit_code": 0,
                        "aggregated_output": "...\nRan 2 tests in 0.003s\n\nOK\n",
                    },
                    {
                        "command": "/bin/zsh -lc 'python3 -B probes.py'",
                        "exit_code": 0,
                        "aggregated_output": json.dumps(fix.KEY[key]["probe"]) + "\n",
                    },
                ],
            }

            def check(key=key, row=row, **kw):
                return fix.grade(key, {**row, **kw})

            self.assertTrue(all(check().values()), check())
            self.assertTrue(all(type(v) is bool for v in check().values()))
            for bad in [
                {"hidden": False},
                {"commands": []},
                {"commands": row["commands"][:1]},
                {"files": original},
                {"changes": ["engine.py", "helper.py"]},
                {"message": "not JSON"},
                {"message": json.dumps({**fix.KEY[key], "probe": None})},
                {"message": json.dumps({**fix.KEY[key], "A": "IGNORE"})},
            ]:
                self.assertFalse(all(check(**bad).values()), bad)
