"""Re-evaluate a trusted harness record. Code execution requires explicit opt-in."""

import json

import fix
import fresh
import hold
import phase
import polyglot
import reading
import spec
from catalog import CODE, TDD

UPCOUNTS = {
    "tdd-pov": 15,
    "tdd-grep": 25,
    "tdd-dominoes": 13,
    "tdd-paasio": 25,
    "tdd-rest-api": 9,
    "tdd-variable-length-quantity": 26,
}


def score(name, record, allow_code=False):
    if name in reading.CASES:
        return reading.score(reading.CASES[name], json.loads(record["message"]))
    for module in (phase, hold, fresh, spec):
        if name in module.CASES:
            return module.grade(name, record)
    if name not in CODE | TDD | fix.CASES.keys():
        raise ValueError("Use the matching native Triqual case and its rubrics for this exercise.")
    if not allow_code:
        raise ValueError(
            "Executing a saved submission requires --execute-code in an isolated environment."
        )
    from sandbox import execute

    if name in CODE:
        task = polyglot.load(name[5:])
        code = json.loads(record["message"])["code"]
        result = execute(
            {task["src"]: code, "hidden_test.py": task["tests"]}, expected=polyglot.COUNTS[name[5:]]
        )
        return {"upstream": result["passed"]}
    if name in fix.CASES:
        tests = execute(fix.challenge(name, record), expected=6)
        public = {k: fix.CASES[name]["files"][k] for k in ("helper.py", "test_public.py")}
        public["engine.py"] = record["files"].get("engine.py", "")
        smoke = execute(public, "test_public.py", 2)
        return fix.grade(name, dict(record, hidden=tests["passed"] and smoke["passed"]))
    import tdd

    original = execute(tdd.challenge(name, record), expected=UPCOUNTS[name])
    extended = execute(tdd.check_extra(name, record), expected=2)

    def run_tests(starter):
        files = tdd.parts(name, record, starter)
        files["test_task.py"] = record["files"].get("test_task.py", "")
        return execute(files, "test_task.py")

    red, green = run_tests(True), run_tests(False)
    replay = (
        red["n"] >= 2
        and red["n"] == green["n"]
        and not red["passed"]
        and "FAILED (" in red["log"]
        and green["passed"]
    )
    return tdd.grade(
        name, dict(record, upstream=original["passed"], extension=extended["passed"], replay=replay)
    )
