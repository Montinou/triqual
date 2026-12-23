import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../cli/eval-score.mjs';
import { main as evalMain } from '../cli/eval.mjs';
import { baselineVersion, currentVersion, scoreCategory } from '../cli/lib/eval-score.mjs';
import { loadJudgePrompt } from '../cli/lib/eval-judge.mjs';
import { splitOf } from '../cli/lib/eval-validate.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'cm-score-'));
const mode = (f) => statSync(f).mode & 0o777;
const lines = (f) => readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l));

// Fixture session ids with a known split: random-stratum ids found by computing splitOf, stratified ones are train.
const ids = { dev: [], test: [] };
for (let i = 0; ids.dev.length < 44 || ids.test.length < 4; i += 1) {
  const id = `sess-${i}`;
  const s = splitOf(id, 'random');
  if (ids[s].length < 44) ids[s].push(id);
}
const trainIds = ['tr-0', 'tr-1'];
for (const id of trainIds) assert.equal(splitOf(id, 'cost'), 'train');
let devCursor = 0;
const nextDev = () => ids.dev[devCursor++];

const CAT = { id: 'repeat-ask', check: 'judge' };
// The score rows before this run: the newest one is v1, the version the current v2 replaced.
const PREV = [{ category: CAT.id, version: 'v1' }];

// spec: [{ id, positive, v1, v2, stratum? }] -> the inputs of scoreCategory. v1/v2: the verdict under 'v1'/'v2' or undefined.
// Each session is labeled and has an owner ruling of the same truth.
function build(specs, scores = PREV, revisions = []) {
  const sample = []; const labels = []; const labelCategories = new Map(); const judgments = []; const rulings = new Map();
  for (const s of specs) {
    sample.push({ sessionId: s.id, stratum: s.stratum ?? 'random' });
    labels.push({ sessionId: s.id });
    labelCategories.set(s.id, s.positive ? [CAT.id] : []);
    rulings.set(`${s.id}\0${CAT.id}`, { present: s.positive, source: 'owner' });
  }
  for (const v of ['v1', 'v2']) {
    for (const s of specs) if (s[v] !== undefined) judgments.push({ sessionId: s.id, category: CAT.id, result: s[v], promptHash: v });
  }
  return { category: CAT, sample, labels, labelCategories, judgments, rulings, version: 'v2', scores, revisions };
}
const dev = (positive, v1, v2) => ({ id: nextDev(), positive, v1, v2 });
const reset = () => { devCursor = 0; };

test('a newer version is compared on the dev sessions judged under both, previous.n counts only those', () => {
  reset();
  const specs = [
    dev(true, 'pass', 'fail'), // the newer version fixes this miss
    dev(true, 'fail', 'fail'),
    dev(false, 'pass', 'pass'),
    dev(false, 'pass', 'pass'),
    dev(false, undefined, 'pass'), // judged under the newer version only
  ];
  const r = scoreCategory(build(specs));
  assert.equal(r.category, 'repeat-ask');
  assert.equal(r.check, 'judge');
  assert.equal(r.version, 'v2');
  assert.equal(r.previous.version, 'v1');
  assert.equal(r.previous.n, 4);
  assert.deepEqual(r.previous.previous, { tp: 1, fn: 1, tn: 2, fp: 0, balanced: 0.75 });
  assert.deepEqual(r.previous.current, { tp: 2, fn: 0, tn: 2, fp: 0, balanced: 1 });
  assert.equal(r.verdict, 'not-enough-data');
  assert.equal(r.previous.ci, null);
  assert.equal(r.dev.tp + r.dev.fn + r.dev.tn + r.dev.fp, 5);
});

// `caught` of 5 positives answered right and `alarms` of 30 negatives answered wrong, under each version: above the floor of
// 5 per label, so the verdict is the interval's.
const skewed = (before, after) => [
  ...Array.from({ length: 5 }, (_, i) => dev(true, i < before.caught ? 'fail' : 'pass', i < after.caught ? 'fail' : 'pass')),
  ...Array.from({ length: 30 }, (_, i) => dev(false, i < before.alarms ? 'fail' : 'pass', i < after.alarms ? 'fail' : 'pass')),
];
const correct = (c) => c.tp + c.tn;

