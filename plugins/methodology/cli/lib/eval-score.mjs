// The score of one evaluator: its confusion counts on the train, dev and test splits under its current version, and,
// on the dev split only, a comparison with the version it replaced. The dev line decides whether a prompt change is
// kept; the test split, counted against the owner's rulings only, is reported, never used to decide.
// node: built-ins only.
import { join } from 'node:path';
import { checkVersion } from './eval-checks.mjs';
import { loadJudgePrompt } from './eval-judge.mjs';
import { mulberry32, quantile } from './eval-stats.mjs';
import { labeledIds, splitOf, validateCategory } from './eval-validate.mjs';

// The version a verdict of this category is recorded under now: the judge prompt's hash for a `judge` category, the
// check version for a `code` one (`version` overrides it, for a test).
export function currentVersion(category, { judgesDir, version } = {}) {
  if (category.check === 'judge') return loadJudgePrompt(join(judgesDir, `${category.id}.md`)).hash;
  return version ?? checkVersion();
}

// The version the current one is compared with: the newest version of this category's score rows, leaving out every `to`
// of a revision of the category that was not kept (one with `to` equal to `from` changed nothing, so it rejects no
// version); null when none is left.
export function baselineVersion({ category, scores = [], revisions = [] }) {
  const rejected = new Set(revisions.filter((r) => r?.category === category && r.kept === false && r.to !== r.from).map((r) => r.to));
  for (let i = scores.length - 1; i >= 0; i -= 1) {
    const row = scores[i];
    if (row?.category === category && typeof row.version === 'string' && !rejected.has(row.version)) return row.version;
  }
  return null;
}

const MIN_PER_LABEL = 5; // shared dev sessions of each label a verdict needs
const DRAWS = 10000; // bootstrap resamples, drawn from mulberry32(SEED)
const SEED = 1;

const cut = (r) => ({ tp: r.tp, fn: r.fn, tn: r.tn, fp: r.fp, undecided: r.undecided, tpr: r.tpr, tnr: r.tnr, tprCI: r.tprCI, tnrCI: r.tnrCI });

// (tpr + tnr) / 2, or null when the sessions hold no positive or no negative.
const balancedOf = (r) => (r.tp + r.fn === 0 || r.tn + r.fp === 0 ? null : (r.tp / (r.tp + r.fn) + r.tn / (r.tn + r.fp)) / 2);
const counts = (r) => ({ tp: r.tp, fn: r.fn, tn: r.tn, fp: r.fp, balanced: balancedOf(r) });

// sessionId -> result of the last line of `version` (the rule validateCategory applies).
function verdicts(judgments, category, version) {
  const out = new Map();
  for (const j of judgments) {
    if (j?.promptHash === version && (j.category === undefined || j.category === category) && typeof j.sessionId === 'string') out.set(j.sessionId, j.result);
  }
  return out;
}

const answered = (r) => r === 'pass' || r === 'fail' || r === 'undecided';
// Whether an answer is right: a fail on a positive session, a pass on a negative one (undecided is wrong).
const right = (result, positive) => (positive ? result === 'fail' : result === 'pass');

// The balanced rate of the resampled positives and negatives, under the answers of `key` ('prev' or 'cur').
const rate = (xs, key) => xs.filter((x) => x[key]).length / xs.length;
const balanced = (pos, neg, key) => (rate(pos, key) + rate(neg, key)) / 2;

// The 95% percentile interval of the balanced-rate difference (current - previous) over the shared sessions, each label
// resampled with replacement, DRAWS times from mulberry32(SEED).
function bootstrapDifference(pairs) {
  const positives = pairs.filter((p) => p.positive);
  const negatives = pairs.filter((p) => !p.positive);
  const rng = mulberry32(SEED);
  const resample = (xs) => Array.from({ length: xs.length }, () => xs[Math.floor(rng() * xs.length)]);
  const diffs = [];
  for (let b = 0; b < DRAWS; b += 1) {
    const pos = resample(positives);
    const neg = resample(negatives);
    diffs.push(balanced(pos, neg, 'cur') - balanced(pos, neg, 'prev'));
  }
  diffs.sort((x, y) => x - y);
  return [quantile(diffs, 0.025), quantile(diffs, 0.975)];
}

// `against`, when given, is the one version the dev comparison is made with, in place of the baseline of baselineVersion.
// The comparison is on the labeled dev sessions with an answer (pass, fail or undecided) under both versions; an
// undecided answer is wrong. The verdict: better when the interval's lower bound is above 0, worse when its upper bound
// is below 0, else not-enough-data (also when fewer than MIN_PER_LABEL shared sessions of either label). first: no
// baseline; unchanged: the baseline is the current version.
export function scoreCategory({ category, sample, labels, labelCategories, judgments, rulings = new Map(), version, against, scores = [], revisions = [] }) {
  const id = category.id;
  const rows = (judgments ?? []).filter((j) => j?.category === undefined || j.category === id);
  const base = { category: id, labels, labelCategories, judgments: rows, rulings };
  const split = (s, over = {}) => validateCategory({ ...base, sample, promptHash: version, split: s, ...over });
  const train = cut(split('train'));
  const dev = cut(split('dev'));
  const test = { ...cut(split('test')), usable: split('test').usable };
  const out = { category: id, check: category.check, version, train, dev, test };

  const baseline = against ?? baselineVersion({ category: id, scores, revisions });
  if (baseline === null) return { ...out, previous: null, verdict: 'first' };
  if (baseline === version) return { ...out, previous: null, verdict: 'unchanged' };

  const before = verdicts(rows, id, baseline);
  const after = verdicts(rows, id, version);
  const labeled = labeledIds(labels);
  const shared = [...new Map((sample ?? []).map((r) => [r.sessionId, r])).values()].filter((r) => splitOf(r.sessionId, r.stratum) === 'dev'
    && labeled.has(r.sessionId) && answered(before.get(r.sessionId)) && answered(after.get(r.sessionId)));
  const pairs = shared.map((r) => {
    const positive = (labelCategories?.get(r.sessionId) ?? []).includes(id);
    return { positive, prev: right(before.get(r.sessionId), positive), cur: right(after.get(r.sessionId), positive) };
  });
  const prev = validateCategory({ ...base, sample: shared, promptHash: baseline, split: 'dev', undecided: 'wrong' });
  const cur = validateCategory({ ...base, sample: shared, promptHash: version, split: 'dev', undecided: 'wrong' });
  const previous = { version: baseline, n: pairs.length, previous: counts(prev), current: counts(cur), ci: null };
  if (cur.tp + cur.fn < MIN_PER_LABEL || cur.tn + cur.fp < MIN_PER_LABEL) return { ...out, previous, verdict: 'not-enough-data' };

  const ci = bootstrapDifference(pairs);
  const verdict = ci[0] > 0 ? 'better' : ci[1] < 0 ? 'worse' : 'not-enough-data';
  return { ...out, previous: { ...previous, ci }, verdict };
}
