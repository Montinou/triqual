// Tests for `triqual eval slices grade` (cli/eval-slices-grade.mjs). Everything is synthetic and in a temp directory: cases with
// transcripts, result rows, a judge prompt file, a credential chain file and an injected fetch; no real home, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMIT_NOTE, PAID_NOTE } from '../cli/lib/eval-auth.mjs';
import { priceUsage } from '../cli/lib/eval-slices-budget.mjs';
import { loadSliceJudge } from '../cli/lib/eval-slices-judge.mjs';
import { upperBoundUsd } from '../cli/lib/eval-spend.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';
import { main, SUMMARY } from '../cli/eval-slices-grade.mjs';

const SENTINEL = 'SENTINEL-TEXT-4b7e21';
const JUDGE_SENTINEL = 'JUDGE-REPLY-9c3d10';
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');
const OAUTH = ['fixture', 'oauth', 'token', '9876543210'].join('-');
const NOW = new Date('2026-12-10T12:00:00.000Z');
const JUDGE_MODEL = 'claude-opus-5-5';
const JUDGE_USAGE = { input_tokens: 1000, output_tokens: 100 };
const CALL_USD = priceUsage(JUDGE_USAGE, JUDGE_MODEL);
const RESULT_USD = 0.25;

const tool = (path) => [{ type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: path } }];
const TEST_WRITE = tool('/w/test/a.test.mjs');
const SRC_WRITE = tool('/w/src/a.mjs');
const row = (arm, action, over = {}) => ({ sliceId: 's1', arm, sample: 1, action, usage: null, usd: RESULT_USD, at: '2026-12-09T00:00:00.000Z', ...over });
// control and fast take the same step (code decides), control-b differs (the judge decides).
const ROWS = [row('control', TEST_WRITE), row('fast', TEST_WRITE), row('control-b', SRC_WRITE)];

const answer = (worse, newDefect, usage = JUDGE_USAGE) => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: JUDGE_MODEL, usage, content: [{ type: 'text', text: JSON.stringify({ worse, newDefect }) }] }),
});
const garbage = () => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify({ id: 'm', type: 'message', role: 'assistant', usage: JUDGE_USAGE, content: [{ type: 'text', text: `${JUDGE_SENTINEL} not json` }] }),
});
const failing = () => ({ status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }) });
const limited = () => ({
  status: 429,
  headers: { get: () => null },
  text: async () => JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: "You've hit your limit" } }),
});

function setup({ rows = ROWS, chain, judgeBody = 'JUDGE BODY', cap = 1000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slices-grade-'));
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
  const results = join(slices, 'results.jsonl');
  writeFileSync(results, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const authFile = join(root, 'auth.json');
  writeFileSync(authFile, JSON.stringify({
    ...(cap === null ? {} : { paidWeeklyCapUsd: cap }),
    chain: chain ?? [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }, { name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: OAUTH } }],
  }));
  const judgeFile = join(root, 'judge.md');
  const writeJudge = (body) => writeFileSync(judgeFile, `---\nmodel: ${JUDGE_MODEL}\n---\n${body}\n`);
  writeJudge(judgeBody);
  const env = { TRIQUAL_EVALS_DIR: evals, TRIQUAL_EVAL_AUTH_FILE: authFile, HOME: root };
  const verdicts = join(slices, 'verdicts.jsonl');

  async function run(argv, { fetch } = {}) {
    const calls = [];
    const doFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      return (fetch ?? (() => answer(false, false)))(url, init, body, calls.length);
    };
    let out = '';
    let err = '';
    const code = await main(argv, {
      env, home: root, judgeFile, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, fetch: doFetch, sleep: async () => {}, now: () => NOW,
    });
    return { code, out, err, calls, lastLine: out.trim().split('\n').at(-1) };
  }
  return { root, evals, transcript, run, verdicts, results, authFile, judgeFile, writeJudge, base: ['--paid', '--seed', '1'] };
}

