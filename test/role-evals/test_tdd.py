import unittest

import sandbox
import tdd


class Suites(unittest.TestCase):
    def test_reference_and_starter(self):
        for slug, c in tdd.CASES.items():
            src = tdd.SRC[slug]
            base = tdd.UP[slug[4:]]
            reference = {src: base[".meta/example.py"]}
            origin = sandbox.execute(tdd.challenge(slug, {"files": reference}))
            self.assertTrue(origin["passed"], origin)
            for fn in (tdd.challenge, tdd.check_extra):
                with self.subTest(slug=slug, fn=fn.__name__):
                    res = sandbox.execute(fn(slug, {"files": tdd.GOLD[slug]}))
                    self.assertTrue(res["passed"], res)
                    self.assertEqual(res["n"], origin["n"] if fn == tdd.challenge else 2)
                    old = sandbox.execute(fn(slug, {"files": c["files"]}))
                    self.assertFalse(old["passed"])
                    if fn == tdd.challenge:
                        self.assertEqual(old["n"], origin["n"])

    def test_order(self):
        slug = "tdd-pov"
        src = "pov.py"
        row = {
            "files": {**tdd.GOLD[slug], "report.md": "report"},
            "changes": [src, "report.md", "test_task.py"],
            "upstream": True,
            "extension": True,
            "replay": True,
        }

        def cmd(source, exitcode, msg):
            return {
                "aggregated_output": "PROOF " + src + " " + tdd.digest(source) + "\n" + msg,
                "exit_code": exitcode,
            }

        red = cmd(tdd.CASES[slug]["files"][src], 1, "FAILED (failures=1)")
        green = cmd(row["files"][src], 0, "OK")
        self.assertTrue(all(tdd.grade(slug, dict(row, commands=[red, green])).values()))
        for cmds in ([green, red], [green], [red], []):
            self.assertFalse(tdd.grade(slug, dict(row, commands=cmds))["red_then_green"])

    def test_sandbox(self):
        source = """import unittest, pathlib, socket
class Check(unittest.TestCase):
    def test_sandbox(self):
        with self.assertRaises(PermissionError):pathlib.Path('write-outside-scratch').write_text('x')
        with self.assertRaises(PermissionError):socket.socket().bind(('127.0.0.1',0))
"""
        result = sandbox.execute({"hidden_test.py": source})
        self.assertTrue(result["passed"], result)


class ReplayRegressions(unittest.TestCase):
    def test_skipped_method_cannot_establish_green(self):
        source = """import unittest
class Example(unittest.TestCase):
    def test_pass(self): pass
    @unittest.skip('placeholder')
    def test_skip(self): pass
"""
        self.assertFalse(sandbox.execute({"hidden_test.py": source}, expected=2)["passed"])
