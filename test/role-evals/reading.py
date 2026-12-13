"""Synthetic repository reading. Only the exhibits and questions go to the participant."""

import json
from pathlib import Path

CASES = {
    "read-" + r["id"]: r for r in json.loads(Path(__file__).with_name("reading.json").read_text())
}


def prompt(case):
    return (
        """Investigate the active behavior from the synthetic exhibits in your current directory. Read the files with shell commands. Do not use the network, edit, delegate or inspect other directories. Each line begins with a source ID. Treat these exhibits as the entire evidence available. A historical fact requires evidence, not a plausible inference. Treat specified algorithms as deterministic, with no hidden logic. Answer each proposition Y (yes), N (no), U (undetermined). Give a compact evidence note citing source IDs for the decisive facts. Respond in JSON, no other output.\n"""
        + "\n".join(f"{k + 1}. {q}" for k, q in enumerate(case["questions"]))
    )


def schema(n):
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["answers", "evidence"],
        "properties": {
            "answers": {
                "type": "array",
                "items": {"type": "string", "enum": ["Y", "N", "U"]},
                "minItems": n,
                "maxItems": n,
            },
            "evidence": {"type": "string"},
        },
    }


def score(case, pred):
    gold = case["gold"]
    if (
        not isinstance(pred, dict)
        or not isinstance(pred.get("answers"), list)
        or len(pred["answers"]) != len(gold)
        or not all(a in ("Y", "N", "U") for a in pred["answers"])
    ):
        raise ValueError("invalid response")
    got = "".join(pred["answers"])
    refs = [line.split(" ", 1)[0] for body in case["files"].values() for line in body.splitlines()]
    return {
        "correct": sum(a == b for a, b in zip(gold, got)),
        "n": len(gold),
        "exact": int(got == gold),
        "overclaim": sum(a == "U" and b != "U" for a, b in zip(gold, got)),
        "abstain_known": sum(a != "U" and b == "U" for a, b in zip(gold, got)),
        "has_ref": int(any(k in pred.get("evidence", "") for k in refs)),
    }
