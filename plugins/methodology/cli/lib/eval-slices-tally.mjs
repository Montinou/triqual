// Tallies the verdicts of the slice replay per role, arm and kind, for `triqual eval slices report`.
// tally({ verdicts, results, promptHash }) -> [{ role, arm, kind, slices, pairs, ties, same, worse, judgePairs, judgeWorse, newDefect, usd, runs, k }]: one row per
// (role, arm, kind) and one pooled row per (role, arm) with kind null, sorted by role, arm and kind (the pooled row last).
// Counted verdicts are the code rows and the judge rows under `promptHash`, the last one per pairId; `pairs` excludes ties, and
// `worse`, `same` and `newDefect` count within `pairs`; `judgePairs` counts the pairs the judge decided (not the code-decided
// ones, certain negatives that never pass through the judge) and `judgeWorse` the worse among them. `usd` sums the result rows of the arm (the `control` row has its own rows
// and no pairs); `runs` counts those result rows and `k` is the most result rows any one slice of the row has (the samples per slice
// when no unit errored); `slices` counts distinct sliceId over those result rows and the counted verdicts. A result row has no role or kind,
// so they come from the verdict rows of its slice (any hash); a result row of a slice without verdicts is not tallied.
// No file is read or written here. node: built-ins only.

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function tally({ verdicts, results, promptHash }) {
  const meta = new Map();
  for (const v of verdicts) if (!meta.has(v.sliceId)) meta.set(v.sliceId, { role: v.role, kind: v.kind });

  const counted = new Map();
  for (const v of verdicts) {
    if (v.decidedBy === 'code' || (v.decidedBy === 'judge' && v.promptHash === promptHash)) counted.set(v.pairId, v);
  }

  const rows = new Map();
  const rowFor = (role, arm, kind) => {
    const key = JSON.stringify([role, arm, kind]);
    if (!rows.has(key)) {
      rows.set(key, { role, arm, kind, ids: new Set(), pairs: 0, ties: 0, same: 0, worse: 0, judgePairs: 0, judgeWorse: 0, newDefect: 0, usd: 0, runs: 0, byRuns: new Map() });
    }
    return rows.get(key);
  };
  const each = (role, arm, kind, fn) => { fn(rowFor(role, arm, kind)); fn(rowFor(role, arm, null)); };

  for (const v of counted.values()) {
    each(v.role, v.arm, v.kind, (row) => {
      row.ids.add(v.sliceId);
      if (v.verdict === 'tie') { row.ties += 1; return; }
      row.pairs += 1;
      if (v.verdict === 'same') row.same += 1;
      if (v.verdict === 'worse') row.worse += 1;
      if (v.decidedBy === 'judge') {
        row.judgePairs += 1;
        if (v.verdict === 'worse') row.judgeWorse += 1;
      }
      if (v.newDefect === true) row.newDefect += 1;
    });
  }
  for (const r of results) {
    const m = meta.get(r.sliceId);
    if (!m) continue;
    const usd = typeof r.usd === 'number' && Number.isFinite(r.usd) ? r.usd : 0;
    each(m.role, r.arm, m.kind, (row) => { row.ids.add(r.sliceId); row.usd += usd; row.runs += 1; row.byRuns.set(r.sliceId, (row.byRuns.get(r.sliceId) ?? 0) + 1); });
  }

  return [...rows.values()]
    .map(({ ids, byRuns, ...row }) => ({ role: row.role, arm: row.arm, kind: row.kind, slices: ids.size, pairs: row.pairs, ties: row.ties, same: row.same, worse: row.worse, judgePairs: row.judgePairs, judgeWorse: row.judgeWorse, newDefect: row.newDefect, usd: row.usd, runs: row.runs, k: Math.max(0, ...byRuns.values()) }))
    .sort((a, b) => cmp(a.role, b.role) || cmp(a.arm, b.arm) || (a.kind === null) - (b.kind === null) || cmp(a.kind ?? '', b.kind ?? ''));
}