test('SUMMARY is a one-line description', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('an identical pair is decided same by code with no request and no --paid', async () => {
  const s = setup({ rows: [ROWS[0], ROWS[1]] });
  const r = await s.run(['--seed', '1']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  const { rows } = readJsonl(s.verdicts);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    pairId: 's1|fast|1', sliceId: 's1', role: 'tdd-implementer', kind: 'test-write', arm: 'fast', sample: 1,
    decidedBy: 'code', verdict: 'same', newDefect: false, promptHash: null, model: null, usd: 0, at: NOW.toISOString(),
  });
  assert.equal(statSync(s.verdicts).mode & 0o777, 0o600);
  assert.equal(r.lastLine, 'grade: pairs 1, code 1, judged 0, ties 0, errors 0; usd 0 of 49.5');
});

test('a differing pair makes two calls and writes one judge row with the prompt hash and model', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: () => answer(true, true) });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  const [c1, c2] = r.calls;
  assert.deepEqual(Object.keys(c1.body).sort(), ['max_tokens', 'messages', 'model', 'system']);
  assert.equal(c1.body.model, JUDGE_MODEL);
  assert.equal(c1.body.max_tokens, 2000);
  assert.equal(c1.body.system, 'JUDGE BODY\n');
  assert.equal(c1.body.messages.length, 1);
  assert.equal(c1.body.messages[0].role, 'user');
  assert.equal(c1.body.messages[0].content.length, 1);
  assert.equal(c1.headers['x-api-key'], KEY);
  // the two calls show the turns in opposite orders
  const text = (c) => c.body.messages[0].content[0].text;
  assert.ok(text(c1).indexOf('## Turn A') < text(c1).indexOf('## Turn B') !== (text(c2).indexOf('## Turn A') < text(c2).indexOf('## Turn B')));
  assert.ok(text(c1).includes(SENTINEL));
  const { rows } = readJsonl(s.verdicts);
  assert.equal(rows.length, 2);
  const judged = rows.find((x) => x.decidedBy === 'judge');
  const judge = loadSliceJudge(s.judgeFile);
  assert.deepEqual(judged, {
    pairId: 's1|control-b|1', sliceId: 's1', role: 'tdd-implementer', kind: 'test-write', arm: 'control-b', sample: 1,
    decidedBy: 'judge', verdict: 'worse', newDefect: true, promptHash: judge.hash, model: JUDGE_MODEL, usd: 2 * CALL_USD, at: NOW.toISOString(),
  });
  assert.match(r.lastLine, /^grade: pairs 2, code 1, judged 1, ties 0, errors 0; usd [\d.]+ of [\d.]+$/);
  assert.ok(Math.abs(Number(/usd ([\d.]+) of/.exec(r.lastLine)[1]) - 2 * CALL_USD) < 1e-4);
});

test('a rerun makes no request and writes no row (judge row under this hash, code row)', async () => {
  const s = setup();
  assert.equal((await s.run(s.base)).code, 0);
  const before = readFileSync(s.verdicts, 'utf8');
  const again = await s.run(s.base);
  assert.equal(again.code, 0, again.err);
  assert.equal(again.calls.length, 0);
  assert.equal(readFileSync(s.verdicts, 'utf8'), before);
  assert.match(again.lastLine, /^grade: pairs 2, code 1, judged 1, ties 0, errors 0; usd 0 of /);
});

test('a changed judge prompt re-judges the pair; the code row stays', async () => {
  const s = setup();
  assert.equal((await s.run(s.base)).code, 0);
  s.writeJudge('ANOTHER BODY');
  const again = await s.run(s.base);
  assert.equal(again.code, 0, again.err);
  assert.equal(again.calls.length, 2);
  const { rows } = readJsonl(s.verdicts);
  assert.equal(rows.filter((x) => x.decidedBy === 'code').length, 1);
  const judged = rows.filter((x) => x.decidedBy === 'judge');
  assert.equal(judged.length, 2);
  assert.notEqual(judged[0].promptHash, judged[1].promptHash);
});

