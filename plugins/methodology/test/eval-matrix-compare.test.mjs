import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonRuns, compare } from '../cli/lib/eval-matrix-compare.mjs';
import { appendResult } from '../cli/lib/eval-matrix-results.mjs';
import { casesDir, writeCaseJson } from '../cli/lib/eval-matrix-cases.mjs';
import { main, SUMMARY } from '../cli/eval-matrix-compare.mjs';
import { main as evalMain } from '../cli/eval.mjs';

// Invented fixtures only, in a temporary evals directory that is removed at the end.
const OPUS = 'claude-opus-5-6';
const LOW = { model: OPUS, effort: 'low', roleHash: 'h1' };
const HIGH = { model: OPUS, effort: 'high', roleHash: 'h1' };
const AT = '2026-12-20T10:00:00.000Z';
const CONTRIBUTING = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'CONTRIBUTING.md');

const row = (side, over = {}) => ({
  v: 1,
  at: AT,
  role: 'tdd-implementer',
  roleHash: side.roleHash,
  model: side.model,
  modelsSeen: [side.model],
  effort: side.effort,
  case: 'c1',
  run: 1,
  account: 'pro',
  outcome: 'pass',
  usd: 0.1,
  seconds: 30,
  ...over,
});

const ids = (n) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const pick = (v) => (typeof v === 'function' ? v : () => v);

// The rows of one arm over the case ids: outcome(id, index, run) and usd(id, index, run) give each run's result.
function arm(side, caseIds, { outcome = 'pass', usd = 0.1, runs = [1] } = {}) {
  const o = pick(outcome);
  const u = pick(usd);
  return caseIds.flatMap((id, i) => runs.map((run) => row(side, { case: id, run, outcome: o(id, i, run), usd: u(id, i, run) })));
}

// The before arm fails every case and costs 0.2; the after arm passes every case and costs 0.1: every case differs by +1.
const betterRows = (n) => [
  ...arm(LOW, ids(n), { outcome: 'tests-failed', usd: 0.2 }),
  ...arm(HIGH, ids(n), { outcome: 'pass', usd: 0.1 }),
];

// The before arm passes every case; the after arm fails the first `failing` and costs 0.05: the difference is -1 on those cases.
const worseRows = (n, failing = 5) => [
  ...arm(LOW, ids(n), { outcome: 'pass', usd: 0.1 }),
  ...arm(HIGH, ids(n), { outcome: (id, i) => (i < failing ? 'tests-failed' : 'pass'), usd: 0.05 }),
];

// Sixty cases: the before arm passes all and costs 0.2; the after arm fails only c1 and costs 0.1.
const flatRows = (after = {}) => [
  ...arm(LOW, ids(60), { outcome: 'pass', usd: 0.2 }),
  ...arm(HIGH, ids(60), { outcome: (id) => (id === 'c1' ? 'tests-failed' : 'pass'), usd: 0.1, ...after }),
];

const SPEC = { rows: [], before: LOW, after: HIGH };

async function withStore(fn) {
  const base = mkdtempSync(join(tmpdir(), 'cm-matrix-compare-'));
  const evals = join(base, 'evals');
  try { return await fn({ evals, env: { HOME: join(base, 'home'), TRIQUAL_EVALS_DIR: evals } }); } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

async function runCli(argv, env) {
  const out = [];
  const err = [];
  const code = await main(argv, { env, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } });
  return { code, out: out.join(''), err: err.join('') };
}

const specOf = (side) => `${side.model}/${side.effort}@${side.roleHash}`;

test('each verdict is reached: better, worse and not enough data', () => {
  assert.equal(compare({ ...SPEC, rows: betterRows(30) }).verdict, 'better');
  assert.equal(compare({ ...SPEC, rows: worseRows(30) }).verdict, 'worse');
  assert.equal(compare({ ...SPEC, rows: betterRows(18) }).verdict, 'not enough data');
});

test('fewer than 30 paired cases is not enough data, 30 is enough', () => {
  assert.equal(compare({ ...SPEC, rows: betterRows(29) }).verdict, 'not enough data');
  assert.equal(compare({ ...SPEC, rows: betterRows(30) }).verdict, 'better');
});

test('[-0.08, -0.02] at a lower cost is worse: an upper bound below zero is worse whatever the cost', () => {
  const r = compare({ ...SPEC, rows: worseRows(200, 10) });
  assert.ok(r.ci[0] >= -0.10, `lower ${r.ci[0]} is below the margin`);
  assert.ok(r.ci[1] < 0, `upper ${r.ci[1]} is not below zero`);
  assert.ok(r.costCi[1] < 0, 'the after arm is cheaper');
  assert.equal(r.verdict, 'worse');
});

