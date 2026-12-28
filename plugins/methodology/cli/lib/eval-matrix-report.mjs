// The report of the model x effort matrix for one role: one row per role hash, model and effort with the pass rate over the
// cases (clustered by case), the cost and time figures, the stops, the saturated cases and the finalists that run 1 picks.
// Where coverage is uneven, a unit with no result is left out of the count and never counted as failed. Pure: the rows, errors
// and cases are given. Groups by the row's model and effort, never by modelsSeen. node: built-ins only.
import { quantile, wilson } from './eval-stats.mjs';
import { withoutUnfair } from './eval-matrix-cases.mjs';

// The effort levels, lowest first.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// The two-sided 95% value of the standard normal.
const Z95 = 1.959963984540054;

const bare = (role) => String(role ?? '').replace(/^roles:/, '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
// The finite figures of a list, ascending: a null figure (a timeout's cost) is skipped, not counted as zero.
const sortedFinite = (values) => values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
const median = (values) => quantile(sortedFinite(values), 0.5);
const p90 = (values) => quantile(sortedFinite(values), 0.9);
const keyOf = (r) => JSON.stringify([r.roleHash, r.model, r.effort]);
const nameOf = (g) => `${g.model}/${g.effort}@${g.roleHash}`;
const passed = (r) => r.outcome === 'pass';
// An agent that stopped to ask instead of finishing, and did not pass anyway. Rows written before the status key have none.
const stopped = (r) => (r.status === 'BLOCKED' || r.status === 'NEEDS_CONTEXT') && !passed(r);
const caseSet = (rs) => new Set(rs.map((r) => r.case));
// The case ids every set of a non-empty list holds.
const shared = (sets) => sets.reduce((all, set) => new Set([...all].filter((id) => set.has(id))));

// The role hash whose latest row is the newest (the first one wins a tie).
function newestHash(rows) {
  let best = null;
  let bestAt = -Infinity;
  for (const r of rows) {
    const t = Date.parse(r.at);
    const at = Number.isNaN(t) ? -Infinity : t;
    if (best === null || at > bestAt) { best = r.roleHash; bestAt = at; }
  }
  return best;
}

// Per model, the lowest effort whose run-1 pass count is within one case of the model's best, over the run-1 cases every effort
// of that model ran; then, for the model with the most passes over the cases all models share, the effort above its finalist
// when that model ran it. Among models tied for the most, one that has such an effort.
function finalistsOf(rows, hash) {
  const byModel = new Map();
  for (const r of rows) {
    if (r.roleHash !== hash || r.run !== 1 || !EFFORTS.includes(r.effort)) continue;
    if (!byModel.has(r.model)) byModel.set(r.model, new Map());
    const byEffort = byModel.get(r.model);
    if (!byEffort.has(r.effort)) byEffort.set(r.effort, []);
    byEffort.get(r.effort).push(r);
  }
  if (byModel.size === 0) return [];
  const passes = (rs, ids) => rs.filter((r) => passed(r) && ids.has(r.case)).length;
  const models = [...byModel.keys()].sort().map((model) => {
    const efforts = [...byModel.get(model)].sort((a, b) => EFFORTS.indexOf(a[0]) - EFFORTS.indexOf(b[0]));
    const ids = shared(efforts.map(([, rs]) => caseSet(rs)));
    const counts = efforts.map(([, rs]) => passes(rs, ids));
    const at = counts.findIndex((count) => count >= Math.max(...counts) - 1);
    return { model, efforts, ids, counts, at };
  });
  const all = shared(models.map((m) => m.ids));
  for (const m of models) m.top = Math.max(...m.efforts.map(([, rs]) => passes(rs, all)));
  const pick = (m, at) => ({ roleHash: hash, model: m.model, effort: m.efforts[at][0], passes: m.counts[at] });
  const out = models.map((m) => pick(m, m.at));
  const top = Math.max(...models.map((m) => m.top));
  const tied = models.filter((m) => m.top === top);
  const strongest = tied.find((m) => m.at + 1 < m.efforts.length);
  if (strongest !== undefined) out.push(pick(strongest, strongest.at + 1));
  return out;
}

// The note that names each combination of the role hash whose run-1 results miss a case another one has, or null.
function coverageNote(groups, hash) {
  const mine = groups.filter((g) => g.roleHash === hash);
  const ran = mine.map((g) => caseSet(g.rows.filter((r) => r.run === 1)));
  const total = new Set(ran.flatMap((ids) => [...ids])).size;
  const short = mine.flatMap((g, i) => (ran[i].size < total ? [`${nameOf(g)} (${ran[i].size} of ${total})`] : []));
  if (short.length === 0) return null;
  return `Run 1 coverage is incomplete (cases with a result): ${short.join(', ')}. Finalists are compared only on shared cases.`;
}

// Per case with a stop, [stops, rows] over every combination, ids sorted.
function stopsByCaseOf(rows) {
  const out = [];
  for (const id of [...caseSet(rows)].sort()) {
    const mine = rows.filter((r) => r.case === id);
    const stops = mine.filter(stopped).length;
    if (stops > 0) out.push([id, [stops, mine.length]]);
  }
  return Object.fromEntries(out);
}

// The notes about the label and status the rows were written with: the cases of the store whose label is no longer a row's,
// and the count of the rows that carry no status.
function stampNotes(rows, cases) {
  const labels = new Map(cases.map((c) => [c.id, typeof c.fair === 'boolean' ? c.fair : null]));
  const changed = caseSet(rows.filter((r) => Object.hasOwn(r, 'fair') && labels.has(r.case) && r.fair !== labels.get(r.case)));
  const unstamped = rows.filter((r) => !Object.hasOwn(r, 'status')).length;
  const notes = [];
  if (changed.size > 0) {
    notes.push(`Label changed after the run for case(s) ${[...changed].sort().join(', ')}: their rows were written under another label.`);
  }
  if (unstamped > 0) {
    notes.push(`${unstamped} row(s) were written before rows carried a status and a label: their stops and label changes are not shown.`);
  }
  return notes;
}

// One row of the table for one combination; with no result rows its rates and figures are null.
function rowOf(group, goldOf) {
  const byCase = new Map();
  for (const r of group.rows) {
    if (!byCase.has(r.case)) byCase.set(r.case, []);
    byCase.get(r.case).push(r);
  }
  const rates = new Map([...byCase].map(([id, rs]) => [id, rs.filter((r) => r.outcome === 'pass').length / rs.length]));
  const values = [...rates.values()];
  const all = group.rows;
  let read = 0;
  let input = 0;
  for (const r of all) {
    if (r.usage === null || typeof r.usage !== 'object') continue;
    read += num(r.usage.cache_read_input_tokens);
    input += num(r.usage.input_tokens) + num(r.usage.cache_read_input_tokens) + num(r.usage.cache_creation_input_tokens);
  }
  const byGold = new Map();
  for (const [id, rate] of rates) {
    const gold = goldOf(id);
    if (!byGold.has(gold)) byGold.set(gold, []);
    byGold.get(gold).push(rate);
  }
  return {
    roleHash: group.roleHash,
    model: group.model,
    effort: group.effort,
    cases: byCase.size,
    passRate: values.length > 0 ? mean(values) : null,
    ci: values.length > 0 ? wilson(values.reduce((sum, v) => sum + v, 0), values.length, Z95) : null,
    allRunsShare: values.length > 0 ? values.filter((v) => v === 1).length / values.length : null,
    medianUsd: median(all.map((r) => r.usd)),
    medianSeconds: median(all.map((r) => r.seconds)),
    p90Seconds: p90(all.map((r) => r.seconds)),
    cacheReadShare: input > 0 ? read / input : null,
    timeouts: all.filter((r) => r.outcome === 'timeout').length,
    budgets: all.filter((r) => r.outcome === 'budget').length,
    refusals: all.filter((r) => r.outcome === 'refusal').length,
    errors: group.errors,
    stops: all.filter(stopped).length,
    byGoldModel: Object.fromEntries([...byGold].map(([gold, vs]) => [gold, mean(vs)])),
  };
}

export function matrixReport({ rows, errors, cases, role }) {
  const all = rows.filter((r) => bare(r.role) === role);
  const { kept: [mine, failures], note: unfair } = withoutUnfair(cases, all, errors.filter((e) => bare(e.role) === role));
  // A result whose model check failed did not run the arm's model: it is an error of its combination, not a result.
  const valid = mine.filter((r) => r.modelOk !== false);
  const kase = new Map(cases.map((c) => [c.id, c]));
  const goldOf = (id) => kase.get(id)?.goldModel ?? 'unknown';

  const groups = new Map();
  const groupOf = (r) => {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, { roleHash: r.roleHash, model: r.model, effort: r.effort, rows: [], errors: 0 });
    return groups.get(k);
  };
  for (const r of valid) groupOf(r).rows.push(r);
  for (const r of [...failures, ...mine.filter((r) => r.modelOk === false)]) {
    groupOf(r).errors += 1;
  }
  const sorted = [...groups.values()]
    .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort)));

  // The noise floor is that of the combination with the fewest units; it is named when another one has more.
  const measured = sorted.filter((g) => g.rows.length > 0);
  const units = measured.map((g) => new Set(g.rows.map((r) => JSON.stringify([r.case, r.run]))).size);
  const fewest = Math.min(...units);
  const noiseFloor = measured.length > 0 ? 1 / Math.sqrt(fewest) : null;
  const noiseFloorOf = units.some((n) => n > fewest) ? nameOf(measured[units.indexOf(fewest)]) : null;

  // A case is saturated when every combination that ran it passed it in every run; their counts are given when one is partial.
  const ranBy = [];
  for (const id of [...caseSet(valid)].sort()) {
    const ran = measured.map((g) => g.rows.filter((r) => r.case === id)).filter((rs) => rs.length > 0);
    if (ran.every((rs) => rs.every(passed))) ranBy.push([id, ran.length]);
  }
  const partial = ranBy.some(([, n]) => n < measured.length);

  const hash = newestHash(valid);
  const notes = ['The finalists are picked from run 1 of the newest role hash: run 1 picks candidates and does not rank them.'];
  const coverage = coverageNote(sorted, hash);
  if (coverage !== null) notes.push(coverage);
  if (unfair !== null) notes.push(unfair);
  if (role === 'complex-implementer') {
    notes.push('complex-implementer is scored on the tdd-implementer cases, which are easier than its real dispatches, so its pass rates read high.');
  }
  notes.push(...stampNotes(all, cases));
  return {
    rows: sorted.map((g) => rowOf(g, goldOf)),
    noiseFloor,
    ...(noiseFloorOf !== null && { noiseFloorOf }),
    saturated: ranBy.map(([id]) => id),
    ...(partial && { saturatedBy: Object.fromEntries(ranBy) }),
    finalists: finalistsOf(valid, hash),
    stopsByCase: stopsByCaseOf(valid),
    notes,
  };
}
