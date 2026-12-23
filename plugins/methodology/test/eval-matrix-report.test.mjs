import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapMean } from '../cli/lib/eval-matrix-stats.mjs';
import { matrixReport } from '../cli/lib/eval-matrix-report.mjs';
import { appendError, appendResult } from '../cli/lib/eval-matrix-results.mjs';
import { casesDir, writeCaseJson } from '../cli/lib/eval-matrix-cases.mjs';
import { main, SUMMARY } from '../cli/eval-matrix-report.mjs';
import { main as evalMain } from '../cli/eval.mjs';

// Invented fixtures only, in a temporary evals directory that is removed at the end.
const OPUS = 'claude-opus-5-6';
const SONNET = 'claude-sonnet-5-6';
const AT_OLD = '2026-12-01T10:00:00.000Z';
const AT_NEW = '2026-12-20T10:00:00.000Z';

const row = (over = {}) => ({
  v: 1,
  at: AT_NEW,
  role: 'tdd-implementer',
  roleHash: 'h2',
  pluginVersion: '1.21.0',
  claudeVersion: '2.1.0',
  model: OPUS,
  modelsSeen: [OPUS],
  effort: 'low',
  case: 'c1',
  run: 1,
  account: 'pro',
  outcome: 'pass',
  usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 300, cache_creation_input_tokens: 100 },
  usd: 0.2,
  seconds: 30,
  turns: 3,
  attempts: 1,
  ...over,
});

const errorRow = (over = {}) => ({
  v: 1,
  at: AT_NEW,
  role: 'tdd-implementer',
  roleHash: 'h2',
  model: OPUS,
  effort: 'low',
  case: 'c1',
  run: 1,
  account: 'pro',
  class: 'serving',
  modelsSeen: [],
  ...over,
});

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// The cases of the role's store: each has a gold model (the model that wrote its commit).
const cases = (...specs) => specs.map(([id, goldModel]) => ({ id, role: 'tdd-implementer', goldModel }));

async function withStore(fn) {
  const base = mkdtempSync(join(tmpdir(), 'cm-matrix-report-'));
  const evals = join(base, 'evals');
  try { return await fn({ base, evals, env: { HOME: join(base, 'home'), TRIQUAL_EVALS_DIR: evals } }); } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function writeCases(evals, list) {
  for (const c of list) {
    const dir = join(casesDir(evals), c.id);
    mkdirSync(dir, { recursive: true });
    writeCaseJson(dir, {
      v: 1, id: c.id, role: c.role, goldModel: c.goldModel, fair: true, dispatchedAt: '2026-12-01T00:00:00Z',
      repo: '/nowhere', repoName: 'fixture-repo', base: 'a'.repeat(40), original: 'b'.repeat(40), prompt: 'Add mul.',
      hiddenTests: [], supportFiles: [], testCommand: 'node --test', originalUsd: 0.1,
    });
  }
}

async function runCli(argv, env) {
  const out = [];
  const err = [];
  const code = await main(argv, { env, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } });
  return { code, out: out.join(''), err: err.join('') };
}

// One combination's rows for the fixture: case c1 passes both runs, c2 passes run 1 and fails run 2, c3 times out.
function threeCaseRows(over = {}) {
  return [
    row({ case: 'c1', run: 1, outcome: 'pass', usd: 0.1, seconds: 10, ...over }),
    row({ case: 'c1', run: 2, outcome: 'pass', usd: 0.3, seconds: 30, ...over }),
    row({ case: 'c2', run: 1, outcome: 'pass', usd: 0.2, seconds: 20, ...over }),
    row({ case: 'c2', run: 2, outcome: 'tests-failed', usd: 0.4, seconds: 40, ...over }),
    row({ case: 'c3', run: 1, outcome: 'timeout', usd: null, usage: null, seconds: 600, turns: null, ...over }),
  ];
}

const CASES3 = cases(['c1', OPUS], ['c2', OPUS], ['c3', SONNET]);

test('bootstrapMean of no values is null and of equal values is that value twice', () => {
  assert.equal(bootstrapMean([]), null);
  assert.deepEqual(bootstrapMean([0.5, 0.5, 0.5]), [0.5, 0.5]);
});