test('non-inferior and cheaper is better', () => {
  const r = compare({ ...SPEC, rows: flatRows() });
  assert.ok(r.ci[0] >= -0.10, `lower ${r.ci[0]} is below the margin`);
  assert.ok(r.costCi[1] < 0, 'the after arm is cheaper');
  assert.equal(r.verdict, 'better');
});

test('an arm that times out is not better by cost: a null cost turns the cost branch off', () => {
  const r = compare({ ...SPEC, rows: flatRows({ outcome: (id) => (id === 'c1' ? 'timeout' : 'pass'), usd: (id) => (id === 'c1' ? null : 0.1) }) });
  assert.ok(r.ci[0] >= -0.10, `lower ${r.ci[0]} is below the margin`);
  assert.equal(r.costCi, null);
  assert.equal(r.verdict, 'not enough data');
  assert.ok(r.warnings.some((w) => /cost/.test(w)));
});

test('a timeout row with a null usd counts as a failure, and turns the cost branch off', () => {
  const rows = flatRows().map((r) => (r.case === 'c2' && r.effort === 'high' ? { ...r, outcome: 'timeout', usd: null } : r));
  const r = compare({ ...SPEC, rows });
  assert.equal(r.costCi, null);
  assert.equal(r.verdict, 'not enough data');
});

test('a compared run stopped at the unit budget gives one warning, and the cost is still compared', () => {
  const said = (r) => r.warnings.filter((w) => /stopped at the unit's budget/.test(w)).length;
  const after = compare({ ...SPEC, rows: flatRows({ outcome: (id) => (id === 'c1' ? 'budget' : 'pass') }) });
  assert.equal(said(after), 1);
  assert.ok(after.costCi[1] < 0, `cost ${after.costCi}`);
  assert.equal(after.verdict, 'better');
  const stoppedBefore = flatRows().map((r) => (r.effort === 'low' && ['c2', 'c3'].includes(r.case) ? { ...r, outcome: 'budget' } : r));
  assert.equal(said(compare({ ...SPEC, rows: stoppedBefore })), 1);
  assert.equal(said(compare({ ...SPEC, rows: flatRows() })), 0);
  // A stopped run that is not compared says nothing.
  const elsewhere = [...flatRows(), row(HIGH, { case: 'c1', run: 2, outcome: 'budget' })];
  assert.equal(said(compare({ ...SPEC, rows: elsewhere })), 0);
});

test('runs default to those both sides have, and run 1 among them is warned about', () => {
  assert.deepEqual(commonRuns(
    [...arm(LOW, ['c1'], { runs: [1, 2] }), ...arm(HIGH, ['c1'], { runs: [2, 3] })], LOW, HIGH), [2]);
  const rows = [...arm(LOW, ids(30), { runs: [1, 2] }), ...arm(HIGH, ids(30), { runs: [1, 2] })];
  assert.deepEqual(commonRuns(rows, LOW, HIGH), [1, 2]);
  assert.ok(compare({ ...SPEC, rows }).warnings.some((w) => /run 1/.test(w)));
  const late = [...arm(LOW, ids(30), { runs: [2, 3] }), ...arm(HIGH, ids(30), { runs: [2, 3] })];
  assert.deepEqual(compare({ ...SPEC, rows: late }).warnings, []);
});

test('an explicit run range compares only those runs', () => {
  const rows = [
    ...arm(LOW, ids(30), { outcome: 'tests-failed', runs: [1] }), ...arm(LOW, ids(30), { outcome: 'pass', runs: [2] }),
    ...arm(HIGH, ids(30), { outcome: 'pass', runs: [1] }), ...arm(HIGH, ids(30), { outcome: 'tests-failed', runs: [2] }),
  ];
  assert.equal(compare({ ...SPEC, rows, runs: [1] }).verdict, 'better');
  assert.equal(compare({ ...SPEC, rows, runs: [2] }).verdict, 'worse');
});

// Uneven coverage: before ran 2-4 (passing run 2 only); after has only run 2, passing. On every run both sides have, they agree.
const unevenRows = (n = 30) => [
  ...arm(LOW, ids(n), { outcome: (id, i, run) => (run === 2 ? 'pass' : 'tests-failed'), runs: [2, 3, 4] }),
  ...arm(HIGH, ids(n), { runs: [2] }),
];
const shortWarning = (n) => new RegExp(`^${n} case\\(s\\) lacked some wanted run`);

test('a case is compared only on the run numbers both sides have for it, with a warning that counts the short cases', () => {
  const r = compare({ ...SPEC, rows: unevenRows(), runs: [2, 3, 4] });
  assert.equal(r.verdict, 'not enough data');
  assert.equal(r.diff, 0);
  assert.deepEqual(r.ci, [0, 0]);
  assert.equal(r.cases, 30);
  assert.deepEqual(r.onlyBefore, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], shortWarning(30));
});

