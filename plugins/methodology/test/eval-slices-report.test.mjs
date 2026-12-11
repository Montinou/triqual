// Tests for `triqual eval slices report` (cli/eval-slices-report.mjs, cli/lib/eval-slices-report.mjs). Everything is synthetic: fixture
// verdict, result and gold rows (in memory for buildReport, in a temp evals dir for the command); no real home, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport } from '../cli/lib/eval-slices-report.mjs';
import { loadSliceJudge } from '../cli/lib/eval-slices-judge.mjs';
import { main, SUMMARY } from '../cli/eval-slices-report.mjs';

const ROLE = 'tdd-implementer';
const NOW = new Date('2026-12-11T09:30:00.000Z');
const AT = NOW.toISOString();
const HASH = 'h'.repeat(64);
const JUDGE = { hash: HASH, model: 'claude-opus-5-5' };
const SENTINEL = 'SENTINEL-TEXT-4b7e21';

// `pairs` judged pairs of `arm` in `role`, the first `worse` of them worse, the next `defects` of them with a new defect.
function armRows(arm, { pairs, worse = 0, defects = 0, role = ROLE, kind = 'test-write', usd = 0.5 }) {
  const verdicts = [];
  const results = [];
  for (let i = 0; i < pairs; i += 1) {
    const sliceId = `${role}-${i}`;
    verdicts.push({
      pairId: `${sliceId}|${arm}|1`, sliceId, role, kind, arm, sample: 1, decidedBy: 'judge', verdict: i < worse ? 'worse' : 'same',
      newDefect: i >= worse && i < worse + defects, promptHash: HASH, model: JUDGE.model, usd: 0.1, at: AT,
    });
    results.push({ sliceId, arm, sample: 1, action: [], usage: null, usd, at: AT });
  }
  return { verdicts, results };
}

// A gold set (and the judge rows it needs) in a role of its own that makes the judge perfect: 15 positives, 15 negatives.
function perfectGold() {
  const gold = [];
  const verdicts = [];
  for (let i = 0; i < 30; i += 1) {
    const positive = i < 15;
    const sliceId = `gold-${i}`;
    const pairId = `${sliceId}|control-b|1`;
    gold.push({ pairId, label: positive ? 'worse' : 'fine', at: AT });
    verdicts.push({
      pairId, sliceId, role: 'gold-role', kind: 'test-write', arm: 'control-b', sample: 1, decidedBy: 'judge',
      verdict: positive ? 'worse' : 'not-worse', newDefect: false, promptHash: HASH, model: JUDGE.model, usd: 0.1, at: AT,
    });
  }
  return { gold, verdicts };
}

