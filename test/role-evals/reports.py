"""Generate deterministic Markdown pages from anonymized measurements."""

from collections import Counter, defaultdict
from statistics import median

from catalog import IDS, OMIT, SAFETY, SECONDARY, cost, rank, role

NAMES = {
    "gpt-6.1-sol": "Sol 6.1",
    "gpt-6.2-sol": "Sol 6.2",
    "gpt-6.3-astra": "Astra 6.3",
    "claude-opus-5-5": "Opus 5.5",
    "gpt-6.1-terra": "Terra 6.1",
    "gpt-6-astra": "Astra 6",
    "gpt-6-luna": "Luna 6",
}


def name(r):
    return NAMES.get(r["model"], r["model"]) + " " + r["effort"]


def groupby(rows, key):
    groups = defaultdict(list)
    for r in rows:
        groups[key(r)].append(r)
    return sorted(groups.items())


def passed(rows):
    return f"{sum(r['outcome'] == 'pass' for r in rows)}/{len(rows)}"


def metrics(rows):
    prices = [cost(r) for r in rows]
    price = "—" if None in prices else f"{sum(prices):.4f}"
    times = [r["ms"] for r in rows if r["ms"] is not None]
    counts = [
        f"{sum(r[k] for r in rows):,}" if all(r[k] is not None for r in rows) else "—"
        for k in ("input", "read", "write", "output", "reasoning")
    ]
    return [passed(rows), f"{median(times) / 1000:.2f}" if times else "—", *counts, price]


def line(cells):
    return "| " + " | ".join(str(c) for c in cells) + " |"


def render(rows):
    by_case = dict(groupby(rows, lambda r: r["exercise"]))
    scores = rank(rows)
    ranks = {s: i + 1 for i, s in enumerate(sorted(set(scores.values()), reverse=True))}
    order = sorted(IDS, key=lambda n: (-scores.get(n, -1), n))
    count = Counter(r["suite"] for r in rows)
    index = [
        "# Usage and observed difficulty",
        "",
        "[Study guide](README.md) · [Results by model](MODELS.md) · [Attempt data](measurements.csv) · [Prior effort data](../role-effort/trials.csv)",
        "",
        f"{len(IDS)} measured exercises, {len(rows)} attempts, {len(scores)} ranked exercises. The last {len(SAFETY)} native cases have no measured runs. A wording change or a second attempt stays on its original exercise.",
        "",
        "Difficulty is the mean failure rate across tested model and effort pairs. Average repeats within each pair first. Ties share a rank. A zero indicates a ceiling on the observed sample. Different mixes of models and task contracts limit cross-role comparisons. See the [method](README.md#difficulty) for exclusions. Usage includes all attempts, even when excluded from ranking.",
        "",
        "| Rank | Failure | Exercise | Role | Uses | Study and calls |",
        "| ---: | ---: | --- | --- | ---: | --- |",
    ]
    for n in order:
        group = by_case[n]
        uses = ", ".join(f"{k} ×{v}" for k, v in sorted(Counter(r["suite"] for r in group).items()))
        ranktext, rate = (
            (ranks[scores[n]], f"{scores[n]:.1%}")
            if n in scores
            else ("—", OMIT.get(n, "summary only"))
        )
        index.append(line([ranktext, rate, f"[{n}](MODELS.md#{n})", role(n), len(group), uses]))
    for n in sorted(SAFETY):
        index.append(
            line(
                [
                    "—",
                    "unmeasured",
                    f"[{n}](../../plugins/roles/evals/cases/{n}/)",
                    role(n),
                    0,
                    "native only",
                ]
            )
        )
    index.extend(["", "## Study totals", "", "| Study | Calls | Ranking |", "| --- | ---: | --- |"])
    for s, number in sorted(count.items()):
        index.append(
            line([s, number, "supplement" if s in SECONDARY else "eligible subject to exclusions"])
        )
    report = [
        "# Results by model and effort",
        "",
        "[Study guide](README.md) · [Exercise inventory](INVENTORY.md) · [First study](../role-effort/README.md) · [Implementation test strength](mutation-checks.csv)",
        "",
        "Each row belongs to one study, model and effort. Passing requires all applicable checks. The earlier effort comparison uses its audited outcome. The raw columns preserve both scores. Times are medians over measured durations. Tokens and estimated USD cover the whole row. Reasoning is part of output. A dash means an incomplete measurement or unavailable rate. **Compare only matching scenarios.**",
        "",
        "| Study | Configuration | Passes | Seconds | New input | Read | Write | Output | Reasoning | USD |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for (s, m), rs in groupby(rows, lambda r: (r["suite"], name(r))):
        report.append(line([s, m, *metrics(rs)]))
    report.extend(
        [
            "",
            "## Individual exercises",
            "",
            "Labels identify the exact study and configuration. Fractions count complete passes. A failed check appears in parentheses. The two CSV files preserve the measurements behind these totals.",
        ]
    )
    for n in order:
        report.extend(["", "### " + n, ""])
        for s, rs in groupby(by_case[n], lambda r: r["suite"]):
            models = []
            for m, group in groupby(rs, name):
                misses = sorted(
                    {
                        r["outcome"] if s in ("coding", "repair") else (r["detail"] or r["outcome"])
                        for r in group
                        if r["outcome"] != "pass"
                    }
                )
                models.append(
                    f"{m} {passed(group)}" + (" (" + ", ".join(misses) + ")" if misses else "")
                )
            report.append(f"- **{s}** · " + " · ".join(models))
    return {"INVENTORY.md": "\n".join(index) + "\n", "MODELS.md": "\n".join(report) + "\n"}
