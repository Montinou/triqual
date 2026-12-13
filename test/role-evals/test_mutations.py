"""Positive controls and behavioral detection for every hidden mutation."""

import unittest

import sandbox
import tdd
from mutations import MUTANTS, REFERENCE


class Mutants(unittest.TestCase):
    def test_manifest(self):
        self.assertEqual(set(MUTANTS), set(tdd.CASES))
        for slug, batch in MUTANTS.items():
            with self.subTest(slug=slug):
                self.assertEqual(len(batch), 3)
                self.assertEqual(len(set(batch.values())), 3)
                self.assertNotIn(REFERENCE[slug][tdd.SRC[slug]], batch.values())

    def test_controls(self):
        for slug, batch in MUTANTS.items():
            for build in (tdd.challenge, tdd.check_extra):
                ref = sandbox.execute(build(slug, {"files": REFERENCE[slug]}))
                self.assertTrue(ref["passed"], (slug, ref))
                self.assertGreater(ref["n"], 1)
            for name, source in batch.items():
                with self.subTest(slug=slug, name=name):
                    row = {"files": {tdd.SRC[slug]: source}}
                    runs = [
                        sandbox.execute(build(slug, row)) for build in (tdd.challenge, tdd.check_extra)
                    ]
                    self.assertTrue(all(r["n"] > 1 for r in runs), runs)
                    self.assertTrue(
                        any(
                            not r["passed"] and "AssertionError" in r["log"] and "FAIL:" in r["log"]
                            for r in runs
                        ),
                        runs,
                    )
                    self.assertTrue(all("ERROR:" not in r["log"] for r in runs), runs)

    def test_reference_fixes(self):
        checks = {
            "tdd-pov": """import unittest
from pov import Tree
class Branch(unittest.TestCase):
    def test_root_origin(self):
        t = Tree("a", [Tree("b"), Tree("c",[Tree("d")])])
        old = str(t)
        self.assertEqual(t.path_to("a","d"), ["a","c","d"])
        self.assertEqual(str(t),old)
        with self.assertRaisesRegex(ValueError,"No path found"):
            t.path_to("a","z")
        self.assertEqual(str(t),old)
""",
            "tdd-rest-api": """import unittest,json
from rest_api import RestAPI
class Debts(unittest.TestCase):
    def test_initial_order(self):
        api=RestAPI({"users":[dict(name=n,owed_by={},owes={},balance=0) for n in "CBA"]})
        self.assertEqual([u["name"] for u in json.loads(api.get("/users"))["users"]],list("ABC"))
    def test_cents(self):
        api=RestAPI()
        for name in "ABC":
            api.post("/add",json.dumps({"user":name}))
        for b,x in [("B",0.1),("B",0.2),("C",0.4)]:
            api.post("/iou",json.dumps(dict(lender="A",borrower=b,amount=x)))
        users=json.loads(api.get("/users"))["users"]
        self.assertEqual(users[0]['owed_by'], {'B':0.3,'C':0.4})
        self.assertEqual(users[1]['owes'], {'A':0.3})
        self.assertEqual(users[0]['balance'],0.7)
""",
        }
        for slug, tests in checks.items():
            with self.subTest(slug=slug):
                for base, want in [(tdd.GOLD, False), (REFERENCE, True)]:
                    r = sandbox.execute({**base[slug], "hidden_test.py": tests})
                    self.assertEqual(r["passed"], want, r)
                    if not want:
                        self.assertIn("AssertionError", r["log"])
