// `triqual eval slices grade [--budget <usd> | --judge-budget <usd>] [--concurrency <c>] [--seed <s>] [--paid]`: gives every pair of an arm turn and its
// control turn (pairsOf of lib/eval-slices-pairs.mjs, built from <evals>/slices/results.jsonl and the cases) a verdict row in
// <evals>/slices/verdicts.jsonl: { pairId, sliceId, role, kind, arm, sample, decidedBy, verdict, newDefect, promptHash, model, usd, at }.
// A pair whose two turns normalize to the same action is decided by code: verdict 'same', promptHash and model null, usd 0, newDefect
// false, no model call. Every other pair goes to the pairwise judge (evals/slices/judge.md, lib/eval-slices-judge.mjs): two Messages
// API calls through the credential chain, the turns in opposite orders (which one first is drawn per pair from mulberry32(seed)); the
// row is decidedBy 'judge' with the prompt's hash and model. The tail and both turns are cleaned before they are sent (credentials,
// personal data and the names of <evals>/review/names.txt); a paid entry must be cleared for session text ("sessions": true) and every
// call reserves its upper bound under the weekly cap of the eval-auth file, in eval-spend.jsonl beside it.
// Pairs that already have a code row or a judge row under the current
// prompt hash are skipped, so a rerun makes no call for them and a changed judge prompt re-judges. A judge reply that is not the
// expected JSON, a failed call or a limit writes no row for that pair (the next run redoes it) and the command exits 1.
// Budget: --budget (default 50 USD) minus the usd of the result rows (counted once each) of the pairs still ungraded when the command
// starts is the judge budget (--judge-budget <usd>, exclusive with --budget, is the judge budget itself, used as is: the round passes
// the budget it has left, and the usd of its ungraded rows is already spent, so it is not subtracted again); the spend is the sum of the usd of every judge outcome, a pair that ended on an error or a limit
// included, and the run starts no pair once the spend has reached it (the pair in flight finishes, so it can be overshot). A judge
// budget below the floor of one judge call stops before any call. Code rows need no money and are written without --paid; the judge
// calls need --paid and an entry of the chain with an API key or token. Prints counts, ids and verdicts only: never transcript text,
// judge output or a secret. Last line: `grade: pairs <n>, code <c>, judged <j>, ties <t>, errors <e>; usd <x> of <judge budget>`
// (the counts are the state of the pairs at the end; errors and usd are this run's). Exit codes: 0 every pair has a verdict (or --help);
// 1 errors, a usage limit of every entry, a budget that stops the run or fits no call, no usable entry, a missing --paid, the spend
// cap, an unreadable names list or a failed write; 2 usage (also an unreadable judge prompt or a judge model without a price).
// Files: <evals>/slices/{cases,results.jsonl,verdicts.jsonl}, <evals>/review/names.txt, evals/slices/judge.md (deps.judgeFile
// overrides it), the eval-auth file and its spend ledger.
// node: built-ins and the eval libraries only. main() is exported for tests and runs only when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apiChain } from './lib/eval-api.mjs';
import { appendPrivate } from './lib/eval-ask.mjs';
import { ChainExhausted, LIMIT_NOTE, PAID_NOTE, authPath, clearanceNote, loadChain, spendNote, usableChain } from './lib/eval-auth.mjs';
import { evalsDir } from './lib/eval-paths.mjs';
import { CHARS_PER_TOKEN, EST_JUDGE_OUTPUT_TOKENS, EST_JUDGE_TURN_CHARS, priceUsage } from './lib/eval-slices-budget.mjs';
import { readCases, tailOf, uniqueResults } from './lib/eval-slices-cases.mjs';
import { loadSliceJudge, judgePair } from './lib/eval-slices-judge.mjs';
import { codeCheck, pairsOf } from './lib/eval-slices-pairs.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';
import { messageCleaner } from './lib/eval-slices-request.mjs';
import { runUnits, unitKey } from './lib/eval-slices-units.mjs';
import { cleanTurn, clip, finite, judgeCaller, verdictRow } from './lib/eval-slices-verdicts.mjs';
import { mulberry32 } from './lib/eval-stats.mjs';
import { readJsonl } from './lib/eval-store.mjs';

export const SUMMARY = 'give each arm/control pair a code or judge verdict under a budget (slices grade)';

const DEFAULT_BUDGET = 50;
const DEFAULT_CONCURRENCY = 3;
const JUDGE_FILE = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));

