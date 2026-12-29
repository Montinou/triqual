// Prices slice replay calls and estimates what a round costs, so a paid round can be refused or its sample cut to a budget.
// Prices come from prices.json (PRICES of eval-plans.mjs), list prices in USD per million tokens; every figure is an estimate.
// Pure functions, no I/O. Files: this module (read by the slices run command). node: built-ins only.
import { PRICES } from './eval-plans.mjs';

export const CHARS_PER_TOKEN = 3.5;
export const EST_OUTPUT_TOKENS = 2000;
export const JUDGE_MODEL = 'claude-opus-5-5';
export const JUDGE_TAIL_CHARS = 30000;
export const EST_JUDGE_TURN_CHARS = 8000;
export const EST_JUDGE_OUTPUT_TOKENS = 1000;

const tokens = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const priceOf = (model, prices) => {
  if (typeof model !== 'string') return null;
  return prices[model] ?? prices[model.replace(/-\d{8}$/, '').replace(/\[.*\]$/, '')] ?? null;
};

// The USD of one usage object ({ input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }) of
// `model`, cache creation at the 5-minute write price; null for a model that `prices` does not list. A prompt (input plus
// both cache counts) over `long.over` takes the `long` prices for the whole call; `batch` halves the sum.
export function priceUsage(usage, model, prices = PRICES, { batch = false } = {}) {
  const p = priceOf(model, prices);
  if (p === null) return null;
  const u = usage ?? {};
  const input = tokens(u.input_tokens);
  const read = tokens(u.cache_read_input_tokens);
  const written = tokens(u.cache_creation_input_tokens);
  const tier = p.long && input + read + written > p.long.over ? p.long : p;
  const usd = (input * tier.input + tokens(u.output_tokens) * tier.output
    + read * tier.cacheRead + written * tier.cacheWrite5m) / 1e6;
  return batch ? usd / 2 : usd;
}

// The estimate of a round. `slices` is [{ sliceId, prefixChars }], `arms` the arms object: control runs k times as `control` and
// k times as `control-b`, every other arm k times. Per slice, the first call of a (model, effort) writes the prefix to the cache
// and every later one reads it; each call adds EST_OUTPUT_TOKENS of output. Judging is 2 calls per pair, pairs = slices x
// (arms other than control + 1) x k. A model of an arm or the judge that `prices` does not list would cost 0 and let any round pass
// the budget, so estimate throws an Error whose `unpriced` is the list of those model ids and whose message names only them.
export function estimate({ slices, arms, k, prices = PRICES }) {
  const names = Object.keys(arms);
  const unpriced = [...new Set([...names.map((n) => arms[n].model), JUDGE_MODEL])].filter((m) => priceOf(m, prices) === null);
  if (unpriced.length > 0) {
    throw Object.assign(new Error(`no price for model: ${unpriced.map(String).join(', ')}`), { unpriced });
  }
  const units = [];
  for (const name of names) {
    const runs = name === 'control' ? 2 : 1;
    for (let r = 0; r < runs; r++) for (let s = 0; s < k; s++) units.push(arms[name]);
  }
  let calls = 0;
  let runUsd = 0;
  for (const slice of slices) {
    const prefixTokens = slice.prefixChars / CHARS_PER_TOKEN;
    const written = new Set();
    for (const { model, effort } of units) {
      const key = `${model}|${effort}`;
      const usage = written.has(key)
        ? { cache_read_input_tokens: prefixTokens, output_tokens: EST_OUTPUT_TOKENS }
        : { cache_creation_input_tokens: prefixTokens, output_tokens: EST_OUTPUT_TOKENS };
      written.add(key);
      calls += 1;
      runUsd += priceUsage(usage, model, prices);
    }
  }
  const pairs = slices.length * names.length * k;
  const judgeCalls = 2 * pairs;
  let judgeUsd = 0;
  for (const slice of slices) {
    const input = (Math.min(slice.prefixChars, JUDGE_TAIL_CHARS) + EST_JUDGE_TURN_CHARS) / CHARS_PER_TOKEN;
    const one = priceUsage({ input_tokens: input, output_tokens: EST_JUDGE_OUTPUT_TOKENS }, JUDGE_MODEL, prices);
    judgeUsd += one * 2 * names.length * k;
  }
  return { calls, runUsd, judgeCalls, judgeUsd, usd: runUsd + judgeUsd };
}

// Slices per kind that give about 40 pairs over `kinds` kinds and k samples.
export const defaultPerKind = (kinds, k) => Math.ceil(40 / (kinds * k));

// The largest n <= perKind whose estimateAt(n).usd is within budget; 0 when not even one fits.
export function fitPerKind(perKind, estimateAt, budget) {
  for (let n = perKind; n >= 1; n--) if (estimateAt(n).usd <= budget) return n;
  return 0;
}
