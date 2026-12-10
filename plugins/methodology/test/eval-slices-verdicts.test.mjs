// Tests for the shared verdict helpers of `slices grade` and `slices validate` (cli/lib/eval-slices-verdicts.mjs): the verdict row
// schema and the judge caller (response with its price, a response without usage charged at the estimate, a failed call, a limit).
// Synthetic only: a temp credential chain file and an injected fetch; no network, no real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiChain } from '../cli/lib/eval-api.mjs';
import { loadChain, usableChain } from '../cli/lib/eval-auth.mjs';
import { CHARS_PER_TOKEN, EST_JUDGE_OUTPUT_TOKENS, priceUsage } from '../cli/lib/eval-slices-budget.mjs';
import { clip, finite, judgeCaller, verdictRow } from '../cli/lib/eval-slices-verdicts.mjs';

const MODEL = 'claude-opus-5-5';
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');

function chain() {
  const root = mkdtempSync(join(tmpdir(), 'slices-verdicts-'));
  const file = join(root, 'auth.json');
  writeFileSync(file, JSON.stringify({ chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true }] }));
  return { root, usable: apiChain(usableChain(loadChain(file), { paid: true })).usable };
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
  const { root, usable } = chain();
  const usage = { input_tokens: 1000, output_tokens: 100 };
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(200, message(usage)), home: root, sleep: async () => {} });
  const out = await call(REQUEST);
  assert.equal(out.usd, priceUsage(usage, MODEL));
  assert.ok(out.usd > 0);
  assert.equal(out.response.usage.input_tokens, 1000);
});

test('a response without usage is charged at the estimate for its call', async () => {
  const { root, usable } = chain();
  const call = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(200, message(null)), home: root, sleep: async () => {} });
  const out = await call(REQUEST);
  const chars = JSON.stringify(REQUEST.messages).length;
  assert.equal(out.usd, priceUsage({ input_tokens: chars / CHARS_PER_TOKEN, output_tokens: EST_JUDGE_OUTPUT_TOKENS }, MODEL));
});

test('a failed call answers { error } and a limit of the whole chain answers { limit: true }', async () => {
  const { root, usable } = chain();
  const failing = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }), home: root, sleep: async () => {} });
  const err = await failing(REQUEST);
  assert.equal(typeof err.error, 'string');
  assert.equal(err.response, undefined);
  const limited = judgeCaller({ usable, judge: { model: MODEL }, fetch: async () => reply(429, { type: 'error', error: { type: 'rate_limit_error', message: "You've hit your limit" } }), home: root, sleep: async () => {} });
  assert.deepEqual(await limited(REQUEST), { limit: true });
});