const USAGE = [
  'usage:',
  '  triqual eval slices grade [--budget <usd> | --judge-budget <usd>] [--concurrency <c>] [--seed <s>] [--paid]',
  '      Gives every arm/control pair of <evals dir>/slices/results.jsonl a verdict row in <evals dir>/slices/verdicts.jsonl. Pairs whose two',
  "      turns normalize to the same action are decided by code ('same', no model call, no --paid needed); the others are judged twice, the",
  '      turns in opposite orders. Pairs with a code row or a judge row under the current judge prompt hash are skipped.',
  `      The judge calls the paid API, so they need --paid; only chain entries with an API key or token are used.`,
  `      --budget is in USD (default ${DEFAULT_BUDGET}); what the result rows of the still ungraded pairs cost is taken off it, the rest is the judge budget.`,
  '      --judge-budget <usd> (not with --budget) is the judge budget itself: the spend cap of the judge calls, nothing is taken off it.',
  `      --concurrency defaults to ${DEFAULT_CONCURRENCY}. Without --seed the seed is the epoch second, printed (it draws which order is asked first).`,
  '      A judge reply that is not the expected JSON writes no row; the pair is redone by the next run and the command exits 1.',
  '      Last line: `grade: pairs <n>, code <c>, judged <j>, ties <t>, errors <e>; usd <x> of <judge budget>`.',
  '  triqual eval slices grade --help',
  '',
].join('\n');

const usd = (x) => String(Number(x.toFixed(4)));

const VALUE_FLAGS = ['budget', 'judge-budget', 'concurrency', 'seed'];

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
  const out = { budget: DEFAULT_BUDGET, judgeBudget: null, concurrency: DEFAULT_CONCURRENCY, seed: null };
  if (opts.budget !== undefined && opts['judge-budget'] !== undefined) return { error: '--budget and --judge-budget cannot be used together' };
  if (opts.concurrency !== undefined) {
    out.concurrency = /^\d+$/.test(opts.concurrency) ? Number(opts.concurrency) : NaN;
    if (!Number.isSafeInteger(out.concurrency) || out.concurrency < 1) return { error: '--concurrency must be an integer >= 1' };
  }
  if (opts.budget !== undefined) {
    out.budget = /^\d+(\.\d+)?$/.test(opts.budget) ? Number(opts.budget) : NaN;
    if (!Number.isFinite(out.budget)) return { error: '--budget must be a number of USD >= 0' };
  }
  if (opts['judge-budget'] !== undefined) {
    out.judgeBudget = /^\d+(\.\d+)?$/.test(opts['judge-budget']) ? Number(opts['judge-budget']) : NaN;
    if (!Number.isFinite(out.judgeBudget)) return { error: '--judge-budget must be a number of USD >= 0' };
  }
  if (opts.seed !== undefined) {
    if (!/^\d+$/.test(opts.seed) || !Number.isSafeInteger(Number(opts.seed))) return { error: '--seed must be a non-negative integer' };
    out.seed = Number(opts.seed);
  }
  return out;
}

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
  const results = uniqueResults(readJsonl(paths.results).rows);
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
  const judgeBudget = num.judgeBudget ?? Math.max(0, num.budget - [...counted.values()].reduce((t, x) => t + x, 0));

  // Code decisions cost nothing: written first, whatever happens to the judge calls.
  const toJudge = [];
  try {
    for (const p of ungraded) {
      if (codeCheck(p) === 'same') {
        const row = verdictRow(p, { decidedBy: 'code', verdict: 'same', newDefect: false, promptHash: null, model: null, usd: 0 }, now().toISOString());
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
  const authFile = authPath(env, home);
  let chain;
  try { chain = loadChain(authFile); } catch (err) { fail(err?.name === 'AuthError' ? err.message : 'eval-auth file: unreadable'); return 1; }
  const { usable, skippedOauth } = apiChain(usableChain(chain, { paid: true }));
  if (skippedOauth > 0) say(`skipped oauth ${skippedOauth}`);
  if (usable.length === 0) { fail(clearanceNote(chain, authFile) ?? `no usable credential entry (skipped oauth ${skippedOauth})`); return 1; }
  let clean;
  try { clean = messageCleaner(evalsDir(env, home)); } catch { fail('the names list is unreadable'); return 1; }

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

  const call = judgeCaller({ usable, judge, fetch, home, sleep, clean, spend: { authFile, command: 'slices grade', now } });

  // Every outcome is handed to runUnits as a response, so its usd is priced and counted against the budget, errors and limits included.
  const attempt = async (pair) => {
    const tail = tailOf(caseById.get(pair.sliceId), clean);
    if (tail === null) return { response: { error: 'transcript unreadable', usd: 0 } };
    const [a, b] = [cleanTurn(pair.a.action, clean), cleanTurn(pair.b.action, clean)];
    return { response: await judgePair({ judge, tail, a, b, swapFirst: swaps.get(pair.pairId), call }) };
  };
  const price = (pair, outcome) => finite(outcome.usd);
  const onDone = (pair, outcome) => {
    spent += finite(outcome.usd);
    if (outcome.spend) throw outcome.spend;
    if (outcome.limit) throw new ChainExhausted(usable.map((e) => e.name));
    if (outcome.error !== undefined) {
      errors += 1;
      reasons.add(clip(String(outcome.error)));
      return;
    }
    const row = verdictRow(pair, {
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
  if (r.spend) fail(spendNote(r.spend, authFile));
  return r.stopped === null && complete ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
