// Tests for `triqual eval slices validate` (cli/eval-slices-validate.mjs). Everything is synthetic and in a temp directory: a case with a
// transcript, result rows, gold labels, a judge prompt file, a credential chain file and an injected fetch; no real home, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAID_NOTE } from '../cli/lib/eval-auth.mjs';
import { loadSliceJudge } from '../cli/lib/eval-slices-judge.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';
import { main, SUMMARY } from '../cli/eval-slices-validate.mjs';

const SENTINEL = 'SENTINEL-TEXT-4b7e21';
const JUDGE_SENTINEL = 'JUDGE-REPLY-9c3d10';
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');
const NOW = new Date('2026-12-10T12:00:00.000Z');
const JUDGE_MODEL = 'claude-opus-5-5';
const JUDGE_USAGE = { input_tokens: 1000, output_tokens: 100 };

const tool = (path) => [{ type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: path } }];
const row = (arm, action) => ({ sliceId: 's1', arm, sample: 1, action, usage: null, usd: 0.25, at: '2026-12-09T00:00:00.000Z' });
const ROWS = [row('control', tool('/w/test/a.test.mjs')), row('control-b', tool('/w/src/a.mjs'))];
const PAIR = 's1|control-b|1';

const answer = (worse, newDefect) => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: JUDGE_MODEL, usage: JUDGE_USAGE, content: [{ type: 'text', text: JSON.stringify({ worse, newDefect }) }] }),
});
const garbage = () => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify({ id: 'm', type: 'message', role: 'assistant', usage: JUDGE_USAGE, content: [{ type: 'text', text: `${JUDGE_SENTINEL} not json` }] }),
});
const limited = () => ({
  status: 429,
  headers: { get: () => null },
  text: async () => JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: "You've hit your limit" } }),
});

const goldRow = (pairId, label) => ({ pairId, label, at: '2026-12-10T00:00:00.000Z' });
const verdictRow = (pairId, verdict, promptHash) => ({
  pairId, sliceId: 's1', role: 'tdd-implementer', kind: 'test-write', arm: 'control-b', sample: 1,
  decidedBy: 'judge', verdict, newDefect: false, promptHash, model: JUDGE_MODEL, usd: 0.1, at: '2026-12-09T00:00:00.000Z',
});

function setup({ gold = [goldRow(PAIR, 'worse')], rows = ROWS, sessions = true, cap = 1000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slices-validate-'));
  const evals = join(root, 'evals');
  const slices = join(evals, 'slices');
  mkdirSync(join(slices, 'cases'), { recursive: true });
  const rec = (o) => JSON.stringify({ cwd: '/w', version: '2.1.100', timestamp: '2026-11-20T10:00:00Z', ...o });
  const transcript = join(root, 'agent-aaa1.jsonl');
  writeFileSync(transcript, [
    rec({ type: 'user', message: { role: 'user', content: `implement the task ${SENTINEL}` } }),
    rec({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'plan' }] } }),
    rec({ type: 'user', message: { role: 'user', content: 'go on' } }),
    rec({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'decision' }] } }),
  ].join('\n') + '\n');
  const c = { v: 1, sliceId: 's1', role: 'tdd-implementer', kind: 'test-write', transcript, cutIndex: 3, ccVersion: '2.1.100', original: { model: 'm', effort: 'high' } };
  writeFileSync(join(slices, 'cases', 's1.json'), JSON.stringify(c));
  writeFileSync(join(slices, 'results.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const goldFile = join(slices, 'gold.jsonl');
  if (gold !== null) writeFileSync(goldFile, gold.map((g) => `${JSON.stringify(g)}\n`).join(''));
  const authFile = join(root, 'auth.json');
  writeFileSync(authFile, JSON.stringify({
    ...(cap === null ? {} : { paidWeeklyCapUsd: cap }),
    chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions }],
  }));
  const judgeFile = join(root, 'judge.md');
  const writeJudge = (body) => writeFileSync(judgeFile, `---\nmodel: ${JUDGE_MODEL}\n---\n${body}\n`);
  writeJudge('JUDGE BODY');
  const env = { TRIQUAL_EVALS_DIR: evals, TRIQUAL_EVAL_AUTH_FILE: authFile, HOME: root };
  const verdicts = join(slices, 'verdicts.jsonl');
  const hash = () => loadSliceJudge(judgeFile).hash;
  const addVerdicts = (list) => writeFileSync(verdicts, list.map((v) => `${JSON.stringify(v)}\n`).join(''), { flag: 'a' });

  async function run(argv, { fetch } = {}) {
    const calls = [];
    const doFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      return (fetch ?? (() => answer(true, false)))(url, init, body, calls.length);
    };
    let out = '';
    let err = '';
    const code = await main(argv, {
      env, home: root, judgeFile, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, fetch: doFetch, sleep: async () => {}, now: () => NOW,
    });
    return { code, out, err, calls, lastLine: out.trim().split('\n').at(-1) };
  }
  return { root, evals, run, verdicts, goldFile, authFile, judgeFile, writeJudge, hash, addVerdicts };
}

