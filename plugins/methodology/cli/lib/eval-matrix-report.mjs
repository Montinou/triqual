// The report of the model x effort matrix for one role: one row per role hash, model and effort with the pass rate over the
// cases (clustered by case), the cost and time figures, the saturated cases and the finalists that run 1 picks. Pure: the
// rows, errors and cases are given. Groups by the row's model and effort, never by modelsSeen. node: built-ins only.
import { quantile } from './eval-stats.mjs';
import { bootstrapMean } from './eval-matrix-stats.mjs';

// The effort levels, lowest first.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const bare = (role) => String(role ?? '').replace(/^roles:/, '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
// The finite figures of a list, ascending: a null figure (a timeout's cost) is skipped, not counted as zero.
const sortedFinite = (values) => values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
const median = (values) => quantile(sortedFinite(values), 0.5);
const p90 = (values) => quantile(sortedFinite(values), 0.9);
const keyOf = (r) => JSON.stringify([r.roleHash, r.model, r.effort]);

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

// Per model, the lowest effort whose run-1 pass count is within one case of the model's best; then, for the model with the
// highest best, the effort above its finalist when that model ran it.
function finalistsOf(rows) {
  const hash = newestHash(rows);
  if (hash === null) return [];
  const passes = new Map();
  for (const r of rows) {
    if (r.roleHash !== hash || r.run !== 1 || !EFFORTS.includes(r.effort)) continue;
    if (!passes.has(r.model)) passes.set(r.model, new Map());
    const byEffort = passes.get(r.model);
    byEffort.set(r.effort, (byEffort.get(r.effort) ?? 0) + (r.outcome === 'pass' ? 1 : 0));
  }
  const models = [...passes.keys()].sort().map((model) => {
    const efforts = [...passes.get(model)].sort((a, b) => EFFORTS.indexOf(a[0]) - EFFORTS.indexOf(b[0]));
    const top = Math.max(...efforts.map(([, count]) => count));
    const at = efforts.findIndex(([, count]) => count >= top - 1);
    return { model, efforts, top, at };
  });
  const out = models.map((m) => ({ roleHash: hash, model: m.model, effort: m.efforts[m.at][0], passes: m.efforts[m.at][1] }));
  const strongest = models.reduce((best, m) => (best === null || m.top > best.top ? m : best), null);
  if (strongest !== null && strongest.at + 1 < strongest.efforts.length) {
    const [effort, count] = strongest.efforts[strongest.at + 1];
    out.push({ roleHash: hash, model: strongest.model, effort, passes: count });
  }
  return out;
}

// One row of the table for the result rows of one combination; `errors` is its count of error rows.
function rowOf(group, errors, goldOf) {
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
    passRate: mean(values),
    ci: bootstrapMean(values),
    allRunsShare: values.filter((v) => v === 1).length / values.length,
    medianUsd: median(all.map((r) => r.usd)),
    medianSeconds: median(all.map((r) => r.seconds)),
    p90Seconds: p90(all.map((r) => r.seconds)),
    cacheReadShare: input > 0 ? read / input : null,
    timeouts: all.filter((r) => r.outcome === 'timeout').length,
    refusals: all.filter((r) => r.outcome === 'refusal').length,
    errors,
    byGoldModel: Object.fromEntries([...byGold].map(([gold, vs]) => [gold, mean(vs)])),
  };
}

export function matrixReport({ rows, errors, cases, role }) {
  const mine = rows.filter((r) => bare(r.role) === role);
  // A result whose model check failed did not run the arm's model: it is an error of its combination, not a result.
  const valid = mine.filter((r) => r.modelOk !== false);
  const errorCount = new Map();
  for (const r of [...errors.filter((e) => bare(e.role) === role), ...mine.filter((r) => r.modelOk === false)]) {
    errorCount.set(keyOf(r), (errorCount.get(keyOf(r)) ?? 0) + 1);
  }
  const kase = new Map(cases.map((c) => [c.id, c]));
  const goldOf = (id) => kase.get(id)?.goldModel ?? 'unknown';

  const groups = new Map();
  for (const r of valid) {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, { roleHash: r.roleHash, model: r.model, effort: r.effort, rows: [] });
    groups.get(k).rows.push(r);
  }
  const table = [...groups.entries()]
    .map(([k, g]) => rowOf(g, errorCount.get(k) ?? 0, goldOf))
    .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort)));

  const caseIds = new Set(valid.map((r) => r.case));
  const runs = new Set(valid.map((r) => r.run));
  const noiseFloor = caseIds.size > 0 && runs.size > 0 ? 1 / Math.sqrt(caseIds.size * runs.size) : null;
  const saturated = [...caseIds].sort().filter((id) => [...groups.values()].every((g) => {
    const rs = g.rows.filter((r) => r.case === id);
    return rs.length > 0 && rs.every((r) => r.outcome === 'pass');
  }));

  const notes = ['The finalists are picked from run 1 of the newest role hash: run 1 picks candidates and does not rank them.'];
  if (role === 'complex-implementer') {
    notes.push('complex-implementer is scored on the tdd-implementer cases, which are easier than its real dispatches, so its pass rates read high.');
  }
  return { rows: table, noiseFloor, saturated, finalists: finalistsOf(valid), notes };
}