test('equal counts of correct verdicts with a lower balanced rate are worse: the balanced rate decides, not the count', () => {
  reset();
  const r = scoreCategory(build(skewed({ caught: 5, alarms: 8 }, { caught: 0, alarms: 3 })));
  assert.equal(correct(r.previous.previous), 27);
  assert.equal(correct(r.previous.current), 27);
  assert.equal(r.previous.previous.balanced, (1 + 22 / 30) / 2);
  assert.equal(r.previous.current.balanced, (0 + 27 / 30) / 2);
  assert.equal(r.verdict, 'worse');
});

test('fewer correct verdicts with a higher balanced rate are better', () => {
  reset();
  const r = scoreCategory(build(skewed({ caught: 0, alarms: 0 }, { caught: 5, alarms: 8 })));
  assert.deepEqual(r.previous.previous, { tp: 0, fn: 5, tn: 30, fp: 0, balanced: 0.5 });
  assert.deepEqual(r.previous.current, { tp: 5, fn: 0, tn: 22, fp: 8, balanced: (1 + 22 / 30) / 2 });
  assert.ok(correct(r.previous.current) < correct(r.previous.previous));
  assert.equal(r.verdict, 'better');
});

test('more correct verdicts with a lower balanced rate are worse', () => {
  reset();
  const r = scoreCategory(build(skewed({ caught: 5, alarms: 8 }, { caught: 0, alarms: 0 })));
  assert.deepEqual(r.previous.previous, { tp: 5, fn: 0, tn: 22, fp: 8, balanced: (1 + 22 / 30) / 2 });
  assert.deepEqual(r.previous.current, { tp: 0, fn: 5, tn: 30, fp: 0, balanced: 0.5 });
  assert.ok(correct(r.previous.current) > correct(r.previous.previous));
  assert.equal(r.verdict, 'worse');
});

test('the test split of a score counts owner rulings only, dev keeps the labels', () => {
  reset();
  const input = build([dev(true, undefined, 'fail'), { id: ids.test[0], positive: false, v2: 'fail' }]);
  assert.equal(scoreCategory(input).test.fp, 1);
  const unruled = scoreCategory({ ...input, rulings: new Map() });
  assert.deepEqual([unruled.test.tp, unruled.test.fn, unruled.test.tn, unruled.test.fp, unruled.test.undecided], [0, 0, 0, 0, 0]);
  assert.equal(unruled.dev.tp, 1);
});

test('a train session and a test session that differ between versions do not change previous', () => {
  reset();
  const base = [dev(true, 'pass', 'fail'), dev(false, 'pass', 'pass')];
  const without = scoreCategory(build(base));
  const extra = [
    { id: trainIds[0], positive: true, v1: 'fail', v2: 'pass', stratum: 'cost' },
    { id: ids.test[0], positive: false, v1: 'pass', v2: 'fail' },
  ];
  const withExtra = scoreCategory(build([...base, ...extra]));
  assert.deepEqual(withExtra.previous, without.previous);
  assert.equal(withExtra.verdict, without.verdict);
  assert.equal(withExtra.train.fn, 1);
  assert.equal(withExtra.test.fp, 1);
  assert.equal(typeof withExtra.test.usable, 'boolean');
  assert.equal('usable' in withExtra.dev, false);
  assert.equal('positives' in withExtra.dev, false);
});

test('no earlier score row is first', () => {
  reset();
  const r = scoreCategory(build([dev(true, undefined, 'fail'), dev(false, undefined, 'pass')], []));
  assert.equal(r.verdict, 'first');
  assert.equal(r.previous, null);
  assert.equal(r.dev.tp, 1);
  assert.equal(r.dev.tn, 1);
});