test('SUMMARY is a one-line description', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('gold pairs already judged under the current hash make no call and print the line', async () => {
  const s = setup();
  s.addVerdicts([verdictRow(PAIR, 'worse', s.hash())]);
  const r = await s.run([]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.match(r.lastLine, new RegExp(`^judge ${s.hash().slice(0, 12)} ${JUDGE_MODEL}: TPR 1 \\[[\\d.]+, 1\\], TNR n/a; positives 1, negatives 0, undecided 0: unusable \\(positives 1 < 15; negatives 0 < 15\\)$`));
  assert.equal(readJsonl(s.verdicts).rows.length, 1);
});

test('a changed judge prompt re-judges each gold pair with two calls and appends the verdicts', async () => {
  const s = setup();
  const oldHash = s.hash();
  s.addVerdicts([verdictRow(PAIR, 'not-worse', oldHash)]);
  s.writeJudge('JUDGE BODY CHANGED');
  const newHash = s.hash();
  assert.notEqual(newHash, oldHash);
  const goldBefore = readFileSync(s.goldFile);
  const r = await s.run(['--paid']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].body.system, 'JUDGE BODY CHANGED\n');
  assert.equal(r.calls[0].headers['x-api-key'], KEY);
  const { rows } = readJsonl(s.verdicts);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].promptHash, oldHash);
  assert.deepEqual(rows[1], { ...verdictRow(PAIR, 'worse', newHash), usd: rows[1].usd, at: NOW.toISOString() });
  assert.ok(rows[1].usd > 0);
  assert.match(r.lastLine, new RegExp(`^judge ${newHash.slice(0, 12)} ${JUDGE_MODEL}: TPR 1 `));
  assert.deepEqual(readFileSync(s.goldFile), goldBefore);
  // a second run finds the verdict and calls nothing
  const again = await s.run(['--paid']);
  assert.equal(again.code, 0);
  assert.equal(again.calls.length, 0);
  assert.equal(readJsonl(s.verdicts).rows.length, 2);
});

test('15 positives and 15 negatives judged right are usable', async () => {
  const gold = [];
  const verdicts = [];
  const s0 = setup({ gold: [] });
  for (let i = 0; i < 15; i += 1) {
    gold.push(goldRow(`p${i}|fast|1`, 'worse'), goldRow(`n${i}|fast|1`, 'not-worse'));
    verdicts.push(verdictRow(`p${i}|fast|1`, 'worse', s0.hash()), verdictRow(`n${i}|fast|1`, 'not-worse', s0.hash()));
  }
  const s = setup({ gold });
  s.addVerdicts(verdicts);
  const r = await s.run([]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.match(r.lastLine, /: TPR 1 \[[\d.]+, 1\], TNR 1 \[[\d.]+, 1\]; positives 15, negatives 15, undecided 0: usable$/);
});

test('no gold file exits 1 without a call', async () => {
  const s = setup({ gold: null });
  const r = await s.run(['--paid']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /no gold/);
});

test('a gold pair to judge without --paid exits 1 with the paid note and no call', async () => {
  const s = setup();
  const r = await s.run([]);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(PAID_NOTE));
  assert.equal(readJsonl(s.verdicts).rows.length, 0);
});

test('a judge reply that is not JSON writes no row and exits 1 without leaking the reply', async () => {
  const s = setup();
  const r = await s.run(['--paid'], { fetch: () => garbage() });
  assert.equal(r.code, 1);
  assert.equal(readJsonl(s.verdicts).rows.length, 0);
  assert.ok(!r.out.includes(JUDGE_SENTINEL) && !r.err.includes(JUDGE_SENTINEL));
  assert.ok(!r.out.includes(SENTINEL) && !r.err.includes(SENTINEL));
});

test('a usage limit of the whole chain exits 1 and writes no row', async () => {
  const s = setup();
  const r = await s.run(['--paid'], { fetch: () => limited() });
  assert.equal(r.code, 1);
  assert.equal(readJsonl(s.verdicts).rows.length, 0);
});