test('a tie is counted and written; the answers differ across the two orders', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: (u, i, b, n) => answer(n === 1, false) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.lastLine, /judged 1, ties 1, errors 0/);
  assert.equal(readJsonl(s.verdicts).rows.find((x) => x.decidedBy === 'judge').verdict, 'tie');
});

test('a reply that is not JSON writes no verdict row, exits 1, prints no reply text and still counts what it cost; the next run redoes the pair', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: () => garbage() });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1);
  const { rows } = readJsonl(s.verdicts);
  assert.deepEqual(rows.map((x) => x.decidedBy), ['code']);
  assert.match(r.lastLine, /^grade: pairs 2, code 1, judged 0, ties 0, errors 1; usd /);
  assert.ok(Math.abs(Number(/usd ([\d.]+) of/.exec(r.lastLine)[1]) - CALL_USD) < 1e-4);
  assert.ok(!r.out.includes(JUDGE_SENTINEL) && !r.err.includes(JUDGE_SENTINEL));
  const again = await s.run(s.base);
  assert.equal(again.code, 0, again.err);
  assert.equal(again.calls.length, 2);
});

test('an error after a priced call keeps its cost; a limit exits 1 with the limit note and writes nothing for the pair', async () => {
  const s = setup();
  const e = await s.run(s.base, { fetch: (u, i, b, n) => (n === 1 ? answer(false, false) : failing()) });
  assert.equal(e.code, 1);
  assert.equal(e.calls.length, 2);
  assert.match(e.lastLine, /errors 1/);
  assert.ok(Math.abs(Number(/usd ([\d.]+) of/.exec(e.lastLine)[1]) - CALL_USD) < 1e-4);
  assert.equal(readJsonl(s.verdicts).rows.length, 1);

  const l = await s.run(s.base, { fetch: (u, i, b, n) => (n === 1 ? answer(false, false) : limited()) });
  assert.equal(l.code, 1);
  assert.ok(l.err.includes(LIMIT_NOTE));
  assert.ok(Math.abs(Number(/usd ([\d.]+) of/.exec(l.lastLine)[1]) - CALL_USD) < 1e-4);
  assert.equal(readJsonl(s.verdicts).rows.length, 1);
});

test('a budget left smaller than one judge call stops before any call; code rows are still written', async () => {
  const s = setup();
  const r = await s.run([...s.base, '--budget', '0.0000001']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.deepEqual(readJsonl(s.verdicts).rows.map((x) => x.decidedBy), ['code']);
  assert.match(r.lastLine, /^grade: pairs 2, code 1, judged 0, ties 0, errors 0; usd 0 of /);
});

test('a positive judge budget below the floor of one judge call stops before any call', async () => {
  // the three result rows cost 0.75; 0.76 leaves 0.01 USD for the judge, above zero (so runUnits would accept it) but below one call.
  const s = setup();
  const r = await s.run([...s.base, '--budget', '0.76']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /fits no judge call/);
  assert.deepEqual(readJsonl(s.verdicts).rows.map((x) => x.decidedBy), ['code']);
  assert.match(r.lastLine, /^grade: pairs 2, code 1, judged 0, ties 0, errors 0; usd 0 of 0\.01$/);
});

test('the judge budget is --budget minus the usd of the result rows of the ungraded pairs', async () => {
  // control + fast + control-b rows cost 3 x 0.25 = 0.75 and every pair is still ungraded; 0.75 leaves nothing.
  const s = setup();
  const r = await s.run(['--paid', '--seed', '1', '--budget', '0.75']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.lastLine, /usd 0 of 0$/);
  // the same rows with a pair already graded do not count: only control + control-b (0.5) remain ungraded after the code row.
  const t = setup();
  assert.equal((await t.run(['--seed', '1', '--budget', '0.5'])).code, 1);
  const ok = await t.run(['--paid', '--seed', '1', '--budget', '0.75']);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.calls.length, 2);
  assert.match(ok.lastLine, /of 0\.25$/);
});