test('an unchanged prompt is unchanged although a rejected rewrite is the latest other hash', () => {
  reset();
  const scores = [{ category: CAT.id, version: 'v2' }, { category: CAT.id, version: 'bad' }];
  const revisions = [{ category: CAT.id, to: 'bad', kept: false }];
  const input = build([dev(true, 'pass', 'fail'), dev(false, 'pass', 'pass')], scores, revisions);
  assert.equal(baselineVersion({ category: CAT.id, scores, revisions }), 'v2');
  const r = scoreCategory(input);
  assert.equal(r.verdict, 'unchanged');
  assert.equal(r.previous, null);
});

test('a revision that changed nothing (to equal to from) does not reject the version in use', () => {
  reset();
  const scores = [{ category: CAT.id, version: 'v1' }, { category: CAT.id, version: 'v2' }];
  const revisions = [{ category: CAT.id, from: 'v2', to: 'v2', kept: false }];
  assert.equal(baselineVersion({ category: CAT.id, scores, revisions }), 'v2');
  const r = scoreCategory(build([dev(true, 'pass', 'fail'), dev(false, 'pass', 'pass')], scores, revisions));
  assert.equal(r.verdict, 'unchanged');
});

test('fewer than 5 shared dev sessions of either label are not enough data', () => {
  reset();
  const specs = [
    ...Array.from({ length: 4 }, () => dev(true, 'pass', 'fail')),
    ...Array.from({ length: 20 }, () => dev(false, 'pass', 'pass')),
  ];
  const r = scoreCategory(build(specs));
  assert.equal(r.verdict, 'not-enough-data');
  assert.equal(r.previous.ci, null);
});

test('clear gains are better and clear losses worse', () => {
  reset();
  const gains = [...Array.from({ length: 20 }, () => dev(true, 'pass', 'fail')), ...Array.from({ length: 20 }, () => dev(false, 'pass', 'pass'))];
  const better = scoreCategory(build(gains));
  assert.equal(better.verdict, 'better');
  assert.ok(better.previous.ci[0] > 0 && better.previous.ci[1] > 0, String(better.previous.ci));
  reset();
  const losses = [...Array.from({ length: 20 }, () => dev(true, 'fail', 'pass')), ...Array.from({ length: 20 }, () => dev(false, 'pass', 'pass'))];
  const worse = scoreCategory(build(losses));
  assert.equal(worse.verdict, 'worse');
  assert.ok(worse.previous.ci[0] < 0 && worse.previous.ci[1] < 0, String(worse.previous.ci));
});

test('one gain in 20 positives and 20 negatives is not enough data: the interval reaches 0', () => {
  reset();
  const specs = [
    dev(true, 'pass', 'fail'),
    ...Array.from({ length: 19 }, () => dev(true, 'fail', 'fail')),
    ...Array.from({ length: 20 }, () => dev(false, 'pass', 'pass')),
  ];
  const r = scoreCategory(build(specs));
  assert.ok(r.previous.current.balanced > r.previous.previous.balanced);
  assert.notEqual(r.previous.ci, null);
  assert.equal(r.previous.ci[0], 0);
  assert.ok(r.previous.ci[1] > 0);
  assert.equal(r.verdict, 'not-enough-data');
});

test('answering unknown more often is never better', () => {
  reset();
  // The current version answers undecided where the previous one answered right.
  const unknown = [...Array.from({ length: 20 }, () => dev(true, 'fail', 'undecided')), ...Array.from({ length: 20 }, () => dev(false, 'pass', 'undecided'))];
  assert.equal(scoreCategory(build(unknown)).verdict, 'worse');
});

// Three versions: explicit judgment lines in file order, over dev sessions (labeled, positive or not) and a train one.
function build3(specs, judgments, scores = []) {
  const sample = []; const labels = []; const labelCategories = new Map();
  for (const s of specs) {
    sample.push({ sessionId: s.id, stratum: s.stratum ?? 'random' });
    labels.push({ sessionId: s.id });
    labelCategories.set(s.id, s.positive ? [CAT.id] : []);
  }
  return { category: CAT, sample, labels, labelCategories, judgments: judgments.map(([id, version, result]) => ({ sessionId: id, category: CAT.id, result, promptHash: version })), version: 'v2', scores };
}

