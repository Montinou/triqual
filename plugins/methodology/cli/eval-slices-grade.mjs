// `triqual eval slices grade [--budget <usd>] [--concurrency <c>] [--seed <s>] [--paid]`: gives every pair of an arm turn and its
// control turn (pairsOf of lib/eval-slices-pairs.mjs, built from <evals>/slices/results.jsonl and the cases) a verdict row in
// <evals>/slices/verdicts.jsonl: { pairId, sliceId, role, kind, arm, sample, decidedBy, verdict, newDefect, promptHash, model, usd, at }.
// A pair whose two turns normalize to the same action is decided by code: verdict 'same', promptHash and model null, usd 0, newDefect
// false, no model call. Every other pair goes to the pairwise judge (evals/slices/judge.md, lib/eval-slices-judge.mjs): two Messages
// API calls through the credential chain, the turns in opposite orders (which one first is drawn per pair from mulberry32(seed)); the
// row is decidedBy 'judge' with the prompt's hash and model. Pairs that already have a code row or a judge row under the current
// prompt hash are skipped, so a rerun makes no call for them and a changed judge prompt re-judges. A judge reply that is not the
// expected JSON, a failed call or a limit writes no row for that pair (the next run redoes it) and the command exits 1.
// Budget: --budget (default 50 USD) minus the usd of the result rows (counted once each) of the pairs still ungraded when the command
// starts is the judge budget; the spend is the sum of the usd of every judge outcome, a pair that ended on an error or a limit
// included, and the run starts no pair once the spend has reached it (the pair in flight finishes, so it can be overshot). A judge
// budget below the floor of one judge call stops before any call. Code rows need no money and are written without --paid; the judge
// calls need --paid and an entry of the chain with an API key or token. Prints counts, ids and verdicts only: never transcript text,
// judge output or a secret. Last line: `grade: pairs <n>, code <c>, judged <j>, ties <t>, errors <e>; usd <x> of <judge budget>`
// (the counts are the state of the pairs at the end; errors and usd are this run's). Exit codes: 0 every pair has a verdict (or --help);
// 1 errors, a usage limit of every entry, a budget that stops the run or fits no call, no usable entry, a missing --paid or a
// failed write; 2 usage (also an unreadable judge prompt or a judge model without a price).
// Files: <evals>/slices/{cases,results.jsonl,verdicts.jsonl}, evals/slices/judge.md (deps.judgeFile overrides it), the eval-auth file.
// node: built-ins and the eval libraries only. main() is exported for tests and runs only when this file is the entry point.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callMessages, apiChain } from './lib/eval-api.mjs';
import { appendPrivate } from './lib/eval-ask.mjs';
import { ChainExhausted, LIMIT_NOTE, PAID_NOTE, authPath, loadChain, usableChain, withChain } from './lib/eval-auth.mjs';
import { CHARS_PER_TOKEN, EST_JUDGE_OUTPUT_TOKENS, EST_JUDGE_TURN_CHARS, priceUsage } from './lib/eval-slices-budget.mjs';
import { loadSliceJudge, judgePair, renderTail } from './lib/eval-slices-judge.mjs';
import { toMessages } from './lib/eval-slices-messages.mjs';
import { codeCheck, pairsOf } from './lib/eval-slices-pairs.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';
import { runUnits, unitKey } from './lib/eval-slices-units.mjs';
import { mulberry32 } from './lib/eval-stats.mjs';
import { readJsonl } from './lib/eval-store.mjs';

export const SUMMARY = 'give each arm/control pair a code or judge verdict under a budget (slices grade)';

const DEFAULT_BUDGET = 50;
const DEFAULT_CONCURRENCY = 3;
const JUDGE_FILE = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));