test('the spend counts against the budget: a pair that overshoots stops the next pair', async () => {
  const rows = [row('control', TEST_WRITE), row('control-b', SRC_WRITE), row('control', TEST_WRITE, { sample: 2 }), row('control-b', SRC_WRITE, { sample: 2 })];
  const s = setup({ rows });
  const big = { input_tokens: 100000, output_tokens: 2000 };
  const budget = String(1.0 + priceUsage(big, JUDGE_MODEL));
  const r = await s.run(['--paid', '--seed', '1', '--concurrency', '1', '--budget', budget], { fetch: () => answer(false, false, big) });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 2); // pair 1 only; its two priced calls exhaust what was left
  assert.match(r.err, /budget/);
});

test('without --paid nothing is requested when the judge is needed', async () => {
  const s = setup();
  const r = await s.run(['--seed', '1']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(PAID_NOTE));
});

test('a chain with only OAuth entries has no usable entry', async () => {
  const s = setup({ chain: [{ name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: OAUTH } }] });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /skipped oauth 1/);
});

test('output is counts and verdicts only: no slice text, key or token', async () => {
  const s = setup();
  const r = await s.run(s.base);
  for (const text of [r.out, r.err]) {
    assert.ok(!text.includes(SENTINEL) && !text.includes(KEY) && !text.includes(OAUTH) && !text.includes('JUDGE BODY'));
  }
});

test('usage errors exit 2', async () => {
  const s = setup();
  assert.equal((await s.run(['--nope'])).code, 2);
  assert.equal((await s.run(['--budget', 'x'])).code, 2);
  assert.equal((await s.run(['--concurrency', '0'])).code, 2);
  assert.equal((await s.run(['--seed', '-1'])).code, 2);
  const help = await s.run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /triqual eval slices grade/);
  assert.ok(!existsSync(s.verdicts));
});

test('--judge-budget is the judge spend cap as is: the ungraded result rows are not subtracted', async () => {
  // the same rows as the --budget 0.75 case, which leaves nothing; as a judge budget 0.75 is the cap itself.
  const s = setup();
  const r = await s.run(['--paid', '--seed', '1', '--judge-budget', '0.75']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  assert.match(r.lastLine, /^grade: pairs 2, code 1, judged 1, ties 0, errors 0; usd [\d.]+ of 0\.75$/);
  // --budget is unchanged: 0.75 still leaves nothing.
  const t = setup();
  const b = await t.run(['--paid', '--seed', '1', '--budget', '0.75']);
  assert.equal(b.code, 1);
  assert.equal(b.calls.length, 0);
  assert.match(b.lastLine, /of 0$/);
});

test('--judge-budget 0 fits no judge call, and the spend still stops at the cap', async () => {
  const s = setup();
  const r = await s.run(['--paid', '--seed', '1', '--judge-budget', '0']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /fits no judge call/);
  assert.match(r.lastLine, /of 0$/);
});

test('--judge-budget and --budget together, or a bad --judge-budget, exit 2', async () => {
  const s = setup();
  const both = await s.run([...s.base, '--budget', '5', '--judge-budget', '5']);
  assert.equal(both.code, 2);
  assert.match(both.err, /--judge-budget/);
  assert.equal(both.calls.length, 0);
  assert.equal((await s.run([...s.base, '--judge-budget', 'x'])).code, 2);
  assert.equal((await s.run([...s.base, '--judge-budget', '-1'])).code, 2);
  assert.ok(!existsSync(s.verdicts));
});

const PERSON = 'Zelmira Quintanar';
const SAMPLE_LINE = 'SAMPLE_TOKEN_PLACEHOLDER=placeholder-value-0000000000';
const SAMPLE_VALUE = 'placeholder-value-0000000000';
const ledger = (s) => readJsonl(join(s.root, 'eval-spend.jsonl')).rows;
const boundOf = (body) => upperBoundUsd({ bytes: Buffer.byteLength(JSON.stringify(body)), model: body.model, maxOutput: body.max_tokens });

test('with no spend cap no judge call is made and the auth file is named; code rows are still written', async () => {
  const s = setup({ cap: null });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(`no spend cap: set "paidWeeklyCapUsd" in ${s.authFile}`), r.err);
  assert.deepEqual(readJsonl(s.verdicts).rows.map((x) => x.decidedBy), ['code']);
});