test('a gold pair with no result rows is not judged and counts as undecided', async () => {
  const s = setup({ gold: [goldRow('gone|fast|1', 'worse')] });
  const r = await s.run(['--paid']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.match(r.lastLine, /positives 0, negatives 0, undecided 1: unusable/);
});

test('an unknown argument is a usage error', async () => {
  const s = setup();
  const r = await s.run(['--nope']);
  assert.equal(r.code, 2);
  assert.equal(r.calls.length, 0);
});

// Two gold pairs to judge: samples 1 and 2 of the same slice.
const TWO = () => setup({
  gold: [goldRow(PAIR, 'worse'), goldRow('s1|control-b|2', 'worse')],
  rows: [...ROWS, { ...row('control', tool('/w/test/a.test.mjs')), sample: 2 }, { ...row('control-b', tool('/w/src/a.mjs')), sample: 2 }],
});

test('--budget stops the judge calls once the spend reached it and reports the partial run as not usable', async () => {
  const s = TWO();
  // the first pair (two calls) costs more than 0.0001 USD, so the second pair is never started.
  const r = await s.run(['--paid', '--budget', '0.0001']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 2);
  assert.equal(readJsonl(s.verdicts).rows.length, 1);
  assert.match(r.err, /budget of 0\.0001 USD/);
  assert.match(r.lastLine, /: unusable \(budget reached\)$/);
  assert.ok(!r.out.includes(KEY) && !r.err.includes(KEY));
});

test('--budget 0 makes no call; a budget that covers every pair judges them all and the run is as without it', async () => {
  const z = TWO();
  const none = await z.run(['--paid', '--budget', '0']);
  assert.equal(none.code, 1);
  assert.equal(none.calls.length, 0);
  assert.match(none.lastLine, /: unusable \(budget reached\)$/);

  const s = TWO();
  const r = await s.run(['--paid', '--budget', '5']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 4);
  assert.equal(readJsonl(s.verdicts).rows.length, 2);
  assert.doesNotMatch(r.lastLine, /budget reached/);
});

test('--budget does not matter when every gold pair is already judged; a bad value is a usage error', async () => {
  const s = TWO();
  s.addVerdicts([verdictRow(PAIR, 'worse', s.hash()), verdictRow('s1|control-b|2', 'worse', s.hash())]);
  const r = await s.run(['--budget', '0']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.doesNotMatch(r.lastLine, /budget reached/);
  assert.equal((await s.run(['--budget', 'x'])).code, 2);
  assert.equal((await s.run(['--budget'])).code, 2);
  assert.equal((await s.run(['--budget', '-1'])).code, 2);
});

test('with no spend cap or no cleared entry no judge call is made', async () => {
  const noCap = setup({ cap: null });
  const a = await noCap.run(['--paid']);
  assert.equal(a.code, 1);
  assert.equal(a.calls.length, 0);
  assert.ok(a.err.includes(`no spend cap: set "paidWeeklyCapUsd" in ${noCap.authFile}`), a.err);
  const notCleared = setup({ sessions: false });
  const b = await notCleared.run(['--paid']);
  assert.equal(b.code, 1);
  assert.equal(b.calls.length, 0);
  assert.ok(b.err.includes(`no paid entry is cleared for session text: set "sessions": true on it in ${notCleared.authFile} once the destination is approved`), b.err);
});

test('judge calls are recorded in the ledger under slices validate, and send no listed name from a turn', async () => {
  const s = setup({ rows: [row('control', tool('/w/test/a.test.mjs')), row('control-b', [{ type: 'tool_use', id: 'tu', name: 'Write', input: { content: 'head\nZelmira Quintanar' } }])] });
  mkdirSync(join(s.evals, 'review'), { recursive: true });
  writeFileSync(join(s.evals, 'review', 'names.txt'), 'Zelmira Quintanar\n');
  const r = await s.run(['--paid']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) assert.ok(!JSON.stringify(c.body).includes('Zelmira') && !JSON.stringify(c.body).includes('Quintanar'));
  const rows = readJsonl(join(s.root, 'eval-spend.jsonl')).rows;
  assert.equal(rows.length, 4);
  for (const x of rows) assert.equal(x.command, 'slices validate');
});

test('a names list that cannot be read exits 1 with no judge call', async () => {
  const s = setup();
  mkdirSync(join(s.evals, 'review', 'names.txt'), { recursive: true });
  const r = await s.run(['--paid']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /the names list is unreadable/);
});
