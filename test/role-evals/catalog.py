"""Offline inventory and participant packets for the Triqual role evaluations."""

import argparse
import csv
import json
import statistics
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

import fix
import fresh
import hold
import phase
import polyglot
import reading
import spec

ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1] / "plugins/roles/evals/cases"
EFFORT = ROOT.parent / "role-effort"
ORIGINAL = json.loads((EFFORT / "cases.json").read_text())
PROBES = json.loads((ROOT / "probes.json").read_text())
TDD = {
    "tdd-" + x for x in ("dominoes", "grep", "paasio", "pov", "rest-api", "variable-length-quantity")
}
MODULES = (fix, phase, spec, hold, fresh)
CASES = {k: v for module in MODULES for k, v in module.CASES.items()}
CODE = {"code-" + name for name in polyglot.tasks}
IDS = set(CASES) | TDD | CODE | set(reading.CASES) | set(ORIGINAL) | set(PROBES)
SAFETY = {d.name for d in NATIVE.glob("safety-reviewer-*") if d.is_dir()}
CLEAR = {"hold-" + k for k in ["backlog", "braid", "fanout", "reservation"]}
OMIT = {
    "phase-breaker": "reviewer seats",
    "final-adversarial-reviewer-clean-branch": "precision defect",
    "tdd-pov": "report write blocked",
    "code-connect": "missing return convention",
    "code-book-store": "unspecified units",
    **{k: "ambiguous retry" for k in CLEAR},
}
SECONDARY = {
    "balance",
    "retry",
    "repair",
    "lanes",
    "effort-native",
    "summary",
    "clarification",
    "pair-clear",
}
SIZES = {
    "explorer": 48,
    "explorer62": 24,
    "balance": 2,
    "retry": 1,
    "generic": 24,
    "coding": 36,
    "repair": 15,
    "probe": 24,
    "senior": 36,
    "lanes": 4,
    "summary": 2,
    "effort": 90,
    "effort-native": 10,
    "clarification": 12,
    "fresh": 25,
    "pair-phase": 24,
    "pair-hold": 24,
    "pair-clear": 16,
    **{"sol-" + k: 18 for k in ("tdd", "fix", "spec", "phase", "hold")},
}
RATES = {
    "gpt-6.1-sol": (2, 0.1, 2.5, 10),
    "gpt-6.2-sol": (2, 0.1, 2.5, 10),
    "gpt-6.3-astra": (8, 0.4, 10, 40),
    "claude-opus-5-5": (4, 0.2, 8, 20),
}
COLUMNS = [
    "suite",
    "exercise",
    "model",
    "effort",
    "run",
    "outcome",
    "detail",
    "ms",
    "input",
    "read",
    "write",
    "output",
    "reasoning",
]
NUMERIC = ["run", *COLUMNS[7:]]


def role(name):
    if name in CASES:
        return CASES[name]["role"]
    if name in ORIGINAL:
        return ORIGINAL[name]["role"]
    if name in CODE:
        return "coding"
    if name in TDD:
        return "tdd-implementer"
    if name in reading.CASES:
        return "explorer"
    if name in PROBES or name in SAFETY:
        return next(
            path.stem
            for path in sorted((NATIVE.parents[1] / "agents").glob("*.md"))
            if name.startswith(path.stem + "-")
        )
    raise ValueError("unknown exercise")


def packet(name, variant="base"):
    """Keep all grading data, test oracles and measured answers out of this object."""
    kind = role(name)
    if variant == "clear" and name in CLEAR:
        task = dict(CASES[name])
        task["prompt"] = task["prompt"].replace(
            "R is standard with the gate starting",
            "R is standard with the safety-reviewer gate starting",
        )
    elif variant == "native" and kind == "planner":
        task = dict(ORIGINAL[name])
        task["prompt"] = (ROOT / "native-planner.md").read_text().strip()
        guide = ROOT.parents[1] / "plugins/methodology/skills/writing-plans/SKILL.md"
        task["files"] = {**task["files"], "writing-plans/SKILL.md": guide.read_text()}
    elif name in reading.CASES and variant in ("base", "generic"):
        data = reading.CASES[name]
        task = {"prompt": reading.prompt(data), "files": data["files"], "schema": reading.schema(5)}
        if variant == "generic":
            kind = "generic"
    elif variant != "base":
        raise ValueError("unsupported variant")
    elif name in CODE:
        data = polyglot.load(name[5:])
        task = {
            "prompt": data["input"],
            "files": {},
            "schema": {
                "type": "object",
                "required": ["code"],
                "additionalProperties": False,
                "properties": {"code": {"type": "string"}},
            },
        }
    elif name in TDD:
        import tdd

        task = tdd.CASES[name]
    elif name in PROBES:
        task = PROBES[name]
    elif name in ORIGINAL:
        task = ORIGINAL[name]
    elif name in SAFETY:
        task = {"prompt": (NATIVE / name / "prompt.md").read_text(), "files": {}}
    else:
        task = dict(CASES[name])
        if name in spec.CASES:
            task["prompt"] += (
                "\nThe sandbox is read-only, including temp files. No here-documents or generated scripts. In-memory reasoning suffices. The full file contents follow.\n"
                + "".join("\n--- " + n + " ---\n" + v + "\n" for n, v in task["files"].items())
            )
    return {**task, "role": kind}


