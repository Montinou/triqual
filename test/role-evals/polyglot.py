"""Aider Python exercises. Only immutable upstream tests decide whether a solution passes."""

import ast
import json
import os
import subprocess
from pathlib import Path

REV = "7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f"
tasks = (
    "book-store",
    "bowling",
    "connect",
    "forth",
    "go-counting",
    "poker",
    "react",
    "sgf-parsing",
    "tree-building",
    "two-bucket",
    "wordy",
    "zipper",
)
COUNTS = {
    "book-store": 20,
    "bowling": 31,
    "connect": 10,
    "forth": 54,
    "go-counting": 11,
    "poker": 37,
    "react": 14,
    "sgf-parsing": 23,
    "tree-building": 13,
    "two-bucket": 9,
    "wordy": 25,
    "zipper": 14,
}


def load(name):
    if name not in tasks:
        raise ValueError(name)
    repo = Path(os.environ["POLYGLOT"]).resolve()
    base = "python/exercises/practice/" + name + "/"

    def read(f):
        return subprocess.check_output(["git", "-C", repo, "show", REV + ":" + base + f], text=True)

    files = json.loads(read(".meta/config.json"))["files"]
    (src,) = files["solution"]
    (test,) = files["test"]
    (example,) = files["example"]
    names = subprocess.check_output(
        ["git", "-C", repo, "ls-tree", "--name-only", REV + ":" + base + ".docs"], text=True
    ).splitlines()
    docs = "\n".join(
        read(".docs/" + n)
        for n in ["introduction.md", "instructions.md", "instructions.append.md"]
        if n in names
    )
    stub = read(src)
    exports = [
        a.name
        for node in ast.walk(ast.parse(read(test)))
        if isinstance(node, ast.ImportFrom) and node.module == src[:-3]
        for a in node.names
    ]
    if not exports:
        raise ValueError("Cannot determine public interface for " + name)
    msg = f"""Complete the Python 3.14 implementation in {src}. Use the standard library only. Preserve these required exports and their interfaces: {", ".join(exports)}. The provided instructions and starter code are all the input. Do not use tools, network, files, or external resources. Return the entire replacement source as the code field. No markdown or tests.

{docs}

Starter file {src}
{stub}"""
    return {
        "name": name,
        "src": src,
        "test": test,
        "tests": read(test),
        "stub": stub,
        "example": read(example),
        "input": msg,
    }


def tdd_inputs():
    directory = Path(os.environ["POLYGLOT"]).resolve()
    rev = REV

    def git(*args):
        return subprocess.check_output(["git", "-C", directory, *args], text=True)

    out = {}
    for name in ("pov", "grep", "dominoes", "variable-length-quantity", "rest-api", "paasio"):
        base = "python/exercises/practice/" + name + "/"
        paths = git("ls-tree", "--name-only", "-r", rev, "--", base).splitlines()
        src = name.replace("-", "_")
        out[name] = {
            p[len(base) :]: git("show", rev + ":" + p)
            for p in paths
            if p[len(base) :]
            in (
                src + ".py",
                src + "_test.py",
                ".meta/example.py",
                "test_utils.py",
                ".docs/instructions.md",
                ".docs/instructions.append.md",
            )
        }
    return out
