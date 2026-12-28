import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARS_PER_TOKEN, EST_OUTPUT_TOKENS, JUDGE_MODEL, JUDGE_TAIL_CHARS, EST_JUDGE_TURN_CHARS, EST_JUDGE_OUTPUT_TOKENS,
  priceOf, priceUsage, estimate, defaultPerKind, fitPerKind,
} from '../cli/lib/eval-slices-budget.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('constants', () => {
  assert.equal(CHARS_PER_TOKEN, 3.5);
  assert.equal(EST_OUTPUT_TOKENS, 2000);
  assert.equal(JUDGE_MODEL, 'claude-opus-5-5');
  assert.equal(JUDGE_TAIL_CHARS, 30000);
  assert.equal(EST_JUDGE_TURN_CHARS, 8000);
  assert.equal(EST_JUDGE_OUTPUT_TOKENS, 1000);
});

test('priceUsage sums input, output, cache read and cache creation at the 5-minute write price', () => {
  const usage = { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 };
  near(priceUsage(usage, 'claude-sonnet-5-5'), 2 + 10 + 0.1 + 2.5);
});

test('priceUsage: missing usage fields count as zero; a date or [..] suffix is stripped; an unknown model is null', () => {
  near(priceUsage({ output_tokens: 1e6 }, 'claude-sonnet-5-5-20260101'), 10);
  near(priceUsage({ output_tokens: 1e6 }, 'claude-sonnet-5-5[1m]'), 10);
  assert.equal(priceUsage({ output_tokens: 1 }, 'claude-unknown-9'), null);
  assert.equal(priceUsage({ output_tokens: 1 }, 'claude-sonnet-5-5', {}), null);
});

test('priceUsage: Haiku 5.5 over 100,000 prompt counts (input plus both cache counts) takes the long prices for the whole call', () => {
  const over = { input_tokens: 60000, output_tokens: 1000, cache_read_input_tokens: 50000 };
  near(priceUsage(over, 'claude-haiku-5-5'), (60000 * 0.5 + 1000 * 2.5 + 50000 * 0.05) / 1e6);
  const written = { input_tokens: 50000, cache_read_input_tokens: 25000, cache_creation_input_tokens: 25001 };
  near(priceUsage(written, 'claude-haiku-5-5'), (50000 * 0.5 + 25000 * 0.05 + 25001 * 0.625) / 1e6);
  const at = { input_tokens: 60000, output_tokens: 1000, cache_read_input_tokens: 40000 };
  near(priceUsage(at, 'claude-haiku-5-5'), (60000 * 0.1 + 1000 * 0.5 + 40000 * 0.01) / 1e6);
});

test('priceUsage with batch halves every component', () => {
  const usage = { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 };
  near(priceUsage(usage, 'claude-sonnet-5-5', undefined, { batch: true }), (2 + 10 + 0.1 + 2.5) / 2);
  assert.equal(priceUsage(usage, 'claude-unknown-9', undefined, { batch: true }), null);
});

test('priceOf gives the price entry of a model, suffixes stripped, and null for one not listed', () => {
  const prices = { 'claude-sonnet-5-5': { input: 2 } };
  assert.equal(priceOf('claude-sonnet-5-5-20260101', prices), prices['claude-sonnet-5-5']);
  assert.equal(priceOf('claude-unknown-9', prices), null);
  assert.equal(priceOf(undefined, prices), null);
});

test('defaultPerKind spreads 40 pairs over kinds and k', () => {
  assert.equal(defaultPerKind(3, 2), 7);
  assert.equal(defaultPerKind(2, 2), 10);
  assert.equal(defaultPerKind(1, 2), 20);
});

test('estimate: one 35000-character slice, control and low, k 2', () => {
  const arms = { control: { model: 'claude-sonnet-5-5', effort: 'high' }, low: { model: 'claude-sonnet-5-5', effort: 'low' } };
  const e = estimate({ slices: [{ sliceId: 's1', prefixChars: 35000 }], arms, k: 2, prices: undefined });
  assert.equal(e.calls, 6);
  assert.equal(e.judgeCalls, 8);
  // 10000 prefix tokens: 2 writes at 2.5, 4 reads at 0.1, 6 outputs of 2000 tokens at 10 USD per million.
  near(e.runUsd, 2 * 0.025 + 4 * 0.001 + 6 * 0.02);
  // judge input (30000 + 8000) / 3.5 tokens at 4 USD per million, 1000 output tokens at 20 USD per million.
  near(e.judgeUsd, 8 * ((38000 / 3.5) * 4 / 1e6 + 0.02));
  near(e.usd, e.runUsd + e.judgeUsd);
});

test('estimate: a prefix shorter than the judge tail counts whole; a cache write is per slice and (model, effort)', () => {
  const arms = { control: { model: 'claude-sonnet-5-5', effort: 'high' } };
  const e = estimate({ slices: [{ sliceId: 'a', prefixChars: 3500 }, { sliceId: 'b', prefixChars: 3500 }], arms, k: 1, prices: undefined });
  assert.equal(e.calls, 4);
  assert.equal(e.judgeCalls, 4);
  // per slice: control (write) and control-b (read) of 1000 tokens; 2000 output tokens each.
  near(e.runUsd, 2 * (1000 * 2.5 / 1e6 + 1000 * 0.1 / 1e6 + 2 * 0.02));
  near(e.judgeUsd, 4 * ((3500 + 8000) / 3.5 * 4 / 1e6 + 0.02));
});

test('estimate throws, naming only the unpriced model ids, for an arm model missing from prices', () => {
  const arms = { control: { model: 'sonnet', effort: 'high' }, low: { model: 'claude-sonnet-5-5', effort: 'low' }, mid: { model: 'sonnet', effort: 'low' } };
  const slices = [{ sliceId: 'secret-slice', prefixChars: 35000 }];
  assert.throws(() => estimate({ slices, arms, k: 2 }), (err) => {
    assert.deepEqual(err.unpriced, ['sonnet']);
    assert.match(err.message, /sonnet/);
    assert.doesNotMatch(err.message, /claude-sonnet-5-5|secret-slice|35000/);
    return true;
  });
});

test('estimate throws for a prices table that lacks the judge model, and for an empty table', () => {
  const arms = { control: { model: 'claude-sonnet-5-5', effort: 'high' } };
  const slices = [{ sliceId: 's1', prefixChars: 3500 }];
  const prices = { 'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5 } };
  assert.throws(() => estimate({ slices, arms, k: 1, prices }), (err) => {
    assert.deepEqual(err.unpriced, [JUDGE_MODEL]);
    assert.ok(err.message.includes(JUDGE_MODEL));
    return true;
  });
  assert.throws(() => estimate({ slices, arms, k: 1, prices: {} }), (err) => {
    assert.deepEqual(err.unpriced, ['claude-sonnet-5-5', JUDGE_MODEL]);
    return true;
  });
});

test('fitPerKind: the largest n at or under perKind within budget, 0 when none fits', () => {
  const at = (n) => ({ usd: n * 3 });
  assert.equal(fitPerKind(10, at, 10), 3);
  assert.equal(fitPerKind(2, at, 100), 2);
  assert.equal(fitPerKind(10, at, 2), 0);
  assert.equal(fitPerKind(0, at, 100), 0);
});