test('with default runs, runs that another case gives a side do not enter a case that lacks them', () => {
  const rows = [...unevenRows(), ...arm(LOW, ['x1'], { runs: [2, 3, 4] }), ...arm(HIGH, ['x1'], { runs: [2, 3, 4] })];
  const r = compare({ ...SPEC, rows });
  assert.equal(r.verdict, 'not enough data');
  assert.equal(r.diff, 0);
  assert.equal(r.cases, 31);
  assert.ok(r.warnings.some((w) => shortWarning(30).test(w)));
});

test('a case with no run in common is not paired, and every printed figure comes from the matched rows', () => {
  const rows = [
    row(LOW, { case: 'c1', run: 2, usd: 0.4 }), row(HIGH, { case: 'c1', run: 2, usd: 0.1 }),
    row(LOW, { case: 'c1', run: 3, outcome: 'timeout', usd: null }),
    row(HIGH, { case: 'c1', run: 4, outcome: 'tests-failed', usd: 9 }),
    row(LOW, { case: 'c2', run: 2 }), row(HIGH, { case: 'c2', run: 3 }),
    row(LOW, { case: 'c3', run: 2 }),
  ];
  const r = compare({ ...SPEC, rows, runs: [2, 3, 4] });
  assert.equal(r.cases, 1);
  assert.equal(r.diff, 0);
  assert.deepEqual(r.onlyBefore, []);
  assert.deepEqual(r.onlyAfter, []);
  assert.ok(Math.abs(r.costCi[0] + 0.3) < 1e-9 && Math.abs(r.costCi[1] + 0.3) < 1e-9, `cost ${r.costCi}`);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], shortWarning(3));
});

test('an explicit run range that both sides only partly ran is compared with a warning', () => {
  const r = compare({ ...SPEC, rows: betterRows(30).map((x) => ({ ...x, run: 2 })), runs: [2, 3] });
  assert.equal(r.verdict, 'better');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], shortWarning(30));
});

test('a side passed a case when one of its runs passed; onlyBefore and onlyAfter hold the ids only one side passed', () => {
  const rows = [
    row(LOW, { case: 'c1', run: 1, outcome: 'tests-failed' }), row(LOW, { case: 'c1', run: 2, outcome: 'pass' }),
    row(HIGH, { case: 'c1', run: 1, outcome: 'tests-failed' }), row(HIGH, { case: 'c1', run: 2, outcome: 'tests-failed' }),
    row(LOW, { case: 'c2', run: 1, outcome: 'pass' }), row(HIGH, { case: 'c2', run: 1, outcome: 'pass' }),
    row(LOW, { case: 'c3', run: 1, outcome: 'tests-failed' }), row(HIGH, { case: 'c3', run: 1, outcome: 'pass' }),
  ];
  const r = compare({ ...SPEC, rows, runs: [1, 2] });
  assert.equal(r.cases, 3);
  assert.deepEqual(r.onlyBefore, ['c1']);
  assert.deepEqual(r.onlyAfter, ['c3']);
});

test('a row whose modelOk is false is not a result, and modelsSeen never classifies a row', () => {
  const rejected = [...arm(LOW, ids(30)), ...arm(HIGH, ids(30)).map((r) => ({ ...r, modelOk: false }))];
  assert.equal(compare({ ...SPEC, rows: rejected }).cases, 0);
  const synthetic = betterRows(30).map((r) => ({ ...r, modelsSeen: ['<synthetic>'] }));
  assert.equal(compare({ ...SPEC, rows: synthetic }).verdict, 'better');
});

test('the CLI prints the difference, both intervals, the case count, the one-side cases and the verdict', () => withStore(async ({ evals, env }) => {
  for (const r of betterRows(30)) appendResult(evals, { ...r, role: 'roles:tdd-implementer' });
  const res = await runCli(['--role', 'tdd-implementer', '--before', specOf(LOW), '--after', specOf(HIGH)], env);
  assert.equal(res.code, 0);
  assert.match(res.out, /difference/);
  assert.match(res.out, /cases: 30/);
  assert.match(res.out, /verdict: better/);
  assert.match(res.out, /only before passed: none/);
}));