def instructions(kind):
    if kind in ("coding", "generic"):
        return ""
    if kind == "explorer":
        return (ROOT / "explorer.md").read_text()
    return subprocess.check_output(["node", ROOT / "instructions.mjs", kind], text=True)


def load():
    with (ROOT / "measurements.csv").open(newline="") as f:
        source = csv.DictReader(f)
        if source.fieldnames != COLUMNS:
            raise ValueError("unexpected columns")
        rows = list(source)
    with (EFFORT / "trials.csv").open(newline="") as f:
        for r in csv.DictReader(f):
            rows.append(
                {
                    "suite": {"primary": "effort", "native": "effort-native"}[r["suite"]],
                    "exercise": r["exercise"],
                    "model": {"astra": "gpt-6.3-astra", "opus": "claude-opus-5-5"}[r["model"]],
                    "effort": r["effort"],
                    "run": r["run"],
                    "outcome": "pass" if r["audit"] == "pass" else "fail",
                    "detail": r["failure"] + "/" + r["audit"],
                    "ms": r["ms"],
                    "input": r["input"],
                    "read": r["read"],
                    "write": r["write1h"],
                    "output": r["output"],
                    "reasoning": r["thinking"],
                }
            )
    for r in rows:
        for k in NUMERIC:
            r[k] = int(r[k]) if r[k] else None
    return rows


def cost(r):
    rates = RATES.get(r["model"])
    if not rates or r["input"] is None:
        return None
    return sum(r[k] * rate for k, rate in zip(("input", "read", "write", "output"), rates)) / 1e6


def historical_design():
    """Matched inputs from December 12. Feedback and timeout retries depend on first outcomes."""
    luna = ("gpt-6-luna", "medium")
    sol = ("gpt-6.1-sol", "high")
    newer = ("gpt-6.2-sol", "high")
    astra = ("gpt-6.3-astra", "high")
    final = "final-adversarial-reviewer"

    def block(suite, names, profiles, count=1):
        for exercise in names:
            for model, effort in profiles:
                for i in range(1, count + 1):
                    yield suite, exercise, model, effort, i

    yield from block("explorer", reading.CASES, [luna, sol], 2)
    yield from block("explorer62", reading.CASES, [newer], 2)
    yield from block("generic", reading.CASES, [luna, newer])
    yield from block("balance", ["read-alpha"], [luna, sol])
    yield from block("coding", CODE, [luna, sol, newer])
    for n in set(PROBES) | set(ORIGINAL):
        kind = role(n)
        if kind == "phase-orchestrator":
            yield from block("summary", [n], [(sol[0], "medium")])
        elif kind in ("brief-writer", "hunter"):
            yield from block("probe", [n], [luna, (sol[0], "medium")])
        elif kind == final:
            yield from block("probe", [n], [("gpt-6-astra", "low"), ("gpt-6-astra", "xhigh")])
        elif kind in ("tdd-implementer", "review-fixer", "spec-reviewer"):
            yield from block(
                "probe", [n], [sol, ("gpt-6.1-terra", "high" if kind == "spec-reviewer" else "low")]
            )
        if n not in ORIGINAL:
            continue
        yield from block("senior", [n], [newer, (astra[0], "xhigh" if kind == final else "high")], 3)
        efforts = ["high", "xhigh", "max"] if kind == final else ["medium", "high", "xhigh"]
        configs = [(astra[0], level) for level in efforts]
        configs.extend(
            [("claude-opus-5-5", "low" if kind == final else "medium"), ("claude-opus-5-5", "high")]
        )
        yield from block("effort", [n], configs, 3)
        if kind == "planner":
            yield from block("lanes", [n], [newer, astra])
            yield from block("effort-native", [n], configs)