test('the baseline is the newest scored version: one judged on train sessions only has no shared dev session, so n is 0', () => {
  reset();
  const a = dev(true, undefined, undefined); const b = dev(false, undefined, undefined);
  const t = { id: trainIds[0], positive: true, stratum: 'cost' };
  const r = scoreCategory(build3([a, b, t], [
    [a.id, 'v0', 'pass'], [b.id, 'v0', 'pass'],
    [t.id, 'v1', 'fail'], // the newest scored version: train only
    [a.id, 'v2', 'fail'], [b.id, 'v2', 'pass'],
  ], [{ category: CAT.id, version: 'v0' }, { category: CAT.id, version: 'v1' }]));
  assert.equal(r.previous.version, 'v1');
  assert.equal(r.previous.n, 0);
  assert.equal(r.verdict, 'not-enough-data');
});

test('a dev session that is not labeled does not count as a shared session', () => {
  reset();
  const a = dev(true, undefined, undefined); const b = dev(false, undefined, undefined);
  const input = build3([a, b], [[a.id, 'v1', 'fail'], [a.id, 'v2', 'fail'], [b.id, 'v1', 'pass'], [b.id, 'v2', 'pass']], [{ category: CAT.id, version: 'v1' }]);
  input.labels = input.labels.filter((l) => l.sessionId !== a.id);
  const r = scoreCategory(input);
  assert.equal(r.previous.n, 1);
  assert.equal(r.verdict, 'not-enough-data');
});

// Three versions in file order A, B, C (current), each judged on the same labeled dev sessions. B measures worse than A;
// C measures better than B and the same as A. The score rows name A and then B.
function threeVersions() {
  reset();
  const p1 = dev(true, undefined, undefined); const p2 = dev(true, undefined, undefined);
  const n1 = dev(false, undefined, undefined); const n2 = dev(false, undefined, undefined);
  const rows = [];
  const under = (v, verdicts) => [p1, p2, n1, n2].forEach((s, i) => rows.push([s.id, v, verdicts[i]]));
  under('A', ['fail', 'fail', 'pass', 'pass']);
  under('B', ['pass', 'fail', 'pass', 'pass']); // B misses one failure: worse than A
  under('C', ['fail', 'fail', 'pass', 'pass']);
  const input = build3([p1, p2, n1, n2], rows, [{ category: CAT.id, version: 'A' }, { category: CAT.id, version: 'B' }]);
  input.version = 'C';
  return input;
}

test('with no --against the comparison is with the newest scored version, B, which measured worse than A', () => {
  const r = scoreCategory(threeVersions());
  assert.equal(r.previous.version, 'B');
  assert.deepEqual(r.previous.previous, { tp: 1, fn: 1, tn: 2, fp: 0, balanced: 0.75 });
  assert.equal(r.verdict, 'not-enough-data');
});

test('against names the version to compare with: A, in place of the newest scored version', () => {
  const r = scoreCategory({ ...threeVersions(), against: 'A' });
  assert.equal(r.previous.version, 'A');
  assert.equal(r.previous.n, 4);
  assert.deepEqual(r.previous.previous, { tp: 2, fn: 0, tn: 2, fp: 0, balanced: 1 });
  assert.deepEqual(r.previous.current, { tp: 2, fn: 0, tn: 2, fp: 0, balanced: 1 });
  assert.equal(r.verdict, 'not-enough-data');
});

test('against a version with no labeled dev session decided under both has n 0 and is not enough data', () => {
  const input = threeVersions();
  input.judgments.push({ sessionId: trainIds[0], category: CAT.id, result: 'pass', promptHash: 'Z' }); // Z: a train session only
  const r = scoreCategory({ ...input, against: 'Z' });
  assert.equal(r.previous.version, 'Z');
  assert.equal(r.previous.n, 0);
  assert.equal(r.verdict, 'not-enough-data');
  const none = scoreCategory({ ...threeVersions(), against: 'never-judged' });
  assert.equal(none.previous.n, 0);
  assert.equal(none.verdict, 'not-enough-data');
});

