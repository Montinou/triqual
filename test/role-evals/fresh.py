"""New unambiguous schedules. Reuse the existing validated event model."""

import hold

TABLES = {
    "convoy": (
        21,
        True,
        "-/a/53/H/Y -/b/2/R/3 -/c/2/Q/X -/d/3/E/0 2/ce/2/R/X 4/ef/1/H/Y 35/bg/3/E/0 67/d/2/S/1",
    ),
    "checkpoint": (
        22,
        False,
        "-/a/53/E/0 -/b/3/H/X 2/cd/2/R/3 -/de/2/S/Y -/f/5/E/0 5/c/3/Q/2 3/g/1/L/X 46/b/1/R/Y",
    ),
    "drain": (
        23,
        True,
        "-/a/53/R/X -/b/3/Q/Y -/c/5/H/2 -/d/1/R/3 -/e/2/E/0 24/bg/1/L/X 3/g/2/Q/Y 56/c/3/S/3",
    ),
    "ownership": (
        24,
        False,
        "-/a/53/H/1 -/b/2/E/0 2/cd/4/Q/1 -/df/3/R/X -/e/2/S/3 5/f/2/E/0 36/b/2/R/Y 4/cg/2/Q/X",
    ),
    "resume": (
        25,
        True,
        "-/a/53/Q/2 -/b/3/R/X -/c/3/E/0 3/d/3/H/Y 2/e/1/R/3 5/f/2/S/X 4/eg/1/L/1 6/b/1/E/0",
    ),
}
COUNTS = (
    "For each nonempty task start the following number of (safety-reviewer, spec-reviewer) calls. "
    "L uses (1,0), S and H each use (1,1), Q uses (1,1) after an escalation and R uses (2,1) including the safety retry. E uses (0,0). "
    "These counts include every reviewer launch. No landing incident triggers another review."
)
DATA = {
    "fresh-" + name: hold.build(name, phase, blocked, False, table, COUNTS)
    for name, (phase, blocked, table) in TABLES.items()
}
CASES = {s: v[0] for s, v in DATA.items()}
INPUTS = {s: v[1] for s, v in DATA.items()}
GOLD = {s: v[2] for s, v in DATA.items()}


def grade(slug, row):
    return hold.grade(slug, row, INPUTS, GOLD)
