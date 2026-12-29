// `triqual eval slices validate [--budget <usd>] [--paid]`: re-validates the slice judge against the owner's gold labels (<evals>/slices/gold.jsonl,
// written by the calibration page, never by this command). Every gold pair that has no judge row under the current prompt hash is
// judged (lib/eval-slices-judge.mjs, two Messages API calls through the credential chain, the turns in opposite orders, which one
// first alternates with the pair's position) and the verdict row is appended to <evals>/slices/verdicts.jsonl in the schema of
// `slices grade`; pairs already judged under the hash cost no call. Then validateJudge (lib/eval-slices-gold.mjs) gives the confusion
// counts, and the command prints the one line
//   judge <hash 12> <model>: TPR <x> [<l>, <u>], TNR <y> [<l>, <u>]; positives <p>, negatives <n>, undecided <u>: usable
// or `: unusable (<reason>)` (a rate of an empty class prints n/a). A gold pair with no result rows, no case or an unreadable
// transcript is not judged and counts as undecided. Judge calls need --paid and an entry of the chain with an API key or token. The
// tail and both turns are cleaned before they are sent (credentials, personal data and the names of <evals>/review/names.txt; an
// unreadable list exits 1); a paid entry must be cleared for session text ("sessions": true) and every call reserves its upper bound
// under the weekly cap of the eval-auth file, in eval-spend.jsonl beside it; a refused reserve stops the run and exits 1. A
// judge reply that is not the expected JSON, a failed call or a usage limit writes no row for that pair and the command exits 1
// (a limit stops the run; the line is still printed from what is known). Prints counts, the hash, the model and rates only: never
// transcript text, judge output or a secret. --budget <usd> caps the judge spend of the run (the sum of the usd of the judge outcomes,
// errors included): no pair is started once the spend has reached it (the pair in flight finishes, so it can be overshot); a run
// stopped that way is partial, prints `unusable (budget reached)` whatever the counts say, and exits 1. Without --budget there is no cap.
// Exit codes: 0 computed (usable or not, or --help); 1 a judge error, a limit, no gold file or rows, no usable credential entry,
// a missing --paid or a failed write; 2 usage (also an unreadable judge prompt or a judge model without a price).
// Files: <evals>/slices/{cases,results.jsonl,gold.jsonl (read only),verdicts.jsonl}, <evals>/review/names.txt, evals/slices/judge.md
// (deps.judgeFile overrides it), the eval-auth file and its spend ledger. node: built-ins and the eval libraries only. main() is
// exported for tests and runs only when this file is the entry point.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apiChain } from './lib/eval-api.mjs';
import { appendPrivate } from './lib/eval-ask.mjs';
import { LIMIT_NOTE, PAID_NOTE, authPath, clearanceNote, loadChain, spendNote, usableChain } from './lib/eval-auth.mjs';
import { evalsDir } from './lib/eval-paths.mjs';
import { priceUsage } from './lib/eval-slices-budget.mjs';
import { readCases, tailOf, uniqueResults } from './lib/eval-slices-cases.mjs';
import { validateJudge } from './lib/eval-slices-gold.mjs';
import { loadSliceJudge, judgePair } from './lib/eval-slices-judge.mjs';
import { pairsOf } from './lib/eval-slices-pairs.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';
import { messageCleaner } from './lib/eval-slices-request.mjs';
import { cleanTurn, clip, finite, judgeCaller, verdictRow } from './lib/eval-slices-verdicts.mjs';
import { readJsonl } from './lib/eval-store.mjs';

export const SUMMARY = 'judge the gold pairs under the current prompt and report TPR/TNR usability (slices validate)';

const JUDGE_FILE = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));

const USAGE = [
  'usage:',
  '  triqual eval slices validate [--budget <usd>] [--paid]',
  '      Judges every pair of <evals dir>/slices/gold.jsonl that has no judge verdict under the current judge prompt hash (two calls per',
  '      pair, appended to <evals dir>/slices/verdicts.jsonl), then prints the judge hash, model, TPR and TNR with Wilson 90% intervals,',
  '      the class counts and whether the judge is usable. gold.jsonl is never written. The judge calls the paid API, so they need --paid;',
  '      pairs already judged under the hash cost nothing.',
  '      --budget <usd> caps the judge spend of the run: no pair is started once it is reached, and that partial run is reported as unusable (exit 1).',
  '      A judge reply that is not the expected JSON writes no row and exits 1.',
  '  triqual eval slices validate --help',
  '',
].join('\n');