const USAGE = [
  'usage:',
  '  triqual eval slices grade [--budget <usd>] [--concurrency <c>] [--seed <s>] [--paid]',
  '      Gives every arm/control pair of <evals dir>/slices/results.jsonl a verdict row in <evals dir>/slices/verdicts.jsonl. Pairs whose two',
  "      turns normalize to the same action are decided by code ('same', no model call, no --paid needed); the others are judged twice, the",
  '      turns in opposite orders. Pairs with a code row or a judge row under the current judge prompt hash are skipped.',
  `      The judge calls the paid API, so they need --paid; only chain entries with an API key or token are used.`,
  `      --budget is in USD (default ${DEFAULT_BUDGET}); what the result rows of the still ungraded pairs cost is taken off it, the rest is the judge budget.`,
  `      --concurrency defaults to ${DEFAULT_CONCURRENCY}. Without --seed the seed is the epoch second, printed (it draws which order is asked first).`,
  '      A judge reply that is not the expected JSON writes no row; the pair is redone by the next run and the command exits 1.',
  '      Last line: `grade: pairs <n>, code <c>, judged <j>, ties <t>, errors <e>; usd <x> of <judge budget>`.',
  '  triqual eval slices grade --help',
  '',
].join('\n');

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
const usd = (x) => String(Number(x.toFixed(4)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const VALUE_FLAGS = ['budget', 'concurrency', 'seed'];

function parseArgs(argv) {
  const opts = { paid: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--paid') { opts.paid = true; continue; }
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (!m || !VALUE_FLAGS.includes(m[1])) return { error: `unknown argument ${clip(arg)}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

// The numbers of the command line, or { error }.
function numbers(opts) {
  const out = { budget: DEFAULT_BUDGET, concurrency: DEFAULT_CONCURRENCY, seed: null };
  if (opts.concurrency !== undefined) {
    out.concurrency = /^\d+$/.test(opts.concurrency) ? Number(opts.concurrency) : NaN;
    if (!Number.isSafeInteger(out.concurrency) || out.concurrency < 1) return { error: '--concurrency must be an integer >= 1' };
  }
  if (opts.budget !== undefined) {
    out.budget = /^\d+(\.\d+)?$/.test(opts.budget) ? Number(opts.budget) : NaN;
    if (!Number.isFinite(out.budget)) return { error: '--budget must be a number of USD >= 0' };
  }
  if (opts.seed !== undefined) {
    if (!/^\d+$/.test(opts.seed) || !Number.isSafeInteger(Number(opts.seed))) return { error: '--seed must be a non-negative integer' };
    out.seed = Number(opts.seed);
  }
  return out;
}

// Every case of <dir> whose content names its own file; unreadable or foreign files are not cases.
function readCases(dir) {
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  const cases = [];
  for (const name of names) {
    let c;
    try { c = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (!isObject(c) || c.sliceId !== name.slice(0, -'.json'.length) || typeof c.role !== 'string' || typeof c.kind !== 'string') continue;
    cases.push(c);
  }
  return cases;
}

// The rendered tail of the conversation before the decision turn of `c`, or null when the transcript cannot be read or cut.
function tailOf(c) {
  if (typeof c?.transcript !== 'string' || !Number.isInteger(c.cutIndex) || c.cutIndex < 0) return null;
  let lines;
  try { lines = readFileSync(c.transcript, 'utf8').split('\n').filter((l) => l !== ''); } catch { return null; }
  if (c.cutIndex >= lines.length) return null;
  return renderTail(toMessages(lines, c.cutIndex).messages);
}

const rowOf = (pair, fields, at) => ({
  pairId: pair.pairId, sliceId: pair.sliceId, role: pair.role, kind: pair.kind, arm: pair.arm, sample: pair.sample, ...fields, at,
});

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, fetch = globalThis.fetch, sleep, now = () => new Date() } = deps;
  const home = deps.home ?? env.HOME ?? homedir();
  const say = (s) => stdout.write(`${s}\n`);
  const fail = (s) => stderr.write(`triqual eval slices grade: ${s}\n`);
  const usage = (m) => { stderr.write(`triqual eval slices grade: ${m}\n${USAGE}`); return 2; };

  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (opts.help) { stdout.write(USAGE); return 0; }
  const num = numbers(opts);
  if (num.error) return usage(num.error);

  let judge;
  try { judge = loadSliceJudge(deps.judgeFile ?? JUDGE_FILE); } catch (err) {
    fail(err?.name === 'JudgePromptError' ? err.message : 'slice judge: unreadable');
    return 2;
  }
  if (priceUsage({}, judge.model) === null) { fail(`no price for model: ${judge.model}`); return 2; }

  const paths = slicesPaths(env, home);
  const seed = num.seed ?? Math.floor(now().getTime() / 1000);
  const cases = readCases(paths.cases);
  const caseById = new Map(cases.map((c) => [c.sliceId, c]));
  const results = [];
  const seen = new Set();
  for (const r of readJsonl(paths.results).rows) {
    if (typeof r.sliceId !== 'string' || typeof r.arm !== 'string' || !Array.isArray(r.action) || seen.has(unitKey(r))) continue;
    seen.add(unitKey(r));
    results.push(r);
  }
  const pairs = pairsOf(results, cases);

  // The verdict of every pair that counts as graded: a code row, or a judge row under the current prompt hash.
  const graded = new Map();
  for (const v of readJsonl(paths.verdicts).rows) {
    if (typeof v.pairId !== 'string') continue;
    if (v.decidedBy === 'code' || (v.decidedBy === 'judge' && v.promptHash === judge.hash)) graded.set(v.pairId, v);
  }
  const ungraded = pairs.filter((p) => !graded.has(p.pairId));

  // The judge budget: what is left of --budget after the result rows (each once) of the pairs still ungraded.
  const counted = new Map();
  for (const p of ungraded) for (const r of [p.a, p.b]) counted.set(unitKey(r), finite(r.usd));
  const judgeBudget = Math.max(0, num.budget - [...counted.values()].reduce((t, x) => t + x, 0));

  // Code decisions cost nothing: written first, whatever happens to the judge calls.
  const toJudge = [];
  try {
    for (const p of ungraded) {
      if (codeCheck(p) === 'same') {
        const row = rowOf(p, { decidedBy: 'code', verdict: 'same', newDefect: false, promptHash: null, model: null, usd: 0 }, now().toISOString());
        appendPrivate(paths.verdicts, row);
        graded.set(p.pairId, row);
      } else toJudge.push(p);
    }
  } catch (err) {
    fail(`write failed: ${err?.code ?? err?.name ?? 'error'}`);
    return 1;
  }

  let errors = 0;
  let spent = 0;
  const reasons = new Set();
  const finish = () => {
    const rows = pairs.map((p) => graded.get(p.pairId)).filter((v) => v !== undefined);
    const code = rows.filter((v) => v.decidedBy === 'code').length;
    const judged = rows.filter((v) => v.decidedBy === 'judge').length;
    const ties = rows.filter((v) => v.decidedBy === 'judge' && v.verdict === 'tie').length;
    say(`grade: pairs ${pairs.length}, code ${code}, judged ${judged}, ties ${ties}, errors ${errors}; usd ${usd(spent)} of ${usd(judgeBudget)}`);
    return code + judged === pairs.length && errors === 0;
  };

  if (toJudge.length === 0) return finish() ? 0 : 1;

  if (!opts.paid) { finish(); fail(PAID_NOTE); return 1; }
  let chain;
  try { chain = loadChain(authPath(env, home)); } catch (err) { fail(err?.name === 'AuthError' ? err.message : 'eval-auth file: unreadable'); return 1; }
  const { usable, skippedOauth } = apiChain(usableChain(chain, { paid: true }));
  if (skippedOauth > 0) say(`skipped oauth ${skippedOauth}`);
  if (usable.length === 0) { fail(`no usable credential entry (skipped oauth ${skippedOauth})`); return 1; }

  // The floor of one judge call: the turns and the answer of the estimate of lib/eval-slices-budget.mjs, no conversation tail.
  const floor = priceUsage({ input_tokens: EST_JUDGE_TURN_CHARS / CHARS_PER_TOKEN, output_tokens: EST_JUDGE_OUTPUT_TOKENS }, judge.model);
  if (judgeBudget < floor) {
    finish();
    fail(`the budget left (${usd(judgeBudget)} USD) fits no judge call`);
    return 1;
  }

  const rand = mulberry32(seed);
  const swaps = new Map(toJudge.map((p) => [p.pairId, rand() < 0.5]));
  say(`seed ${seed}`);

  const runner = withChain(usable, (request, entry) => callMessages(request, entry, { fetch, home, sleep }));
  // Every priced response counts: a response without usage is charged at the estimate for its call.
  const priceOf = (request, response) => {
    const u = response?.usage;
    const chars = JSON.stringify(request.messages).length;
    const usage = isObject(u) ? u : { input_tokens: chars / CHARS_PER_TOKEN, output_tokens: EST_JUDGE_OUTPUT_TOKENS };
    const cost = priceUsage(usage, judge.model);
    return Number.isFinite(cost) ? Math.max(0, cost) : 0;
  };
  const call = async (request) => {
    let res;
    try { res = (await runner.run(request)).result; } catch (err) {
      if (err instanceof ChainExhausted) return { limit: true };
      throw err;
    }
    if (res?.response === undefined) return { error: typeof res?.error === 'string' ? res.error : 'judge call failed' };
    return { response: res.response, usd: priceOf(request, res.response) };
  };

  // Every outcome is handed to runUnits as a response, so its usd is priced and counted against the budget, errors and limits included.
  const attempt = async (pair) => {
    const tail = tailOf(caseById.get(pair.sliceId));
    if (tail === null) return { response: { error: 'transcript unreadable', usd: 0 } };
    return { response: await judgePair({ judge, tail, a: pair.a.action, b: pair.b.action, swapFirst: swaps.get(pair.pairId), call }) };
  };
  const price = (pair, outcome) => finite(outcome.usd);
  const onDone = (pair, outcome) => {
    spent += finite(outcome.usd);
    if (outcome.limit) throw new ChainExhausted(usable.map((e) => e.name));
    if (outcome.error !== undefined) {
      errors += 1;
      reasons.add(clip(String(outcome.error)));
      return;
    }
    const row = rowOf(pair, {
      decidedBy: 'judge', verdict: outcome.verdict, newDefect: outcome.newDefect, promptHash: judge.hash, model: judge.model, usd: finite(outcome.usd),
    }, now().toISOString());
    appendPrivate(paths.verdicts, row);
    graded.set(pair.pairId, row);
  };

  let r;
  try {
    r = await runUnits({ units: toJudge.map((p) => [p]), attempt, price, budget: judgeBudget, concurrency: num.concurrency, onDone });
  } catch (err) {
    finish();
    fail(`grade failed: ${err?.code ?? err?.name ?? 'error'}`);
    return 1;
  }
  const complete = finish();
  if (reasons.size > 0) fail(`judge errors: ${[...reasons].slice(0, 3).join('; ')}`);
  if (r.stopped === 'limit') fail(LIMIT_NOTE);
  if (r.stopped === 'budget') fail(`the budget of ${usd(judgeBudget)} USD for the judge was reached`);
  return r.stopped === null && complete ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