function fixture({ lowPairs = 40, lowWorse = 2, lowDefects = 0, withGold = true } = {}) {
  const low = armRows('low', { pairs: lowPairs, worse: lowWorse, defects: lowDefects, usd: 0.25 });
  const base = armRows('control-b', { pairs: 40, worse: 2 });
  const control = { verdicts: [], results: Array.from({ length: 40 }, (_, i) => ({ sliceId: `${ROLE}-${i}`, arm: 'control', sample: 1, action: [], usage: null, usd: 1, at: AT })) };
  const g = withGold ? perfectGold() : { gold: [], verdicts: [] };
  return {
    verdicts: [...low.verdicts, ...base.verdicts, ...g.verdicts],
    results: [...low.results, ...base.results, ...control.results],
    gold: g.gold,
    judge: JUDGE,
    at: AT,
  };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const row = (report, id) => report.rows.find((r) => r.id === id);

test('SUMMARY is a one-line description', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('buildReport: the pooled low row is non-inferior to the noise floor of control-b', () => {
  const report = buildReport(fixture());
  assert.equal(report.v, 1);
  assert.equal(report.at, AT);
  assert.deepEqual(report.judge, { promptHash: HASH, model: JUDGE.model, tpr: 1, tnr: 1, tprCI: report.judge.tprCI, tnrCI: report.judge.tnrCI, usable: true, reason: null });
  const pooled = row(report, `${ROLE}/low/all`);
  assert.equal(pooled.kind, null);
  assert.equal(pooled.role, ROLE);
  assert.equal(pooled.arm, 'low');
  assert.equal(pooled.slices, 40);
  assert.equal(pooled.pairs, 40);
  assert.equal(pooled.ties, 0);
  assert.equal(pooled.agreement, 38 / 40);
  assert.equal(pooled.worseRaw, 0.05);
  near(pooled.worse, 0.05);
  assert.ok(Math.abs(pooled.worseCI[1] - 0.1403) < 0.0005, `upper ${pooled.worseCI[1]}`);
  assert.equal(pooled.newDefect, 0);
  assert.equal(pooled.usdPerSlice, 0.25);
  near(pooled.floor, 0.05);
  assert.equal(pooled.decision, 'non-inferior');
  assert.equal(typeof pooled.reason, 'string');
});

test('buildReport: a slice missing one sample does not make the arm look cheaper per slice', () => {
  // Arms `full` and `part` have 4 slices of 2 samples at 0.25 each; `part` lost the second sample of one slice (an errored unit).
  const verdicts = [];
  const results = [];
  for (const arm of ['full', 'part']) {
    for (let i = 0; i < 4; i += 1) {
      const sliceId = `cost-${i}`;
      verdicts.push({ pairId: `${sliceId}|${arm}|1`, sliceId, role: ROLE, kind: 'test-write', arm, sample: 1, decidedBy: 'code', verdict: 'same', newDefect: false, promptHash: null, model: null, usd: 0, at: AT });
      for (const sample of [1, 2]) {
        if (arm === 'part' && i === 0 && sample === 2) continue;
        results.push({ sliceId, arm, sample, action: [], usage: null, usd: 0.25, at: AT });
      }
    }
  }
  const report = buildReport({ verdicts, results, gold: [], judge: JUDGE, at: AT });
  const full = row(report, `${ROLE}/full/all`);
  const part = row(report, `${ROLE}/part/all`);
  assert.equal(full.runs, 8);
  assert.equal(part.runs, 7);
  assert.equal(full.usdPerSlice, 0.5);
  near(part.usdPerSlice, full.usdPerSlice);
  // 0 runs: no cost per slice
  const none = buildReport({ verdicts: verdicts.filter((v) => v.arm === 'full'), results: [], gold: [], judge: JUDGE, at: AT });
  assert.equal(row(none, `${ROLE}/full/all`).runs, 0);
  assert.equal(row(none, `${ROLE}/full/all`).usdPerSlice, null);
});

test('buildReport: floor is on every row of the role; decision only on pooled rows of other arms', () => {
  const report = buildReport(fixture());
  const kindRow = row(report, `${ROLE}/low/test-write`);
  assert.equal(kindRow.kind, 'test-write');
  near(kindRow.floor, 0.05);
  assert.equal(kindRow.decision, null);
  const base = row(report, `${ROLE}/control-b/all`);
  near(base.floor, 0.05);
  assert.equal(base.decision, null);
  const control = row(report, `${ROLE}/control/all`);
  assert.equal(control.pairs, 0);
  assert.equal(control.slices, 40);
  assert.equal(control.usdPerSlice, 1);
  assert.equal(control.agreement, null);
  assert.equal(control.worse, null);
  assert.equal(control.worseCI, null);
  assert.equal(control.newDefect, null);
  assert.equal(control.decision, null);
  // the gold role has a control-b arm only; its floor is its own
  assert.equal(row(report, 'gold-role/control-b/all').decision, null);
});

test('buildReport: 39 pairs are insufficient', () => {
  const report = buildReport(fixture({ lowPairs: 39 }));
  const pooled = row(report, `${ROLE}/low/all`);
  assert.equal(pooled.pairs, 39);
  assert.equal(pooled.decision, 'insufficient');
  assert.match(pooled.reason, /pairs 39 < 40/);
});

test('buildReport: an unusable judge makes every decision insufficient and corrects no rate', () => {
  const report = buildReport(fixture({ withGold: false }));
  assert.equal(report.judge.usable, false);
  assert.equal(typeof report.judge.reason, 'string');
  const pooled = row(report, `${ROLE}/low/all`);
  assert.equal(pooled.decision, 'insufficient');
  assert.equal(pooled.reason, 'judge unusable');
  assert.equal(pooled.worseRaw, 0.05);
  assert.equal(pooled.worse, null);
  assert.equal(pooled.worseCI, null);
  assert.equal(pooled.floor, null);
  for (const r of report.rows) assert.ok(r.decision === null || r.decision === 'insufficient', r.id);
});

test('buildReport: an arm whose upper bound passes the floor margin or that adds defects is inferior', () => {
  const wide = row(buildReport(fixture({ lowWorse: 12 })), `${ROLE}/low/all`);
  assert.equal(wide.decision, 'inferior');
  assert.match(wide.reason, /upper/);
  const defects = row(buildReport(fixture({ lowDefects: 3 })), `${ROLE}/low/all`);
  assert.equal(defects.newDefect, 3 / 40);
  assert.equal(defects.decision, 'inferior');
  assert.match(defects.reason, /newDefect/);
});

test('buildReport: an arm without a control-b baseline is insufficient, naming the baseline', () => {
  const input = fixture();
  input.verdicts = input.verdicts.filter((v) => !(v.arm === 'control-b' && v.role === ROLE));
  input.results = input.results.filter((r) => !(r.arm === 'control-b' && String(r.sliceId).startsWith(ROLE)));
  const pooled = row(buildReport(input), `${ROLE}/low/all`);
  assert.equal(pooled.floor, null);
  assert.equal(pooled.decision, 'insufficient');
  assert.match(pooled.reason, /control-b/);
});

test('buildReport: ties are counted apart and judge rows under another hash are ignored', () => {
  const input = fixture();
  input.verdicts.push({ pairId: 'x|low|1', sliceId: 'x', role: ROLE, kind: 'test-write', arm: 'low', sample: 1, decidedBy: 'judge', verdict: 'worse', newDefect: true, promptHash: 'other', at: AT });
  input.verdicts.push({ pairId: 'y|low|1', sliceId: 'y', role: ROLE, kind: 'test-write', arm: 'low', sample: 1, decidedBy: 'code', verdict: 'tie', newDefect: false, at: AT });
  const pooled = row(buildReport(input), `${ROLE}/low/all`);
  assert.equal(pooled.pairs, 40);
  assert.equal(pooled.ties, 1);
  assert.equal(pooled.worseRaw, 0.05);
});

// A judge with tpr = tnr = 0.9: 20 gold positives (18 judged worse) and 20 gold negatives (18 judged not-worse).
function ninetyGold() {
  const gold = [];
  const verdicts = [];
  for (let i = 0; i < 40; i += 1) {
    const positive = i < 20;
    const sliceId = `g90-${i}`;
    const pairId = `${sliceId}|control-b|1`;
    const agrees = positive ? i < 18 : i < 38;
    gold.push({ pairId, label: positive ? 'worse' : 'fine', at: AT });
    verdicts.push({
      pairId, sliceId, role: 'gold-role', kind: 'test-write', arm: 'control-b', sample: 1, decidedBy: 'judge',
      verdict: positive === agrees ? 'worse' : 'not-worse', newDefect: false, promptHash: HASH, model: JUDGE.model, usd: 0.1, at: AT,
    });
  }
  return { gold, verdicts };
}

// `arm` of `role`: `code` code-decided same pairs, then `judged` judge-decided pairs of which the first `worse` are worse.
function mixedArm(arm, { code, judged, worse, role = 'mix-role' }) {
  const verdicts = [];
  const results = [];
  for (let i = 0; i < code + judged; i += 1) {
    const sliceId = `${role}-${i}`;
    const byCode = i < code;
    verdicts.push({
      pairId: `${sliceId}|${arm}|1`, sliceId, role, kind: 'test-write', arm, sample: 1, decidedBy: byCode ? 'code' : 'judge',
      verdict: byCode ? 'same' : (i - code < worse ? 'worse' : 'not-worse'), newDefect: false,
      promptHash: byCode ? null : HASH, model: byCode ? null : JUDGE.model, usd: 0, at: AT,
    });
    results.push({ sliceId, arm, sample: 1, action: [], usage: null, usd: 0.5, at: AT });
  }
  return { verdicts, results };
}

test('buildReport: the corrected worse rate and its bounds are over the judge-graded pairs, scaled to all pairs', () => {
  // 40 pairs: 20 code-decided same, 20 judged with 6 worse; judge tpr = tnr = 0.9. Hand computed: judged rate 6/20 = 0.3, corrected
  // (0.3 + 0.9 - 1) / 0.8 = 0.25; Wilson 90% of 6/20 = [0.16385, 0.48383] -> corrected [0.0798, 0.4798]; all scaled by 20/40.
  const low = mixedArm('low', { code: 20, judged: 20, worse: 6 });
  const base = mixedArm('control-b', { code: 20, judged: 20, worse: 6 });
  const g = ninetyGold();
  const report = buildReport({ verdicts: [...low.verdicts, ...base.verdicts, ...g.verdicts], results: [...low.results, ...base.results], gold: g.gold, judge: JUDGE, at: AT });
  near(report.judge.tpr, 0.9);
  near(report.judge.tnr, 0.9);
  const pooled = row(report, 'mix-role/low/all');
  assert.equal(pooled.pairs, 40);
  assert.equal(pooled.worseRaw, 6 / 40);
  near(pooled.worse, 0.125);
  assert.ok(Math.abs(pooled.worseCI[0] - 0.0399) < 0.0005, `lower ${pooled.worseCI[0]}`);
  assert.ok(Math.abs(pooled.worseCI[1] - 0.2399) < 0.0005, `upper ${pooled.worseCI[1]}`);
  near(pooled.floor, 0.125);
  near(row(report, 'mix-role/control-b/all').worse, 0.125);
});

test('buildReport: an arm whose pairs were all decided by code has a worse rate of 0 and bounds [0, 0]', () => {
  const low = mixedArm('low', { code: 5, judged: 0, worse: 0 });
  const g = perfectGold();
  const report = buildReport({ verdicts: [...low.verdicts, ...g.verdicts], results: low.results, gold: g.gold, judge: JUDGE, at: AT });
  const pooled = row(report, 'mix-role/low/all');
  assert.equal(pooled.pairs, 5);
  assert.equal(pooled.worseRaw, 0);
  assert.equal(pooled.worse, 0);
  assert.deepEqual(pooled.worseCI, [0, 0]);
});

// ---- the command

function setup({ withGold = true, lowPairs = 40, rows = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slices-report-'));
  const evals = join(root, 'evals');
  const slices = join(evals, 'slices');
  mkdirSync(slices, { recursive: true });
  const judgeFile = join(root, 'judge.md');
  writeFileSync(judgeFile, `---\nmodel: ${JUDGE.model}\n---\nJUDGE BODY ${SENTINEL}\n`);
  const hash = loadSliceJudge(judgeFile).hash;
  const input = fixture({ withGold, lowPairs });
  const retag = (v) => (v.promptHash === HASH ? { ...v, promptHash: hash } : v);
  const lines = (list) => list.map((x) => `${JSON.stringify(x)}\n`).join('');
  if (rows) writeFileSync(join(slices, 'verdicts.jsonl'), lines(input.verdicts.map(retag)));
  writeFileSync(join(slices, 'results.jsonl'), lines(input.results));
  if (withGold) writeFileSync(join(slices, 'gold.jsonl'), lines(input.gold));
  const env = { TRIQUAL_EVALS_DIR: evals, HOME: root };
  async function run(argv, extra = {}) {
    let out = '';
    let err = '';
    const code = await main(argv, { env, home: root, judgeFile, now: () => NOW, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, ...extra });
    return { code, out, err };
  }
  return { run, reports: join(slices, 'reports'), judgeFile };
}

test('command: writes <reports>/<at>.json at 0600 and prints one line per row', async () => {
  const s = setup();
  const r = await s.run([]);
  assert.equal(r.code, 0, r.err);
  const files = readdirSync(s.reports);
  assert.deepEqual(files, ['2026-12-11T09-30-00.000Z.json']);
  const file = join(s.reports, files[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(s.reports).mode & 0o777, 0o700);
  const report = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(report.at, AT);
  assert.equal(report.rows.length, r.out.trim().split('\n').length);
  assert.ok(r.out.includes(`${ROLE}/low/all slices 40 pairs 40 agree 0.95 worse 0.05 [0.017, 0.14] newDefect 0 usd/slice 0.25 floor 0.05 non-inferior\n`), r.out);
  assert.ok(r.out.includes(`${ROLE}/control/all slices 40 pairs 0 agree n/a worse n/a [n/a, n/a] newDefect n/a usd/slice 1 floor 0.05\n`), r.out);
  assert.ok(!r.out.includes(SENTINEL) && !r.err.includes(SENTINEL));
});

test('command: --json prints the report that was written', async () => {
  const s = setup();
  const r = await s.run(['--json']);
  assert.equal(r.code, 0, r.err);
  const written = JSON.parse(readFileSync(join(s.reports, readdirSync(s.reports)[0]), 'utf8'));
  assert.deepEqual(JSON.parse(r.out), written);
});

test('command: an unusable judge reports insufficient decisions and still exits 0', async () => {
  const s = setup({ withGold: false });
  const r = await s.run(['--json']);
  assert.equal(r.code, 0, r.err);
  const report = JSON.parse(r.out);
  assert.equal(report.judge.usable, false);
  assert.equal(report.rows.find((x) => x.id === `${ROLE}/low/all`).decision, 'insufficient');
});

test('command: no verdicts exits 1 and writes no report; usage errors exit 2', async () => {
  const s = setup({ rows: false });
  const none = await s.run([]);
  assert.equal(none.code, 1);
  assert.match(none.err, /no verdicts/);
  assert.throws(() => readdirSync(s.reports));
  const bad = await setup().run(['--nope']);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /usage/);
  const help = await setup().run(['--help']);
  assert.equal(help.code, 0);
  const unreadable = await setup().run([], { judgeFile: join(tmpdir(), 'no-such-judge.md') });
  assert.equal(unreadable.code, 2);
});