test('currentVersion is the judge prompt hash for a judge category and the version or checkVersion for a code one', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'repeat-ask.md'), '---\nmodel: claude-sonnet-4-5-20250929\n---\nJudge it.\n');
  assert.equal(currentVersion({ id: 'repeat-ask', check: 'judge' }, { judgesDir: dir }), loadJudgePrompt(join(dir, 'repeat-ask.md')).hash);
  assert.equal(currentVersion({ id: 'owner-chased-progress', check: 'code' }, { judgesDir: dir, version: 'cv1' }), 'cv1');
  assert.match(currentVersion({ id: 'owner-chased-progress', check: 'code' }, { judgesDir: dir }), /^[0-9a-f]{16}$/);
});

// ---- the command

const TAXONOMY = {
  judgeExclude: [],
  categories: [
    { id: 'owner-chased-progress', name: 'Owner chased progress', definition: 'The owner asked whether anything was happening.', examples: ['e1', 'e2', 'e3'], check: 'code' },
    { id: 'repeat-ask', name: 'Repeated request', definition: 'The owner had to say the same thing twice.', examples: ['e1', 'e2', 'e3'], check: 'judge' },
  ],
};

function fixture({ judgeVersions = 2 } = {}) {
  const base = tmp();
  const evals = join(base, 'evals');
  const judges = join(base, 'judges');
  mkdirSync(join(evals, 'review'), { recursive: true });
  mkdirSync(join(evals, 'judgments'), { recursive: true });
  mkdirSync(judges, { recursive: true });
  const judgeFile = join(judges, 'repeat-ask.md');
  writeFileSync(judgeFile, '---\nmodel: claude-sonnet-4-5-20250929\n---\nJudge the repeat.\n');
  const hash = loadJudgePrompt(judgeFile).hash;
  const [d1, d2] = ids.dev;
  writeFileSync(join(evals, 'review', 'sample.jsonl'), [d1, d2].map((id) => `${JSON.stringify({ sessionId: id, stratum: 'random' })}\n`).join(''));
  writeFileSync(join(evals, 'review', 'labels.jsonl'), [d1, d2].map((id) => `${JSON.stringify({ sessionId: id })}\n`).join(''));
  writeFileSync(join(evals, 'label-categories.jsonl'), [
    ...['e1', 'e2', 'e3'].map((id) => ({ sessionId: id, categories: [] })),
    { sessionId: d1, categories: ['repeat-ask', 'owner-chased-progress'] },
    { sessionId: d2, categories: [] },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(evals, 'taxonomy.json'), JSON.stringify(TAXONOMY));
  const rows = (cat, hashes) => hashes.flatMap((h, k) => [
    { sessionId: d1, category: cat, result: k === hashes.length - 1 ? 'fail' : 'pass', promptHash: h },
    { sessionId: d2, category: cat, result: 'pass', promptHash: h },
  ]);
  const judgeHashes = judgeVersions === 2 ? ['old-judge', hash] : [hash];
  writeFileSync(join(evals, 'judgments', 'repeat-ask.jsonl'), rows('repeat-ask', judgeHashes).map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(evals, 'judgments', 'owner-chased-progress.jsonl'), rows('owner-chased-progress', ['c1']).map((r) => `${JSON.stringify(r)}\n`).join(''));
  const env = { HOME: join(base, 'home'), TRIQUAL_EVALS_DIR: evals };
  return { base, evals, judges, env, out: join(evals, 'scores.jsonl') };
}

function run(argv, f, extra = {}) {
  let out = ''; let err = '';
  const p = main(argv, {
    env: f.env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
    now: () => new Date('2026-11-16T12:00:00Z'), judgesDir: f.judges, version: 'c1', ...extra,
  });
  return p.then((code) => ({ code, out, err }));
}

const pluginVersion = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version;

test('score prints a table and a dev line per category and appends one scores.jsonl line per category, 0600', async () => {
  const f = fixture();
  writeFileSync(f.out, `${JSON.stringify({ category: 'repeat-ask', version: 'old-judge' })}\n`); // the newest score row before this run
  const r = await run([], f);
  assert.equal(r.code, 0);
  const rows = lines(f.out).slice(1);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((x) => x.category), ['owner-chased-progress', 'repeat-ask']);
  for (const x of rows) {
    assert.equal(x.pluginVersion, pluginVersion);
    assert.equal(x.at, '2026-11-16T12:00:00.000Z');
    assert.ok(['train', 'dev', 'test'].every((k) => k in x));
  }
  assert.equal(rows[0].verdict, 'first');
  assert.equal(rows[0].version, 'c1');
  assert.equal(rows[1].verdict, 'not-enough-data');
  assert.equal(rows[1].previous.version, 'old-judge');
  assert.equal(mode(f.out), 0o600);
  const text = r.out.split('\n');
  assert.ok(text.includes('dev: first'));
  assert.ok(text.some((l) => /^dev: previous 0\.500 \(1\/2\), current 1\.000 \(2\/2\): not-enough-data$/.test(l)));
  for (const split of ['train', 'dev', 'test']) assert.ok(text.some((l) => /^repeat-ask\s/.test(l) && new RegExp(`\\s${split}\\s`).test(l)));
  assert.doesNotMatch(r.out, /Judge the repeat/);
});