test('--json prints the compare object and --runs limits the runs', () => withStore(async ({ evals, env }) => {
  // Run 1 says better and run 2 says the opposite, so the figures show whether --runs reached the comparison.
  for (const r of betterRows(30)) appendResult(evals, r);
  for (const r of betterRows(30)) appendResult(evals, { ...r, run: 2, outcome: r.outcome === 'pass' ? 'tests-failed' : 'pass' });
  const res = await runCli(['--role', 'tdd-implementer', '--before', specOf(LOW), '--after', specOf(HIGH), '--runs', '1-1', '--json'], env);
  assert.equal(res.code, 0);
  const report = JSON.parse(res.out);
  assert.equal(report.verdict, 'better');
  assert.equal(report.diff, 1);
  assert.equal(report.cases, 30);
}));

test('a missing or malformed arm, an unknown effort or a bad --runs range is exit 2', () => withStore(async ({ env }) => {
  const base = ['--role', 'tdd-implementer'];
  assert.equal((await runCli(base, env)).code, 2);
  assert.equal((await runCli([...base, '--before', specOf(LOW)], env)).code, 2);
  assert.equal((await runCli([...base, '--before', 'opus', '--after', specOf(HIGH)], env)).code, 2);
  assert.equal((await runCli([...base, '--before', 'x/turbo@h1', '--after', specOf(HIGH)], env)).code, 2);
  assert.equal((await runCli([...base, '--before', specOf(LOW), '--after', specOf(HIGH), '--runs', '3-1'], env)).code, 2);
}));

test('the dispatcher runs eval matrix compare', () => withStore(async ({ evals, env }) => {
  for (const r of betterRows(30)) appendResult(evals, r);
  const out = [];
  const code = await evalMain(['matrix', 'compare', '--role', 'tdd-implementer', '--before', specOf(LOW), '--after', specOf(HIGH)], {
    env, stdout: { write: (s) => out.push(s) }, stderr: { write: () => {} },
  });
  assert.equal(code, 0);
  assert.match(out.join(''), /verdict: better/);
}));

test('SUMMARY names the command', () => {
  assert.match(SUMMARY, /compare|verdict/);
});

test('CONTRIBUTING.md names the compare command', () => {
  const contributing = readFileSync(CONTRIBUTING, 'utf8');
  assert.ok(contributing.includes('triqual eval matrix compare --role <role> --before <model>/<effort>@<roleHash> --after <model>/<effort>@<roleHash>'));
  assert.ok(contributing.includes('no replay cases for this role'));
});

test('the rows of a case marked fair: false do not decide the verdict, and a warning counts them', () => withStore(async ({ evals, env }) => {
  for (const r of worseRows(30, 4)) appendResult(evals, r);
  const argv = ['--role', 'tdd-implementer', '--before', specOf(LOW), '--after', specOf(HIGH), '--json'];
  // With no case in the store every row is kept.
  assert.equal(JSON.parse((await runCli(argv, env)).out).verdict, 'worse');
  for (const id of ids(4)) {
    const dir = join(casesDir(evals), id);
    mkdirSync(dir, { recursive: true });
    writeCaseJson(dir, { id, role: 'tdd-implementer', fair: false });
  }
  const report = JSON.parse((await runCli(argv, env)).out);
  assert.deepEqual([report.cases, report.verdict, report.onlyBefore], [26, 'not enough data', []]);
  assert.ok(report.warnings.includes('8 row(s) of 4 case(s) marked fair: false are left out'), report.warnings.join('; '));
}));

test('compared rows of which some were made on a cleaned clone and some not give one warning', () => {
  const cleaned = (r) => ({ ...r, cleaned: true });
  const rows = [...arm(LOW, ids(30), { runs: [2] }), ...arm(HIGH, ids(30), { runs: [2] })];
  const said = (list) => compare({ ...SPEC, rows: list }).warnings.filter((w) => /cleaned/.test(w)).length;
  assert.equal(said(rows), 0);
  assert.equal(said(rows.map(cleaned)), 0);
  assert.equal(said(rows.map((r) => (r.effort === 'high' ? cleaned(r) : r))), 1);
  assert.equal(said([row(LOW, { run: 2 }), cleaned(row(HIGH, { run: 2 }))]), 1);
});