test('bootstrapMean is seeded and its interval holds the mean', () => {
  const values = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1];
  const [lo, hi] = bootstrapMean(values);
  assert.deepEqual(bootstrapMean(values), [lo, hi]);
  assert.ok(lo <= 0.6 && 0.6 <= hi, `[${lo}, ${hi}] does not hold the mean 0.6`);
});

test('one row per role hash, model and effort with every column', () => {
  const r = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' });
  assert.deepEqual(Object.keys(r.rows[0]), [
    'roleHash', 'model', 'effort', 'cases', 'passRate', 'ci', 'allRunsShare', 'medianUsd', 'medianSeconds', 'p90Seconds',
    'cacheReadShare', 'timeouts', 'refusals', 'errors', 'byGoldModel']);
  assert.equal(r.rows.length, 1);
});

test('pass rate is the mean of the per-case shares of passed runs, clustered by case', () => {
  const r = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' });
  const [x] = r.rows;
  assert.equal(x.cases, 3);
  close(x.passRate, 0.5);
  assert.ok(x.ci[0] <= x.passRate && x.passRate <= x.ci[1]);
  close(x.allRunsShare, 1 / 3);
  assert.equal(x.timeouts, 1);
  assert.equal(x.refusals, 0);
  assert.equal(x.errors, 0);
});

test('medians and percentiles skip null figures, and the cache read share is over all input tokens', () => {
  const [x] = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' }).rows;
  close(x.medianUsd, 0.25);
  assert.equal(x.medianSeconds, 30);
  close(x.p90Seconds, 376);
  close(x.cacheReadShare, 1200 / 2000);
});

test('byGoldModel is the pass rate of the cases each model wrote', () => {
  const [x] = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' }).rows;
  assert.deepEqual(x.byGoldModel, { [OPUS]: 0.75, [SONNET]: 0 });
});

test('the noise floor is one over the square root of cases times runs', () => {
  const r = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' });
  close(r.noiseFloor, 1 / Math.sqrt(6));
});

test('a case every combination passed is saturated', () => {
  const rows = [
    row({ model: OPUS, case: 'c1' }), row({ model: OPUS, case: 'c2' }),
    row({ model: SONNET, case: 'c1' }), row({ model: SONNET, case: 'c2', outcome: 'tests-failed' }),
  ];
  const r = matrixReport({ rows, errors: [], cases: cases(['c1', OPUS], ['c2', OPUS]), role: 'tdd-implementer' });
  assert.deepEqual(r.saturated, ['c1']);
});

test('errors count the errors.jsonl rows of their combination, timeouts and refusals their outcomes', () => {
  const rows = [row({ outcome: 'refusal' }), row({ case: 'c2', outcome: 'timeout', usd: null, usage: null })];
  const errors = [errorRow(), errorRow({ case: 'c2' }), errorRow({ effort: 'high' })];
  const [x] = matrixReport({ rows, errors, cases: cases(['c1', OPUS], ['c2', OPUS]), role: 'tdd-implementer' }).rows;
  assert.equal(x.errors, 2);
  assert.equal(x.refusals, 1);
  assert.equal(x.timeouts, 1);
});

test('a result whose modelOk is false is counted as an error, not as a result', () => {
  const rows = [row({ run: 1 }), row({ run: 2, modelOk: false })];
  const [x] = matrixReport({ rows, errors: [], cases: cases(['c1', OPUS]), role: 'tdd-implementer' }).rows;
  assert.equal(x.errors, 1);
  close(x.passRate, 1);
});

test('finalists: lowest effort within one case of the model best, plus the next effort up for the strongest model', () => {
  const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
  const grid = (roleHash, model, effort, passes, { run = 1, at = AT_NEW } = {}) => ids.map((id, i) => row({
    roleHash, model, effort, case: id, run, at, outcome: i < passes ? 'pass' : 'tests-failed',
  }));
  const rows = [
    ...grid('h1', SONNET, 'low', 6, { at: AT_OLD }),
    ...grid('h2', OPUS, 'low', 4), ...grid('h2', OPUS, 'medium', 5), ...grid('h2', OPUS, 'high', 5),
    ...grid('h2', SONNET, 'low', 1), ...grid('h2', SONNET, 'medium', 3), ...grid('h2', SONNET, 'high', 3),
    ...grid('h2', OPUS, 'low', 0, { run: 2 }), ...grid('h2', SONNET, 'medium', 0, { run: 2 }),
  ];
  const r = matrixReport({ rows, errors: [], cases: cases(...ids.map((id) => [id, OPUS])), role: 'tdd-implementer' });
  assert.deepEqual(r.finalists.map((f) => `${f.model}/${f.effort}`), [
    'claude-opus-5-6/low', 'claude-sonnet-5-6/medium', 'claude-opus-5-6/medium']);
});