test('a second run appends again and keeps the earlier lines', async () => {
  const f = fixture();
  await run([], f);
  await run([], f);
  assert.equal(lines(f.out).length, 4);
});

test('a torn line in scores.jsonl is skipped: the newest whole row names the baseline, which is then unchanged', async () => {
  const f = fixture();
  const hash = loadJudgePrompt(join(f.judges, 'repeat-ask.md')).hash;
  writeFileSync(f.out, `${JSON.stringify({ category: 'repeat-ask', version: hash })}\n{"category":"repeat-ask","vers`);
  const r = await run(['--category', 'repeat-ask'], f);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^dev: unchanged$/m);
});

test('--category scores one category; a single judge version prints first', async () => {
  const f = fixture({ judgeVersions: 1 });
  const r = await run(['--category', 'repeat-ask'], f);
  assert.equal(r.code, 0);
  assert.equal(lines(f.out).length, 1);
  assert.equal(lines(f.out)[0].verdict, 'first');
  assert.match(r.out, /^dev: first$/m);
});

test('usage errors exit 2 and --help prints the usage; eval discovers the command', async () => {
  const f = fixture();
  assert.equal((await run(['--bogus'], f)).code, 2);
  assert.equal((await run(['--category', 'nope-nope'], f)).code, 2);
  assert.equal((await run(['--category', 'Bad Id'], f)).code, 2);
  const h = await run(['--help'], f);
  assert.equal(h.code, 0);
  assert.match(h.out, /triqual eval score/);
  let out = '';
  assert.equal(await evalMain(['--help'], { stdout: { write: (s) => { out += s; } }, stderr: { write() {} } }), 0);
  assert.match(out, /\bscore\b/);
});

test('no sample exits 1 and writes nothing', async () => {
  const f = fixture();
  writeFileSync(join(f.evals, 'review', 'sample.jsonl'), '');
  const r = await run([], f);
  assert.equal(r.code, 1);
  assert.throws(() => statSync(f.out));
});