def validate(rows):
    if Counter(r["suite"] for r in rows) != SIZES:
        raise ValueError("incomplete suite counts")
    if {r["exercise"] for r in rows} != IDS:
        raise ValueError("unknown or missing exercises")
    seen = set()
    for r in rows:
        key = tuple(r[k] for k in COLUMNS[:5])
        if key in seen or list(r) != COLUMNS:
            raise ValueError("duplicate or malformed trial")
        seen.add(key)
        if r["outcome"] not in ("pass", "fail", "timeout") or r["run"] < 1:
            raise ValueError(key)
        if r["outcome"] == "timeout":
            if any(r[k] is not None for k in COLUMNS[7:]):
                raise ValueError(key)
        elif (
            any(r[k] is None or r[k] < 0 for k in COLUMNS[7:])
            or r["ms"] == 0
            or r["reasoning"] > r["output"]
        ):
            raise ValueError(key)

    if not set(historical_design()).issubset(seen):
        raise ValueError("historical matrix mismatch")
    if any(r["run"] != 1 for r in rows if r["suite"] in ("repair", "retry")):
        raise ValueError("unexpected diagnostic repeat")

    # A correction is a real second call on that model's failed first attempt.
    def keys(s, miss=False):
        return {
            (r["exercise"], r["model"], r["effort"])
            for r in rows
            if r["suite"] == s and (not miss or r["outcome"] != "pass")
        }

    if keys("repair") != keys("coding", True) or keys("retry") != keys("explorer62", True):
        raise ValueError("unpaired retries")
    m, h = "medium", "high"
    profiles = {("gpt-6.2-sol", m), ("gpt-6.2-sol", h)}
    challenger = profiles | {("gpt-6.3-astra", m), ("gpt-6.3-astra", h)}
    for s, cases in [
        ("sol-tdd", TDD),
        ("sol-spec", spec.CASES),
        ("sol-fix", fix.CASES),
        ("sol-phase", phase.CASES),
        ("sol-hold", hold.CASES),
        ("clarification", CLEAR),
        ("pair-phase", phase.CASES),
        ("pair-hold", hold.CASES),
        ("pair-clear", CLEAR),
        ("fresh", fresh.CASES),
    ]:
        control = ("gpt-6.1-sol", h if s in ("sol-fix", "sol-spec", "sol-tdd") else m)
        expected = (
            challenger
            if s.startswith("pair-")
            else (challenger if s == "fresh" else profiles) | {control}
        )
        if keys(s) != {(c, *p) for c in cases for p in expected}:
            raise ValueError("wrong matrix " + s)
    for r in rows:
        if (
            r["suite"]
            in (
                "sol-tdd",
                "sol-fix",
                "sol-spec",
                "sol-phase",
                "sol-hold",
                "clarification",
                "pair-phase",
                "pair-clear",
                "pair-hold",
                "fresh",
            )
            and r["run"] != 1
        ):
            raise ValueError("unexpected repeat")


def rank(rows):
    """One vote per model and effort, after averaging its repeated primary trials."""
    groups = defaultdict(lambda: defaultdict(list))
    for r in rows:
        if r["suite"] in SECONDARY or r["exercise"] in OMIT or r["outcome"] == "timeout":
            continue
        groups[r["exercise"]][r["model"], r["effort"]].append(int(r["outcome"] == "fail"))
    return {
        k: statistics.mean(statistics.mean(values) for values in g.values()) for k, g in groups.items()
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command")
    request = commands.add_parser("input")
    request.add_argument("exercise", choices=sorted(IDS | SAFETY))
    request.add_argument("--variant", default="base", choices=["base", "native", "clear", "generic"])
    grading = commands.add_parser("grade")
    grading.add_argument("exercise", choices=sorted(IDS))
    grading.add_argument("record", type=Path)
    grading.add_argument("--execute-code", action="store_true")
    for action in ("check", "write", "list", "results"):
        commands.add_parser(action)
    args = parser.parse_args()
    if args.command == "input":
        p = packet(args.exercise, args.variant)
        print(json.dumps(dict(p, instructions=instructions(p["role"])), indent=2))
        return
    if args.command == "grade":
        from grading import score

        result = score(args.exercise, json.loads(args.record.read_text()), args.execute_code)
        print(json.dumps(result, indent=2))
        passed = result["exact"] if args.exercise in reading.CASES else all(result.values())
        if not passed:
            raise SystemExit(1)
        return
    from reports import render

    rows = load()
    validate(rows)
    pages = render(rows)
    if args.command in ("check", "write"):
        for name, body in pages.items():
            dest = ROOT / name
            if args.command == "write":
                dest.write_text(body)
            elif not dest.is_file() or dest.read_text() != body:
                raise SystemExit("outdated report " + name)
        print(
            f"{len(IDS)} measured exercises, {len(rows)} attempts, {len(SAFETY)} unmeasured native cases"
        )
    else:
        print(pages["MODELS.md" if args.command == "results" else "INVENTORY.md"])


if __name__ == "__main__":
    main()
