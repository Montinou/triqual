// Tests for the slices calibration page (cli/lib/eval-serve-slices.mjs) and `triqual eval review serve --slices`. Everything is
// synthetic and in a temp directory: cases with transcripts, result and verdict rows, a judge prompt file; no real home, no model.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSliceJudge } from '../cli/lib/eval-slices-judge.mjs';
import { slicesPaths } from '../cli/lib/eval-slices-paths.mjs';
import { drawCalibration, startSlicesServer } from '../cli/lib/eval-serve-slices.mjs';
import { main } from '../cli/eval-review.mjs';

const TOKEN = 'test-token-0123456789';
const ARM = 'lowarm-7';
const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'xhigh';
const HOSTILE = '<script>alert(1)</script> "quoted" </textarea>';
const TAIL_TEXT = 'TAIL-TEXT-51c2';
const JUDGE_MODEL = 'claude-opus-5-5';
const REAL_JUDGE = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const tool = (path) => [{ type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: path } }];

// `count` slices s1..sN, each with a case, a control and an ARM result row, and a judge verdict row per `verdicts[i]` under the
// current prompt hash. The arm turn of s1 holds HOSTILE text.
function setup({ count = 3, verdicts, judgeBody = 'JUDGE BODY', realJudge = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'serve-slices-'));
  roots.push(root);
  const evals = join(root, 'evals');
  const env = { TRIQUAL_EVALS_DIR: evals, HOME: root };
  const paths = slicesPaths(env, root);
  mkdirSync(paths.cases, { recursive: true });
  let judgeFile = join(root, 'judge.md');
  if (realJudge) judgeFile = REAL_JUDGE; // the file `eval review serve --slices` reads
  else writeFileSync(judgeFile, `---\nmodel: ${JUDGE_MODEL}\n---\n${judgeBody}\n`);
  const judge = loadSliceJudge(judgeFile);
  const rec = (o) => JSON.stringify({ cwd: '/w', version: '2.1.100', timestamp: '2026-11-20T10:00:00Z', ...o });
  const results = [];
  const rows = [];
  for (let i = 1; i <= count; i += 1) {
    const transcript = join(root, `agent-${i}.jsonl`);
    writeFileSync(transcript, [
      rec({ type: 'user', message: { role: 'user', content: `implement the task ${TAIL_TEXT}-${i}` } }),
      rec({ type: 'assistant', message: { id: `m${i}a`, role: 'assistant', content: [{ type: 'text', text: 'plan' }] } }),
      rec({ type: 'user', message: { role: 'user', content: 'go on' } }),
      rec({ type: 'assistant', message: { id: `m${i}b`, role: 'assistant', content: [{ type: 'text', text: 'decision' }] } }),
    ].join('\n') + '\n');
    writeFileSync(join(paths.cases, `s${i}.json`), JSON.stringify({
      v: 1, sliceId: `s${i}`, role: 'tdd-implementer', kind: 'test-write', transcript, cutIndex: 3, ccVersion: '2.1.100', original: { model: MODEL, effort: EFFORT },
    }));
    const turn = (path, text) => [{ type: 'text', text }, ...tool(path)];
    results.push({ sliceId: `s${i}`, arm: 'control', sample: 1, action: turn(`/w/test/a${i}.test.mjs`, `FIRST-TURN-${i}`), usage: null, usd: 0.1, at: '2026-12-09T00:00:00.000Z' });
    results.push({ sliceId: `s${i}`, arm: ARM, sample: 1, action: turn(`/w/src/a${i}.mjs`, i === 1 ? HOSTILE : `ARM-TURN-${i}`), usage: null, usd: 0.1, at: '2026-12-09T00:00:00.000Z' });
    const v = verdicts?.[i - 1] ?? 'worse';
    rows.push({
      pairId: `s${i}|${ARM}|1`, sliceId: `s${i}`, role: 'tdd-implementer', kind: 'test-write', arm: ARM, sample: 1, decidedBy: 'judge', verdict: v,
      newDefect: false, promptHash: judge.hash, model: JUDGE_MODEL, usd: 0.05, at: '2026-12-10T00:00:00.000Z',
    });
  }
  writeFileSync(paths.results, results.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(paths.verdicts, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return { root, env, paths, judge, judgeFile, rows };
}

const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const snapshot = (dir) => readdirSync(dir, { recursive: true }).sort().map((f) => `${f}:${statSync(join(dir, f)).isFile() ? readFileSync(join(dir, f), 'utf8').length : 'd'}`);

async function start(f, extra = {}) {
  const s = await startSlicesServer({ paths: f.paths, port: 0, token: TOKEN, judgeFile: f.judgeFile, seed: 7, ...extra });
  after(() => s.close());
  return { ...s, base: s.url.replace(/\/$/, '') };
}

const post = (base, body, headers = {}) => fetch(`${base}/gold`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-triqual-token': TOKEN, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const judgeRow = (i, verdict, promptHash = 'h1', decidedBy = 'judge') => ({ pairId: `p${i}`, decidedBy, verdict, promptHash });

test('drawCalibration takes half (rounded up) from worse rows, only judge rows of the prompt hash, and is stable per seed', () => {
  const verdicts = [
    ...Array.from({ length: 10 }, (_, i) => judgeRow(i, 'worse')),
    ...Array.from({ length: 10 }, (_, i) => judgeRow(10 + i, i % 2 ? 'not-worse' : 'tie')),
    ...Array.from({ length: 5 }, (_, i) => judgeRow(20 + i, 'worse', 'other-hash')),
    ...Array.from({ length: 5 }, (_, i) => judgeRow(30 + i, 'same', null, 'code')),
  ];
  const draw = drawCalibration({ verdicts, promptHash: 'h1', n: 5, seed: 3 });
  assert.equal(draw.length, 5);
  const verdictOf = new Map(verdicts.map((v) => [v.pairId, v]));
  assert.equal(draw.filter((d) => verdictOf.get(d.pairId).verdict === 'worse').length, 3, 'ceil(5 / 2) worse');
  assert.ok(draw.every((d) => verdictOf.get(d.pairId).promptHash === 'h1' && verdictOf.get(d.pairId).decidedBy === 'judge'));
  assert.ok(draw.every((d) => typeof d.swap === 'boolean'));
  assert.equal(new Set(draw.map((d) => d.pairId)).size, 5);
  assert.deepEqual(drawCalibration({ verdicts, promptHash: 'h1', n: 5, seed: 3 }), draw);
  assert.deepEqual(drawCalibration({ verdicts: [...verdicts].reverse(), promptHash: 'h1', n: 5, seed: 3 }), draw, 'the file order does not matter');
  const seeds = new Set(Array.from({ length: 8 }, (_, s) => JSON.stringify(drawCalibration({ verdicts, promptHash: 'h1', n: 5, seed: s }))));
  assert.ok(seeds.size > 1, 'another seed draws another set or order');
  assert.equal(drawCalibration({ verdicts, promptHash: 'h1', n: 60, seed: 1 }).length, 20, 'fewer judged pairs than n: all of them');
  assert.deepEqual(drawCalibration({ verdicts: [], promptHash: 'h1', n: 5, seed: 1 }), []);
});

test('on start calibration.jsonl is drawn from verdicts.jsonl and written 0600; an existing one is kept', async () => {
  const f = setup({ count: 4, verdicts: ['worse', 'worse', 'not-worse', 'tie'] });
  assert.equal(existsSync(f.paths.calibration), false);
  await start(f);
  const cal = jsonl(f.paths.calibration);
  assert.equal(cal.length, 4);
  assert.deepEqual(cal.map((c) => Object.keys(c).sort()), cal.map(() => ['pairId', 'swap']));
  assert.equal(statSync(f.paths.calibration).mode & 0o777, 0o600);
  const before = readFileSync(f.paths.calibration, 'utf8');
  await start(f, { seed: 99 });
  assert.equal(readFileSync(f.paths.calibration, 'utf8'), before, 'an existing calibration is not redrawn');
});

test('with nothing judged yet no calibration file is written and the page says so', async () => {
  const f = setup({ count: 1 });
  writeFileSync(f.paths.verdicts, '');
  const s = await start(f);
  assert.equal(existsSync(f.paths.calibration), false, 'an empty draw is retried on the next start');
  const res = await fetch(`${s.base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /no judged pairs/i);
});

test('GET / shows the tail and both turns blind, escaped, in the order swap gives', async () => {
  const f = setup({ count: 1 });
  writeFileSync(f.paths.calibration, `${JSON.stringify({ pairId: `s1|${ARM}|1`, swap: false })}\n`);
  const s = await start(f);
  const res = await fetch(`${s.base}/`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /script-src 'nonce-/);
  assert.ok(html.includes(`${TAIL_TEXT}-1`), 'the prefix tail is shown');
  assert.ok(html.includes('Is B worse than A?'));
  for (const label of ['Worse', 'Not worse', 'New defect']) assert.ok(html.includes(`>${label}<`), label);
  assert.ok(!html.includes('<script>alert(1)'), 'the hostile turn text is escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  for (const secret of [ARM, MODEL, EFFORT, 'control', 'xhigh', JUDGE_MODEL, 's1|', 'tdd-implementer']) {
    assert.ok(!html.toLowerCase().includes(secret.toLowerCase()), `the page never shows ${secret}`);
  }
  const a = html.indexOf('FIRST-TURN-1');
  const b = html.indexOf('&lt;script&gt;alert(1)');
  assert.ok(a > 0 && b > a, 'swap false: A first');
  const swapped = setup({ count: 1 });
  writeFileSync(swapped.paths.calibration, `${JSON.stringify({ pairId: `s1|${ARM}|1`, swap: true })}\n`);
  const s2 = await start(swapped);
  const html2 = await (await fetch(`${s2.base}/`)).text();
  assert.ok(html2.indexOf('&lt;script&gt;alert(1)') < html2.indexOf('FIRST-TURN-1'), 'swap true: B first');
  assert.ok(html2.indexOf('Turn B') < html2.indexOf('Turn A'), 'the labels stay A and B');
});

test('POST /gold writes one row per pair; a second post writes nothing more; GET / moves to the next pair', async () => {
  const f = setup({ count: 3 });
  const s = await start(f);
  const cal = jsonl(f.paths.calibration);
  const first = await post(s.base, { pairId: cal[0].pairId, label: 'worse' });
  assert.equal(first.status, 200);
  const again = await post(s.base, { pairId: cal[0].pairId, label: 'not-worse' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { already: true });
  const gold = jsonl(f.paths.gold);
  assert.equal(gold.length, 1);
  assert.deepEqual(Object.keys(gold[0]).sort(), ['at', 'label', 'pairId']);
  assert.equal(gold[0].pairId, cal[0].pairId);
  assert.equal(gold[0].label, 'worse');
  assert.ok(!Number.isNaN(Date.parse(gold[0].at)));
  assert.equal(statSync(f.paths.gold).mode & 0o777, 0o600);
  for (const label of ['not-worse', 'new-defect']) {
    const r = await post(s.base, { pairId: cal[label === 'not-worse' ? 1 : 2].pairId, label });
    assert.equal(r.status, 200);
  }
  assert.deepEqual(jsonl(f.paths.gold).map((g) => g.label), ['worse', 'not-worse', 'new-defect']);
  const html = await (await fetch(`${s.base}/`)).text();
  assert.match(html, /all 3 pairs are labeled/i);
});

test('the page labels a pair by a blind reference the server resolves, so no pair id reaches the page', async () => {
  const f = setup({ count: 2 });
  const s = await start(f);
  const html = await (await fetch(`${s.base}/`)).text();
  const ref = /data-pair="([^"]+)"/.exec(html)?.[1];
  assert.ok(ref, 'the page carries a reference');
  assert.ok(!ref.includes(ARM) && !ref.includes('|'));
  const r = await post(s.base, { pairId: ref, label: 'worse' });
  assert.equal(r.status, 200);
  const gold = jsonl(f.paths.gold);
  assert.equal(gold.length, 1);
  assert.ok(jsonl(f.paths.calibration).some((c) => c.pairId === gold[0].pairId), 'the gold row holds the real pair id');
  const html2 = await (await fetch(`${s.base}/`)).text();
  assert.notEqual(/data-pair="([^"]+)"/.exec(html2)?.[1], ref, 'the labeled pair is not shown again');
});

test('POST /gold refuses a foreign Origin, a missing token, a bad label, an unknown pair, bad JSON and an oversized body', async () => {
  const f = setup({ count: 2 });
  const s = await start(f);
  const pairId = jsonl(f.paths.calibration)[0].pairId;
  assert.equal((await post(s.base, { pairId, label: 'worse' }, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(s.base, { pairId, label: 'worse' }, { 'x-triqual-token': 'wrong' })).status, 403);
  assert.equal((await post(s.base, { pairId, label: 'bad' })).status, 400);
  assert.equal((await post(s.base, { pairId, label: 'good' })).status, 400);
  assert.equal((await post(s.base, { label: 'worse' })).status, 404);
  assert.equal((await post(s.base, { pairId: 's9|other|1', label: 'worse' })).status, 404);
  assert.equal((await post(s.base, 'not json')).status, 400);
  assert.equal((await post(s.base, '[]')).status, 400);
  assert.equal((await post(s.base, JSON.stringify({ pairId, label: 'worse', pad: 'x'.repeat(20000) }))).status, 413);
  assert.equal(jsonl(f.paths.gold).length, 0, 'none of these wrote a row');
  assert.equal((await fetch(`${s.base}/gold`)).status, 404, 'GET /gold is no route');
  assert.equal((await fetch(`${s.base}/nope`)).status, 404);
  assert.equal((await fetch(`${s.base}/`, { method: 'DELETE' })).status, 405);
});

test('a failing gold write answers 500 and the server keeps serving', async () => {
  const f = setup({ count: 1 });
  const s = await start(f);
  const pairId = jsonl(f.paths.calibration)[0].pairId;
  // a directory where gold.jsonl should be: the append throws inside the body callback
  mkdirSync(f.paths.gold);
  const r = await post(s.base, { pairId, label: 'worse' });
  assert.equal(r.status, 500);
  assert.equal((await fetch(`${s.base}/`)).status, 200);
});

// The blind reference the page carries for a pair (16 hex of sha256 of the pair id), computed here from its definition.
const refOf = (pairId) => createHash('sha256').update(pairId).digest('hex').slice(0, 16);
const transcriptOf = (f, pairId) => join(f.root, `agent-${pairId.slice(1, pairId.indexOf('|'))}.jsonl`);

test('a pair whose transcript cannot be read is skipped by the page, not labeled blind', async () => {
  const f = setup({ count: 2 });
  const s = await start(f);
  const cal = jsonl(f.paths.calibration);
  rmSync(transcriptOf(f, cal[0].pairId));
  const html = await (await fetch(`${s.base}/`)).text();
  assert.ok(!html.includes(`data-pair="${refOf(cal[0].pairId)}"`), 'the unreadable pair is not offered');
  assert.ok(html.includes(`data-pair="${refOf(cal[1].pairId)}"`), 'the next renderable pair is offered');
  assert.match(html, /Is B worse than A\?/);
});

test('when no pair has a readable transcript the page says how many cannot be shown, and offers no label', async () => {
  const f = setup({ count: 2 });
  const s = await start(f);
  const cal = jsonl(f.paths.calibration);
  for (const c of cal) rmSync(transcriptOf(f, c.pairId));
  const html = await (await fetch(`${s.base}/`)).text();
  assert.match(html, /No pair left that can be shown: 2 of 2 have no readable transcript or results\./);
  assert.ok(!html.includes('data-pair='));
  assert.ok(!/Is B worse than A/.test(html));
});

test('no route writes a file other than calibration.jsonl and gold.jsonl', async () => {
  const f = setup({ count: 2 });
  const before = snapshot(f.root);
  const s = await start(f);
  const pairId = jsonl(f.paths.calibration)[0].pairId;
  await fetch(`${s.base}/`);
  await post(s.base, { pairId, label: 'worse' });
  await post(s.base, { pairId, label: 'worse' });
  await fetch(`${s.base}/session/x`);
  await fetch(`${s.base}/../../etc/passwd`);
  await post(s.base, { pairId: 'x', label: 'worse' });
  const after = snapshot(f.root);
  const added = after.filter((e) => !before.includes(e));
  assert.deepEqual(added.map((e) => e.split(':')[0]).sort(), ['evals/slices/calibration.jsonl', 'evals/slices/gold.jsonl']);
  assert.deepEqual(before.filter((e) => !after.includes(e)), [], 'no file changed or went away');
});

test('eval review serve --slices prints the URL and the gold path and serves the page', async () => {
  const f = setup({ count: 2, realJudge: true });
  let stop = () => {};
  const until = new Promise((resolve) => { stop = resolve; });
  let out = '';
  let err = '';
  let printed;
  const seen = new Promise((resolve) => { printed = resolve; });
  const pending = main(['serve', '--slices', '--port', '0'], {
    env: f.env, until, stderr: { write: (s) => { err += s; } }, stdout: { write: (s) => { out += s; if (/http:\/\//.test(out)) printed(); } },
  });
  try {
    await seen;
    const m = /^Calibration page: (http:\/\/127\.0\.0\.1:\d+\/)$/m.exec(out);
    assert.ok(m, `a plain loopback URL: ${out}${err}`);
    assert.ok(out.includes(f.paths.gold), 'the gold path is printed');
    const html = await (await fetch(m[1])).text();
    assert.ok(html.includes('Is B worse than A?'));
    assert.ok(!out.includes(TAIL_TEXT) && !err.includes(TAIL_TEXT), 'no transcript text on stdout or stderr');
  } finally { stop(); }
  assert.equal(await pending, 0, err);
  assert.equal(err, '');
});

test('eval review serve --slices needs no sample and keeps its usage rules', async () => {
  const f = setup({ count: 1 });
  let err = '';
  const sink = { write: (s) => { err += s; } };
  assert.equal(await main(['serve', '--slices', '--port', 'x'], { env: f.env, stdout: sink, stderr: sink }), 2);
  assert.equal(await main(['serve', '--slices=1'], { env: f.env, stdout: sink, stderr: sink }), 2);
  let help = '';
  assert.equal(await main(['--help'], { env: f.env, stdout: { write: (s) => { help += s; } }, stderr: sink }), 0);
  assert.match(help, /serve --slices \[--port <n>\]/);
});