test('with no paid entry cleared for session text no judge call is made', async () => {
  const s = setup({ chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true }] });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(`no paid entry is cleared for session text: set "sessions": true on it in ${s.authFile} once the destination is approved`), r.err);
});

test('a judge call reserves its uncached bound under slices grade; the cap reached stops the run with no judge row', async () => {
  const full = setup();
  assert.equal((await full.run(full.base)).code, 0);
  const reserves = ledger(full).filter((x) => x.kind === 'reserve');
  assert.equal(reserves.length, 2);
  for (const row of ledger(full)) assert.equal(row.command, 'slices grade');
  const first = await full.run(full.base);
  assert.equal(first.calls.length, 0);

  const probe = setup();
  const seen = await probe.run(probe.base);
  assert.deepEqual(ledger(probe).filter((x) => x.kind === 'reserve').map((x) => x.usd), seen.calls.map((c) => boundOf(c.body)));
  const cap = Number((boundOf(seen.calls[0].body) * 1.5).toFixed(4));
  const s = setup({ cap });
  const r = await s.run(s.base, { fetch: () => answer(false, false, { input_tokens: 1000, output_tokens: 2000 }) });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1);
  assert.match(r.err, new RegExp(`spend cap reached: [\\d.]+ of ${String(cap).replace('.', '\\.')} USD this week`));
  assert.match(r.lastLine, /judged 0, ties 0, errors 0/);
  assert.deepEqual(readJsonl(s.verdicts).rows.map((x) => x.decidedBy), ['code']);
});

test('the judge is sent no credential and no listed name, from the tail or either turn, also after a line break in a tool input', async () => {
  const s = setup({
    rows: [
      row('control', [{ type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: '/w/test/a.test.mjs', content: `head\n${PERSON} ${SAMPLE_LINE}` } }]),
      row('control-b', [{ type: 'text', text: `${PERSON} ${SAMPLE_LINE}` }, { type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: '/w/src/a.mjs', content: 'head\nZelmira' } }]),
    ],
  });
  const rec = (type, content) => JSON.stringify({ cwd: '/w', version: '2.1.100', type, message: { role: type, content } });
  writeFileSync(s.transcript, [
    rec('user', `implement it ${SENTINEL} ${SAMPLE_LINE} for ${PERSON}`),
    rec('assistant', [{ type: 'tool_use', id: 'tu9', name: 'Write', input: { content: `# Author\n${PERSON}\n${SAMPLE_LINE}` } }]),
    rec('user', [{ type: 'tool_result', tool_use_id: 'tu9', content: `${PERSON} ${SAMPLE_LINE}` }]),
    rec('assistant', [{ type: 'text', text: 'decision' }]),
  ].join('\n') + '\n');
  mkdirSync(join(s.evals, 'review'), { recursive: true });
  writeFileSync(join(s.evals, 'review', 'names.txt'), `${PERSON}\n`);
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) {
    const sent = JSON.stringify(c.body);
    assert.ok(sent.includes(SENTINEL));
    for (const word of [SAMPLE_VALUE, 'Zelmira', 'Quintanar']) assert.ok(!sent.includes(word), `${word} was sent`);
  }
});

test('a names list that cannot be read exits 1 with no judge call', async () => {
  const s = setup();
  mkdirSync(join(s.evals, 'review', 'names.txt'), { recursive: true });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /the names list is unreadable/);
});
