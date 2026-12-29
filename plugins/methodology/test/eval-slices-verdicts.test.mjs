// Tests for the shared verdict helpers of `slices grade` and `slices validate` (cli/lib/eval-slices-verdicts.mjs): the verdict row
// schema and the judge caller (response with its price, a response without usage charged at the estimate, a failed call, a limit).
// Synthetic only: a temp credential chain file and an injected fetch; no network, no real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiChain } from '../cli/lib/eval-api.mjs';
import { SpendStop, loadChain, usableChain } from '../cli/lib/eval-auth.mjs';
import { CHARS_PER_TOKEN, EST_JUDGE_OUTPUT_TOKENS, priceUsage } from '../cli/lib/eval-slices-budget.mjs';
import { clip, finite, judgeCaller, verdictRow } from '../cli/lib/eval-slices-verdicts.mjs';
import { upperBoundUsd } from '../cli/lib/eval-spend.mjs';

const MODEL = 'claude-opus-5-5';
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');

const clean = (text) => text;
const NOW = new Date('2026-12-10T12:00:00.000Z');

function chain({ cap = 1000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slices-verdicts-'));
  const file = join(root, 'auth.json');
  writeFileSync(file, JSON.stringify({ ...(cap === null ? {} : { paidWeeklyCapUsd: cap }), chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }] }));
  const spend = { authFile: file, command: 'slices grade', now: () => NOW };
  const rows = () => readFileSync(join(root, 'eval-spend.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { root, rows, spend, usable: apiChain(usableChain(loadChain(file), { paid: true })).usable };
}
const reply = (status, body) => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
const message = (usage) => ({ id: 'm', type: 'message', role: 'assistant', model: MODEL, ...(usage ? { usage } : {}), content: [{ type: 'text', text: '{}' }] });
const REQUEST = { model: MODEL, max_tokens: 64, messages: [{ role: 'user', content: 'x'.repeat(700) }] };

test('verdictRow keeps the pair fields, then the fields, then at', () => {
  const pair = { pairId: 'p', sliceId: 's', role: 'r', kind: 'k', arm: 'a', sample: 2, extra: 'dropped' };
  const row = verdictRow(pair, { decidedBy: 'code', verdict: 'same' }, 'T');
  assert.deepEqual(row, { pairId: 'p', sliceId: 's', role: 'r', kind: 'k', arm: 'a', sample: 2, decidedBy: 'code', verdict: 'same', at: 'T' });
  assert.deepEqual(Object.keys(row), ['pairId', 'sliceId', 'role', 'kind', 'arm', 'sample', 'decidedBy', 'verdict', 'at']);
});

test('clip and finite', () => {
  assert.equal(clip('short'), 'short');
  assert.equal(clip('x'.repeat(41)), `${'x'.repeat(40)}...`);
  assert.equal(finite(3), 3);
  assert.equal(finite(NaN), 0);
  assert.equal(finite('3'), 0);
});

test('a response is priced from its usage', async () => {
  const { root, usable, spend } = chain();
  const usage = { input_tokens: 1000, output_tokens: 100 };
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(200, message(usage)), home: root, sleep: async () => {}, clean, spend });
  const out = await call(REQUEST);
  assert.equal(out.usd, priceUsage(usage, MODEL));
  assert.ok(out.usd > 0);
  assert.equal(out.response.usage.input_tokens, 1000);
});

test('a response without usage is charged at the estimate for its call', async () => {
  const { root, usable, spend } = chain();
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(200, message(null)), home: root, sleep: async () => {}, clean, spend });
  const out = await call(REQUEST);
  const chars = JSON.stringify(REQUEST.messages).length;
  assert.equal(out.usd, priceUsage({ input_tokens: chars / CHARS_PER_TOKEN, output_tokens: EST_JUDGE_OUTPUT_TOKENS }, MODEL));
});

test('a failed call answers { error } and a limit of the whole chain answers { limit: true }', async () => {
  const { root, usable, spend } = chain();
  const failing = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }), home: root, sleep: async () => {}, clean, spend });
  const err = await failing(REQUEST);
  assert.equal(typeof err.error, 'string');
  assert.equal(err.response, undefined);
  const limited = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(429, { type: 'error', error: { type: 'rate_limit_error', message: "You've hit your limit" } }), home: root, sleep: async () => {}, clean, spend });
  assert.deepEqual(await limited(REQUEST), { limit: true });
});

test('the request messages are cleaned before they are sent; clean is required', async () => {
  const { root, usable, spend, rows } = chain();
  const bodies = [];
  const fetch = async (url, init) => { bodies.push(init.body); return reply(200, message({ input_tokens: 10, output_tokens: 5 })); };
  assert.throws(() => judgeCaller({ usable, judge: { model: MODEL }, fetch, home: root, spend }), TypeError);
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch, home: root, sleep: async () => {}, clean: (t) => t.replaceAll('Zelmira', 'Lucia'), spend });
  const request = { model: MODEL, max_tokens: 64, system: 'judge', messages: [{ role: 'user', content: [{ type: 'text', text: 'Zelmira wrote it' }] }] };
  await call(request);
  const sent = JSON.parse(bodies[0]);
  assert.deepEqual(sent.messages, [{ role: 'user', content: [{ type: 'text', text: 'Lucia wrote it' }] }]);
  assert.equal(sent.system, 'judge');
  assert.equal(request.messages[0].content[0].text, 'Zelmira wrote it');
  const [held, settled] = rows();
  assert.equal(held.usd, upperBoundUsd({ bytes: Buffer.byteLength(bodies[0]), model: MODEL, maxOutput: 64 }));
  assert.equal(held.command, 'slices grade');
  assert.equal(settled.usd, priceUsage({ input_tokens: 10, output_tokens: 5 }, MODEL));
});

test('a refused spend answers { limit: true, spend } and sends nothing', async () => {
  const { root, usable, spend } = chain({ cap: null });
  let sent = 0;
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => { sent += 1; return reply(200, message(null)); }, home: root, clean, spend });
  const out = await call(REQUEST);
  assert.equal(out.limit, true);
  assert.ok(out.spend instanceof SpendStop);
  assert.equal(out.spend.reason, 'no-cap');
  assert.equal(sent, 0);
});

test('a 400 settles at 0 and a network error keeps the reserve', async () => {
  const bad = chain();
  await judgeCaller({ usable: bad.usable, judge: { model: MODEL }, fetch: async () => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }), home: bad.root, clean, spend: bad.spend })(REQUEST);
  assert.deepEqual(bad.rows().map((r) => r.kind), ['reserve', 'settle']);
  assert.equal(bad.rows()[1].usd, 0);
  const down = chain();
  await judgeCaller({ usable: down.usable, judge: { model: MODEL }, fetch: async () => { throw new Error('offline'); }, home: down.root, clean, spend: down.spend })(REQUEST);
  assert.deepEqual(down.rows().map((r) => r.kind), ['reserve']);
});