test('the notes say run 1 picks and does not rank, and for complex-implementer that the cases are easier', () => {
  const r = matrixReport({ rows: threeCaseRows(), errors: [], cases: CASES3, role: 'tdd-implementer' });
  assert.ok(r.notes.some((n) => /run 1/.test(n) && /does not rank/.test(n)));
  const c = matrixReport({
    rows: threeCaseRows({ role: 'complex-implementer' }), errors: [], cases: CASES3, role: 'complex-implementer',
  });
  assert.ok(c.notes.some((n) => /easier/.test(n)));
});

test('only the requested role rows are reported: complex-implementer rows, not tdd-implementer ones', () => {
  const rows = threeCaseRows({ role: 'complex-implementer' });
  const r = matrixReport({ rows: [...rows, ...threeCaseRows({ outcome: 'tests-failed' })], errors: [], cases: CASES3, role: 'complex-implementer' });
  assert.equal(r.rows.length, 1);
  close(r.rows[0].passRate, 0.5);
});

test('with no results the table is empty', () => {
  const r = matrixReport({ rows: [], errors: [], cases: [], role: 'tdd-implementer' });
  assert.deepEqual(r.rows, []);
  assert.equal(r.noiseFloor, null);
  assert.deepEqual(r.saturated, []);
  assert.deepEqual(r.finalists, []);
  assert.ok(Array.isArray(r.notes));
});

test('the dispatcher runs eval matrix report with --role and prints the table, the noise floor, saturated ids and notes', () => withStore(async ({ evals, env }) => {
  writeCases(evals, [{ id: 'c1', role: 'tdd-implementer', goldModel: OPUS }, { id: 'c2', role: 'tdd-implementer', goldModel: OPUS }]);
  for (const r of [row({ case: 'c1' }), row({ case: 'c2', outcome: 'tests-failed' })]) appendResult(evals, r);
  const out = [];
  const code = await evalMain(['matrix', 'report', '--role', 'tdd-implementer'], {
    env, stdout: { write: (s) => out.push(s) }, stderr: { write: () => {} },
  });
  assert.equal(code, 0);
  const text = out.join('');
  assert.match(text, /noise floor/);
  assert.match(text, /saturated/);
  assert.match(text, /run 1/);
}));

test('--json prints the report object and complex-implementer reads the tdd-implementer cases', () => withStore(async ({ evals, env }) => {
  writeCases(evals, [{ id: 'c1', role: 'tdd-implementer', goldModel: OPUS }, { id: 'c2', role: 'tdd-implementer', goldModel: SONNET }]);
  appendResult(evals, row({ role: 'complex-implementer', case: 'c1', outcome: 'pass' }));
  appendResult(evals, row({ role: 'complex-implementer', case: 'c2', outcome: 'tests-failed' }));
  appendResult(evals, row({ role: 'tdd-implementer', case: 'c1', outcome: 'tests-failed' }));
  appendError(evals, errorRow({ role: 'complex-implementer' }));
  const res = await runCli(['--role', 'complex-implementer', '--json'], env);
  assert.equal(res.code, 0);
  const report = JSON.parse(res.out);
  assert.equal(report.rows.length, 1);
  assert.deepEqual(report.rows[0].byGoldModel, { [OPUS]: 1, [SONNET]: 0 });
  assert.equal(report.rows[0].errors, 1);
}));

test('an empty store prints an empty table and exits 0', () => withStore(async ({ env }) => {
  const res = await runCli(['--role', 'tdd-implementer'], env);
  assert.equal(res.code, 0);
}));

test('a missing role, an unknown argument or a dangling flag is exit 2', () => withStore(async ({ env }) => {
  assert.equal((await runCli([], env)).code, 2);
  assert.equal((await runCli(['--role', 'tdd-implementer', '--bogus'], env)).code, 2);
  assert.equal((await runCli(['--role'], env)).code, 2);
}));

test('SUMMARY names the command', () => {
  assert.match(SUMMARY, /matrix/);
});