test('score counts the test split from the owner rulings of rulings.jsonl', async () => {
  const f = fixture();
  const hash = loadJudgePrompt(join(f.judges, 'repeat-ask.md')).hash;
  const [t1, t2] = ids.test;
  const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  writeFileSync(join(f.evals, 'review', 'sample.jsonl'), jsonl([t1, t2].map((sessionId) => ({ sessionId, stratum: 'random' }))));
  writeFileSync(join(f.evals, 'judgments', 'repeat-ask.jsonl'), jsonl([t1, t2].map((sessionId) => ({ sessionId, category: 'repeat-ask', result: 'fail', promptHash: hash }))));
  writeFileSync(join(f.evals, 'rulings.jsonl'), jsonl([
    { sessionId: t1, category: 'repeat-ask', present: true, source: 'owner' },
    { sessionId: t2, category: 'repeat-ask', present: true, source: 'referee' },
  ]));
  const r = await run(['--category', 'repeat-ask'], f);
  assert.equal(r.code, 0, r.err);
  const { test: split } = lines(f.out)[0];
  assert.deepEqual([split.tp, split.fn, split.tn, split.fp, split.undecided], [1, 0, 0, 0, 0]);
});

// ---- --against on the command

// The score rows before the run: vA, then vB (the newest). The current version is vC, the prompt's hash.
const seedScores = (f) => writeFileSync(f.out, [{ category: 'repeat-ask', version: 'vA' }, { category: 'repeat-ask', version: 'vB' }].map((r) => `${JSON.stringify(r)}\n`).join(''));

function threeVersionFixture() {
  const f = fixture();
  const hash = loadJudgePrompt(join(f.judges, 'repeat-ask.md')).hash;
  const [d1, d2] = ids.dev;
  const rows = [
    [d1, 'vA', 'fail'], [d2, 'vA', 'pass'], // A: both right
    [d1, 'vB', 'pass'], [d2, 'vB', 'pass'], // B: misses the failure
    [d1, hash, 'fail'], [d2, hash, 'pass'], // C, the current one: both right
  ].map(([sessionId, promptHash, result]) => `${JSON.stringify({ sessionId, category: 'repeat-ask', result, promptHash })}\n`).join('');
  writeFileSync(join(f.evals, 'judgments', 'repeat-ask.jsonl'), rows);
  return { ...f, hash };
}

test('--against compares with that version, where no flag compares with the newest score row', async () => {
  const f = threeVersionFixture();
  seedScores(f);
  const plain = await run(['--category', 'repeat-ask'], f);
  assert.equal(plain.code, 0);
  assert.match(plain.out, /^dev: previous 0\.500 \(1\/2\), current 1\.000 \(2\/2\): not-enough-data$/m);
  const against = await run(['--category', 'repeat-ask', '--against', 'vA'], f);
  assert.equal(against.code, 0);
  assert.match(against.out, /^dev: previous 1\.000 \(2\/2\), current 1\.000 \(2\/2\): not-enough-data$/m);
  const written = lines(f.out).slice(2);
  assert.equal(written.length, 2);
  assert.equal(written[1].previous.version, 'vA');
  assert.equal(written[1].verdict, 'not-enough-data');
});

test('--against a version that shares no dev session has n 0 and is not enough data', async () => {
  const f = threeVersionFixture();
  seedScores(f);
  const r = await run(['--category', 'repeat-ask', '--against=vNone'], f);
  assert.equal(r.code, 0);
  assert.match(r.out, /^dev: previous n\/a \(0\/0\), current n\/a \(0\/0\): not-enough-data$/m);
  assert.equal(lines(f.out).at(-1).previous.n, 0);
});

test('--against without --category is a usage error, exit 2, and the usage text names it', async () => {
  const f = threeVersionFixture();
  const r = await run(['--against', 'vA'], f);
  assert.equal(r.code, 2);
  assert.match(r.err, /--against needs --category/);
  assert.match(r.err, /triqual eval score \[--category <id>\] \[--against <version>\]/);
  assert.throws(() => statSync(f.out));
});

test('--against the current version is an error, exit 2 like the other argument errors, and nothing is written', async () => {
  const f = threeVersionFixture();
  const r = await run(['--category', 'repeat-ask', '--against', f.hash], f);
  assert.equal(r.code, 2);
  assert.match(r.err, /did not change/);
  assert.throws(() => statSync(f.out));
});

test('--help documents --against', async () => {
  const h = await run(['--help'], threeVersionFixture());
  assert.equal(h.code, 0);
  assert.match(h.out, /--against <version>/);
});
