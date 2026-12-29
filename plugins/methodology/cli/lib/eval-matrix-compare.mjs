// The before/after verdict of the model x effort matrix: two arms (a model, an effort and a role hash) of one role are paired by
// case over the runs both have for that case, and their pass-rate and cost differences (after minus before) are bootstrapped over
// the cases. Pure: the rows are given, and the caller keeps only the rows of the role. node: built-ins only.
import { bootstrapMean } from './eval-matrix-stats.mjs';

// The fewest paired cases a verdict needs, and the non-inferiority margin of the pass rate.
export const MIN_CASES = 30;
export const MARGIN = -0.10;

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const hasCost = (r) => typeof r.usd === 'number' && Number.isFinite(r.usd);
const passed = (r) => r.outcome === 'pass';

// The rows of one arm: its model, effort and role hash, without the rows whose model check failed.
function armRows(rows, arm) {
  return rows.filter((r) => r.roleHash === arm.roleHash && r.model === arm.model && r.effort === arm.effort && r.modelOk !== false);
}

// The rows of a list grouped by case id, in first-seen order.
function byCase(rs) {
  const groups = new Map();
  for (const r of rs) {
    if (!groups.has(r.case)) groups.set(r.case, []);
    groups.get(r.case).push(r);
  }
  return groups;
}

// The run numbers both arms have, ascending: the default runs of a comparison.
export function commonRuns(rows, before, after) {
  const b = new Set(armRows(rows, before).map((r) => r.run));
  const a = new Set(armRows(rows, after).map((r) => r.run));
  return [...b].filter((run) => a.has(run)).sort((x, y) => x - y);
}

// The verdict of the bootstrapped intervals, in this order: fewer than MIN_CASES paired cases is not enough data; an upper
// bound below zero is worse; a lower bound above zero, or a lower bound within the margin with a cost bound below zero, is better.
function verdictOf({ cases, ci, costCi }) {
  if (cases < MIN_CASES || ci === null) return 'not enough data';
  if (ci[1] < 0) return 'worse';
  if (ci[0] > 0) return 'better';
  if (ci[0] >= MARGIN && costCi !== null && costCi[1] < 0) return 'better';
  return 'not enough data';
}

// Compares the arm `after` with the arm `before` (each { model, effort, roleHash }) over `runs` (default: the runs both have).
// Each case is compared on the wanted runs both sides have for it, and is not paired with none. A case is passed by a side when
// one of its compared runs passed; its pass rate is the share of its compared runs that passed. Returns the verdict, the mean pass-rate difference and its interval, the cost-difference interval
// (null when a compared run has no cost, such as a timeout), the paired case count, the ids only one side passed and the warnings.
export function compare({ rows, before, after, runs }) {
  const warnings = [];
  const wanted = runs ?? commonRuns(rows, before, after);
  if (wanted.length === 0) warnings.push('the two arms have no run in common');
  if (wanted.includes(1)) warnings.push('run 1 is compared: run 1 chose the finalists, so it does not rank them');

  const b = byCase(armRows(rows, before));
  const a = byCase(armRows(rows, after));
  const paired = [];
  let short = 0;
  for (const id of [...new Set([...b.keys(), ...a.keys()])].sort()) {
    const has = (side, run) => (side.get(id) ?? []).some((r) => r.run === run);
    const both = wanted.filter((run) => has(b, run) && has(a, run));
    if (both.length < wanted.length) short += 1;
    if (both.length === 0) continue;
    const matched = (side) => side.get(id).filter((r) => both.includes(r.run));
    paired.push({ id, bs: matched(b), as: matched(a) });
  }
  if (short > 0) warnings.push(`${short} case(s) lacked some wanted run on a side: a case is compared only on the runs both sides have for it`);
  if (new Set(paired.flatMap(({ bs, as }) => [...bs, ...as]).map((r) => r.cleaned === true)).size > 1) {
    warnings.push('some compared rows were made on a cleaned clone and some not');
  }

  const diff = [];
  const costDiff = [];
  const onlyBefore = [];
  const onlyAfter = [];
  let costOff = false;
  let budgetStop = false;
  for (const { id, bs, as } of paired) {
    if ([...bs, ...as].some((r) => r.outcome === 'budget')) budgetStop = true;
    diff.push(as.filter(passed).length / as.length - bs.filter(passed).length / bs.length);
    if (bs.some(passed) && !as.some(passed)) onlyBefore.push(id);
    if (as.some(passed) && !bs.some(passed)) onlyAfter.push(id);
    if (![...bs, ...as].every(hasCost)) { costOff = true; continue; }
    costDiff.push(mean(as.map((r) => r.usd)) - mean(bs.map((r) => r.usd)));
  }
  if (budgetStop) warnings.push("a compared run was stopped at the unit's budget: it counts as not passed");
  if (costOff) warnings.push('a compared run has no cost (a timeout): the cost comparison is off, so the verdict cannot rest on cost');

  const ci = bootstrapMean(diff);
  const costCi = !costOff && paired.length > 0 ? bootstrapMean(costDiff) : null;
  return {
    verdict: verdictOf({ cases: paired.length, ci, costCi }),
    diff: paired.length > 0 ? mean(diff) : null,
    ci,
    costCi,
    cases: paired.length,
    onlyBefore,
    onlyAfter,
    warnings,
  };
}
