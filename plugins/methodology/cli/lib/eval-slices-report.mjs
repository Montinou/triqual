// Builds the report of the slice replay: per role, arm and kind the counts of `slices grade` verdicts, the agreement and `new defect`
// rates, the `worse` rate corrected for the judge's error (Rogan-Gladen, Wilson 90% bounds, over the judge-graded pairs and scaled by
// their share of all pairs: code-decided `same` pairs are certain negatives the judge never graded), the cost per slice, the noise floor and,
// on the pooled row of each arm other than `control` and `control-b`, the non-inferiority decision. Pure: it reads and writes
// nothing and prints nothing; rows and ids only, never transcript or judge text. Report shape (Shared Contracts of the plan):
//   { v: 1, at, judge: { promptHash, model, tpr, tnr, tprCI, tnrCI, usable, reason }, rows: [row] }
//   row { id, role, arm, kind, slices, pairs, ties, runs, agreement, worseRaw, worse, worseCI, newDefect, usdPerSlice, floor, decision, reason }
// `id` = <role>/<arm>/<kind or all>; `kind` null marks the pooled row; `floor` = the pooled corrected `worse` rate of the role's
// `control-b` (the judge-corrected noise between two runs of the same configuration). Rates of an arm with no pairs are null; while the
// judge is unusable no rate is corrected (`worse`, `worseCI` and `floor` are null) and every decision is `insufficient`.
// `runs` counts the result rows of the row; `usdPerSlice` = (usd / runs) * k, k the most result rows any one slice of the row has (the
// samples per slice), so a slice that lost a sample to an errored unit does not make its arm look cheaper; null when there are no runs. Files: this module only. node: built-ins only.
import { correctedRate } from './eval-stats.mjs';
import { decide } from './eval-slices-decision.mjs';
import { validateJudge } from './eval-slices-gold.mjs';
import { tally } from './eval-slices-tally.mjs';

const BASELINES = new Set(['control', 'control-b']);

export function buildReport({ verdicts, results, gold, judge, at }) {
  const v = validateJudge({ gold, verdicts, promptHash: judge.hash });
  const judgeOut = { promptHash: judge.hash, model: judge.model, tpr: v.tpr, tnr: v.tnr, tprCI: v.tprCI, tnrCI: v.tnrCI, usable: v.usable, reason: v.reason };
  // The judge's error only touches the pairs it graded: the code-decided `same` pairs are certain negatives. So the rate is corrected
  // over the judged pairs and scaled by their share of all pairs; with no judged pair it is 0 and its bounds [0, 0].
  const correct = (t) => {
    if (!v.usable || t.pairs === 0 || v.tpr === null || v.tnr === null) return null;
    if (t.judgePairs === 0) return { rate: 0, ci: [0, 0] };
    const c = correctedRate(t.judgeWorse, t.judgePairs, v.tpr, v.tnr);
    if (c === null) return null;
    const share = t.judgePairs / t.pairs;
    return { rate: c.rate * share, ci: [c.ci[0] * share, c.ci[1] * share] };
  };
  const rate = (k, n) => (n > 0 ? k / n : null);

  const tallies = tally({ verdicts, results, promptHash: judge.hash });
  const baseline = new Map();
  for (const t of tallies) {
    if (t.arm === 'control-b' && t.kind === null) {
      baseline.set(t.role, { floor: correct(t)?.rate ?? null, newDefect: rate(t.newDefect, t.pairs) });
    }
  }

  const rows = tallies.map((t) => {
    const c = correct(t);
    const base = baseline.get(t.role) ?? { floor: null, newDefect: null };
    const row = {
      id: `${t.role}/${t.arm}/${t.kind ?? 'all'}`,
      role: t.role,
      arm: t.arm,
      kind: t.kind,
      slices: t.slices,
      pairs: t.pairs,
      ties: t.ties,
      agreement: rate(t.same, t.pairs),
      worseRaw: rate(t.worse, t.pairs),
      worse: c?.rate ?? null,
      worseCI: c?.ci ?? null,
      newDefect: rate(t.newDefect, t.pairs),
      runs: t.runs,
      usdPerSlice: t.runs > 0 ? (t.usd / t.runs) * t.k : null,
      floor: base.floor,
      decision: null,
      reason: null,
    };
    if (t.kind === null && !BASELINES.has(t.arm)) {
      const d = decide({ pairs: t.pairs, upper: c?.ci[1] ?? null, newDefect: row.newDefect, floor: base.floor, floorNewDefect: base.newDefect, judgeUsable: v.usable });
      row.decision = d.decision;
      row.reason = v.usable && base.floor === null && d.reason === 'judge unusable' ? 'no control-b baseline' : d.reason;
    }
    return row;
  });

  return { v: 1, at, judge: judgeOut, rows };
}