const num = (x) => String(Number(x.toFixed(3)));
const rate = (x, ci) => (x === null ? 'n/a' : `${num(x)} [${num(ci[0])}, ${num(ci[1])}]`);

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, fetch = globalThis.fetch, sleep, now = () => new Date() } = deps;
  const home = deps.home ?? env.HOME ?? homedir();
  const say = (s) => stdout.write(`${s}\n`);
  const fail = (s) => stderr.write(`triqual eval slices validate: ${s}\n`);
  const usage = (m) => { stderr.write(`triqual eval slices validate: ${m}\n${USAGE}`); return 2; };

  const opts = { paid: false, help: false, budget: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--paid') opts.paid = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else {
      const m = /^--budget(?:=(.*))?$/s.exec(arg);
      if (!m) return usage(`unknown argument ${clip(arg)}`);
      const value = m[1] ?? argv[++i];
      if (value === undefined || value === '' || (m[1] === undefined && value.startsWith('--'))) return usage('--budget needs a value');
      if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) return usage('--budget must be a number of USD >= 0');
      opts.budget = Number(value);
    }
  }
  if (opts.help) { stdout.write(USAGE); return 0; }

  let judge;
  try { judge = loadSliceJudge(deps.judgeFile ?? JUDGE_FILE); } catch (err) {
    fail(err?.name === 'JudgePromptError' ? err.message : 'slice judge: unreadable');
    return 2;
  }
  if (priceUsage({}, judge.model) === null) { fail(`no price for model: ${judge.model}`); return 2; }

  const paths = slicesPaths(env, home);
  const gold = existsSync(paths.gold) ? readJsonl(paths.gold).rows.filter((g) => typeof g.pairId === 'string' && typeof g.label === 'string') : [];
  if (gold.length === 0) { fail('no gold labels (the calibration page writes gold.jsonl)'); return 1; }

  const cases = readCases(paths.cases);
  const caseById = new Map(cases.map((c) => [c.sliceId, c]));
  const pairById = new Map(pairsOf(uniqueResults(readJsonl(paths.results).rows), cases).map((p) => [p.pairId, p]));
  const verdictRows = () => readJsonl(paths.verdicts).rows;
  const judged = new Set(verdictRows().filter((v) => v.decidedBy === 'judge' && v.promptHash === judge.hash).map((v) => v.pairId));
  const toJudge = [...new Set(gold.map((g) => g.pairId))].filter((id) => !judged.has(id) && pairById.has(id)).map((id) => pairById.get(id));

  let failed = false;
  let budgetStopped = false;
  if (toJudge.length > 0) {
    if (!opts.paid) { fail(PAID_NOTE); return 1; }
    const authFile = authPath(env, home);
    let chain;
    try { chain = loadChain(authFile); } catch (err) { fail(err?.name === 'AuthError' ? err.message : 'eval-auth file: unreadable'); return 1; }
    const { usable, skippedOauth } = apiChain(usableChain(chain, { paid: true }));
    if (skippedOauth > 0) say(`skipped oauth ${skippedOauth}`);
    if (usable.length === 0) { fail(clearanceNote(chain, authFile) ?? `no usable credential entry (skipped oauth ${skippedOauth})`); return 1; }
    let clean;
    try { clean = messageCleaner(evalsDir(env, home)); } catch { fail('the names list is unreadable'); return 1; }

    const call = judgeCaller({ usable, judge, fetch, home, sleep, clean, spend: { authFile, command: 'slices validate', now } });

    const reasons = new Set();
    let errors = 0;
    let limited = false;
    let refused = null;
    let spent = 0;
    try {
      for (const [i, pair] of toJudge.entries()) {
        if (opts.budget !== null && spent >= opts.budget) { budgetStopped = true; break; }
        const tail = tailOf(caseById.get(pair.sliceId), clean);
        if (tail === null) { errors += 1; reasons.add('transcript unreadable'); continue; }
        const [a, b] = [cleanTurn(pair.a.action, clean), cleanTurn(pair.b.action, clean)];
        const outcome = await judgePair({ judge, tail, a, b, swapFirst: i % 2 === 1, call });
        spent += finite(outcome.usd);
        if (outcome.spend) { refused = outcome.spend; break; }
        if (outcome.limit) { limited = true; break; }
        if (outcome.error !== undefined) { errors += 1; reasons.add(clip(String(outcome.error))); continue; }
        appendPrivate(paths.verdicts, verdictRow(pair, {
          decidedBy: 'judge', verdict: outcome.verdict, newDefect: outcome.newDefect, promptHash: judge.hash, model: judge.model,
          usd: finite(outcome.usd),
        }, now().toISOString()));
      }
    } catch (err) {
      fail(`validate failed: ${err?.code ?? err?.name ?? 'error'}`);
      return 1;
    }
    if (reasons.size > 0) fail(`judge errors: ${[...reasons].slice(0, 3).join('; ')}`);
    if (limited) fail(LIMIT_NOTE);
    if (refused) fail(spendNote(refused, authFile));
    if (budgetStopped) fail(`the budget of ${opts.budget} USD was reached`);
    failed = errors > 0 || limited || refused !== null || budgetStopped;
  }

  const r = validateJudge({ gold, verdicts: verdictRows(), promptHash: judge.hash });
  const verdict = budgetStopped ? 'unusable (budget reached)' : r.usable ? 'usable' : `unusable (${r.reason})`;
  say(`judge ${judge.hash.slice(0, 12)} ${judge.model}: TPR ${rate(r.tpr, r.tprCI)}, TNR ${rate(r.tnr, r.tnrCI)}; positives ${r.positives}, negatives ${r.negatives}, undecided ${r.undecided}: ${verdict}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
