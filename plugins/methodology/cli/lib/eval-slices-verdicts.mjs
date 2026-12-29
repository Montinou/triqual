// What `triqual eval slices grade` and `triqual eval slices validate` share when they write <evals>/slices/verdicts.jsonl: one
// verdict-row builder and one judge caller, so the two commands cannot drift apart on the file validateJudge reads.
// verdictRow(pair, fields, at) -> { pairId, sliceId, role, kind, arm, sample, ...fields, at }, the row schema of `slices grade`.
// judgeCaller({ usable, judge, fetch, home, sleep, clean, spend }) -> async call(request), the `call` of judgePair
// (lib/eval-slices-judge.mjs): one Messages API request through the credential chain `usable`, its messages cleaned by `clean`
// (messageCleaner, required) before they are sent, a paid entry under `spend` = { authFile, command, now }. Answered
// { response, usd } (a response without usage is charged at the estimate for its call), { error } (no response), { limit: true }
// (every entry used up) or { limit: true, spend: <SpendStop> } (the guard refused the call). cleanTurn(action, clean) is the
// cleaned content of a candidate turn, to be called before judgePair renders it. clip and finite are the small helpers both
// commands print and price with. No file is read or written here; the guard writes the spend ledger. node: built-ins and the eval
// libraries only.
import { callMessages } from './eval-api.mjs';
import { ChainExhausted, SpendStop, withChain } from './eval-auth.mjs';
import { CHARS_PER_TOKEN, EST_JUDGE_OUTPUT_TOKENS, priceUsage } from './eval-slices-budget.mjs';
import { cleanMessages } from './eval-slices-request.mjs';
import { upperBoundUsd } from './eval-spend.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
export const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const verdictRow = (pair, fields, at) => ({
  pairId: pair.pairId, sliceId: pair.sliceId, role: pair.role, kind: pair.kind, arm: pair.arm, sample: pair.sample, ...fields, at,
});

export const cleanTurn = (action, clean) => cleanMessages([{ role: 'assistant', content: action }], clean)[0].content;

export function judgeCaller({ usable, judge, fetch, home, sleep, clean, spend }) {
  if (typeof clean !== 'function') throw new TypeError('judgeCaller: clean is required');
  // The guard's amounts: no judge request carries cache_control; a limit and an error that was not billed cost nothing, and a
  // result without usage keeps its reserve.
  const estimate = (request) => upperBoundUsd({ bytes: Buffer.byteLength(JSON.stringify(request)), model: request.model, maxOutput: request.max_tokens });
  const cost = (result, request) => {
    if (result?.limit === true || result?.unbilled === true) return 0;
    const usage = result?.response?.usage;
    return isObject(usage) ? priceUsage(usage, request.model) : null;
  };
  const runner = withChain(usable, (request, entry) => callMessages(request, entry, { fetch, home, sleep }), { spend: spend && { ...spend, estimate, cost } });
  // Every priced response counts: a response without usage is charged at the estimate for its call.
  const priceOf = (request, response) => {
    const u = response?.usage;
    const chars = JSON.stringify(request.messages).length;
    const usage = isObject(u) ? u : { input_tokens: chars / CHARS_PER_TOKEN, output_tokens: EST_JUDGE_OUTPUT_TOKENS };
    const cost = priceUsage(usage, judge.model);
    return Number.isFinite(cost) ? Math.max(0, cost) : 0;
  };
  return async (given) => {
    const request = { ...given, messages: cleanMessages(given.messages, clean) };
    let res;
    try { res = (await runner.run(request)).result; } catch (err) {
      if (err instanceof ChainExhausted) return { limit: true };
      if (err instanceof SpendStop) return { limit: true, spend: err };
      throw err;
    }
    if (res?.response === undefined) return { error: typeof res?.error === 'string' ? res.error : 'judge call failed' };
    return { response: res.response, usd: priceOf(request, res.response) };
  };
}
