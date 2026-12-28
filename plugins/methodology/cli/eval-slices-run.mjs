// `triqual eval slices run --role <R> --arms <file> [--per-kind <n>] [--k <k>] [--budget <usd>] [--concurrency <c>] [--seed <s>] [--paid]
// [--dry-run]`: replays a seeded sample of the slice cases of role <R> (cli/eval-slices-harvest.mjs) once per arm and sample, through
// the Messages API with the credential chain, under a budget, and appends one row per finished unit to <evals>/slices/results.jsonl:
// { sliceId, arm, sample, action, usage, usd, at } (mode 0600; a torn last line is skipped on read and the next row starts a fresh line).
// What is sent of a session (messages and working directory) is cleaned first: credentials redacted, personal data and the names of
// <evals>/review/names.txt replaced; an unreadable list sends nothing. A paid entry must be cleared for session text ("sessions": true)
// and every request reserves its upper bound under the weekly cap of the eval-auth file, in eval-spend.jsonl beside it.
// --budget bounds THIS invocation only: a rerun starts its spending at 0 (the round cap is enforced by `slices round`, which passes the
// budget left). Every run prints `recorded usd <x>`, the usd already recorded for the sampled units, before it starts.
// Units already in results.jsonl are skipped, so a rerun redoes only what is missing; slices with some but not all of their units
// recorded are sampled first (per kind), so a rerun without --seed finishes them before it starts new slices. The run calls the paid API, so it refuses to start
// without --paid; only chain entries with an API key or token are used (`skipped oauth <n>` counts the others). A case is excluded, and
// counted by reason, when it was recorded at other settings than the control arm (settings), when its Claude Code version has no template
// of the readTemplate shape (no-template) or when its transcript cannot be read, cut or placed (no-transcript). The estimate (run plus
// judge) above --budget cuts --per-kind with fitPerKind; --dry-run prints it and requests nothing. Prints counts, ids, paths and verdicts
// only: never transcript text, model output or a secret. Last line: `run <role>: units <n>, done <d>, recorded <r>, errors <e>; excluded
// <reason> <n>, ...; usd <spent> of <budget>`. Exit codes: 0 every unit is done or recorded (or --help, --dry-run); 1 errors, a usage limit
// of every entry, no usable entry, a missing --paid, a budget that fits no slice or stops the run, the spend cap, an unreadable names list,
// or a failed write; 2 usage (also an arm or judge model without a price). Files: <evals>/slices/{cases,templates,results.jsonl},
// <evals>/review/names.txt, the arms file, the eval-auth file and its spend ledger.
// node: built-ins and the eval libraries only. main() is exported for tests and runs only when this file is the entry point.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { callMessages, apiChain } from './lib/eval-api.mjs';
import { LIMIT_NOTE, PAID_NOTE, authPath, clearanceNote, loadChain, spendNote, usableChain, withChain } from './lib/eval-auth.mjs';
import { appendPrivate } from './lib/eval-ask.mjs';
import { evalsDir } from './lib/eval-paths.mjs';
import { readJsonl } from './lib/eval-store.mjs';
import { KINDS } from './lib/eval-slices-action.mjs';
import { EST_OUTPUT_TOKENS, CHARS_PER_TOKEN, defaultPerKind, estimate, fitPerKind, priceUsage } from './lib/eval-slices-budget.mjs';
import { toMessages } from './lib/eval-slices-messages.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';
import { actionOf, buildRequest, cleanMessages, messageCleaner, transcriptCwd } from './lib/eval-slices-request.mjs';
import { ArmsError, armUnits, loadArms, matchesControl, sampleSlices } from './lib/eval-slices-sample.mjs';
import { readTemplate } from './lib/eval-slices-template.mjs';
import { runUnits, unitKey } from './lib/eval-slices-units.mjs';
import { upperBoundUsd } from './lib/eval-spend.mjs';

export const SUMMARY = 'replay sampled slices per arm through the API under a budget (slices run)';

const ROLES = Object.keys(KINDS);
const EXCLUDE_REASONS = ['settings', 'no-template', 'no-transcript'];
const DEFAULT_BUDGET = 50;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_K = 2;

const USAGE = [
  'usage:',
  '  triqual eval slices run --role <R> --arms <file> [--per-kind <n>] [--k <k>] [--budget <usd>] [--concurrency <c>] [--seed <s>] [--paid] [--dry-run]',
  `      Replays a seeded sample of the slice cases of role <R> (${ROLES.join(', ')}) once per arm and sample (k, default ${DEFAULT_K}; the control`,
  '      arm also runs as control-b) and appends one row per finished unit to <evals dir>/slices/results.jsonl. Units already there are skipped.',
  '      The run calls the paid API, so it needs --paid; only chain entries with an API key or token are used.',
  `      --budget is in USD (default ${DEFAULT_BUDGET}); an estimate above it cuts --per-kind. --concurrency defaults to ${DEFAULT_CONCURRENCY}.`,
  '      --budget bounds this invocation only: a rerun starts at 0 USD; `recorded usd <x>` (printed on every run) is what the sampled units already cost.',
  '      Without --seed the seed is the epoch second, printed. Slices with some but not all units recorded are sampled first, so a rerun finishes them.',
  '      --dry-run prints the sample and the estimate and requests nothing.',
  `      Excluded cases are counted by reason: ${EXCLUDE_REASONS.join(', ')}.`,
  '      Last line: `run <role>: units <n>, done <d>, recorded <r>, errors <e>; excluded <reason> <n>, ...; usd <spent> of <budget>`.',
  '  triqual eval slices run --help',
  '',
].join('\n');

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
const usd = (x) => String(Number(x.toFixed(4)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const VALUE_FLAGS = ['role', 'arms', 'per-kind', 'k', 'budget', 'concurrency', 'seed'];

function parseArgs(argv) {
  const opts = { paid: false, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--paid') { opts.paid = true; continue; }
    if (arg === '--dry-run') { opts.dryRun = true; continue; }
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (!m || !VALUE_FLAGS.includes(m[1])) return { error: `unknown argument ${clip(arg)}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

const posInt = (text) => (/^\d+$/.test(text) && Number.isSafeInteger(Number(text)) && Number(text) >= 1 ? Number(text) : null);

// The numbers of the command line, or { error }.
function numbers(opts) {
  const out = { k: DEFAULT_K, budget: DEFAULT_BUDGET, concurrency: DEFAULT_CONCURRENCY, perKind: null, seed: null };
  if (opts.k !== undefined && (out.k = posInt(opts.k)) === null) return { error: '--k must be an integer >= 1' };
  if (opts['per-kind'] !== undefined && (out.perKind = posInt(opts['per-kind'])) === null) return { error: '--per-kind must be an integer >= 1' };
  if (opts.concurrency !== undefined && (out.concurrency = posInt(opts.concurrency)) === null) return { error: '--concurrency must be an integer >= 1' };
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

// The cases of `role` in <cases> whose content names their own file and a known kind; unreadable or foreign files are not cases.
function readCases(dir, role) {
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  const cases = [];
  for (const name of names) {
    let c;
    try { c = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (!isObject(c) || c.role !== role || c.sliceId !== name.slice(0, -'.json'.length)) continue;
    if (!KINDS[role].includes(c.kind) || typeof c.transcript !== 'string' || !Number.isInteger(c.cutIndex) || c.cutIndex < 0) continue;
    if (typeof c.ccVersion !== 'string' || !isObject(c.original)) continue;
    cases.push(c);
  }
  return cases;
}

// The request ingredients of a case ({ template, messages, cwd, prefixChars }), or the reason it is excluded.
function prepare(c, role, evals, arms, templates) {
  if (!matchesControl(c, arms)) return { excluded: 'settings' };
  if (!templates.has(c.ccVersion)) {
    let t = null;
    try { t = readTemplate(evals, c.ccVersion, role); } catch { /* a version that is not a plain name has no template */ }
    templates.set(c.ccVersion, t);
  }
  const template = templates.get(c.ccVersion);
  if (template === null) return { excluded: 'no-template' };
  let lines;
  try { lines = readFileSync(c.transcript, 'utf8').split('\n').filter((l) => l !== ''); } catch { return { excluded: 'no-transcript' }; }
  if (c.cutIndex >= lines.length) return { excluded: 'no-transcript' };
  const { messages } = toMessages(lines, c.cutIndex);
  const cwd = transcriptCwd(lines);
  if (messages.length === 0 || cwd === null) return { excluded: 'no-transcript' };
  const prefixChars = JSON.stringify({ system: template.system, tools: template.tools, messages }).length;
  return { slice: { sliceId: c.sliceId, kind: c.kind, template, messages, cwd, prefixChars } };
}

const excludedText = (excluded) => {
  const parts = EXCLUDE_REASONS.filter((r) => excluded[r] > 0).map((r) => `${r} ${excluded[r]}`);
  return parts.length > 0 ? `; excluded ${parts.join(', ')}` : '';
};

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, fetch = globalThis.fetch, sleep, now = () => new Date() } = deps;
  const home = deps.home ?? env.HOME ?? homedir();
  const say = (s) => stdout.write(`${s}\n`);
  const fail = (s) => stderr.write(`triqual eval slices run: ${s}\n`);
  const usage = (m) => { stderr.write(`triqual eval slices run: ${m}\n${USAGE}`); return 2; };

  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (opts.help) { stdout.write(USAGE); return 0; }
  if (opts.role === undefined) return usage('--role is needed');
  if (!ROLES.includes(opts.role)) return usage(`role ${clip(opts.role)} is not one of ${ROLES.join(', ')}`);
  if (opts.arms === undefined) return usage('--arms is needed');
  const num = numbers(opts);
  if (num.error) return usage(num.error);
  const { role } = opts;
  let arms;
  try { arms = loadArms(opts.arms); } catch (err) {
    if (err instanceof ArmsError) return usage(err.message);
    throw err;
  }

  const paths = slicesPaths(env, home);
  const evals = evalsDir(env, home);
  const seed = num.seed ?? Math.floor(now().getTime() / 1000);
  const kinds = KINDS[role];

  // The eligible slices, and the excluded cases by reason.
  const excluded = Object.fromEntries(EXCLUDE_REASONS.map((r) => [r, 0]));
  const templates = new Map();
  const eligible = [];
  for (const c of readCases(paths.cases, role)) {
    const p = prepare(c, role, evals, arms, templates);
    if (p.excluded) excluded[p.excluded] += 1;
    else eligible.push(p.slice);
  }
  const byId = new Map(eligible.map((s) => [s.sliceId, s]));
  // A seed that is the epoch second differs on every run, so a rerun must not depend on it to find unfinished work: within each kind,
  // the slices with result rows for some but not all of their units come first, then the seeded shuffle fills the places up to n.
  const rows = readJsonl(paths.results).rows;
  const done = new Set(rows.map((r) => unitKey(r)));
  const units = armUnits(arms, num.k);
  const isPartial = (sliceId) => {
    const n = units.filter((u) => done.has(unitKey({ sliceId, arm: u.arm, sample: u.sample }))).length;
    return n > 0 && n < units.length;
  };
  const sampleAt = (n) => [...sampleSlices(eligible, Infinity, seed).values()]
    .flatMap((list) => {
      const slices = list.map((c) => byId.get(c.sliceId));
      return [...slices.filter((s) => isPartial(s.sliceId)), ...slices.filter((s) => !isPartial(s.sliceId))].slice(0, n);
    });
  const estimateAt = (n) => estimate({ slices: sampleAt(n), arms, k: num.k });

  const wanted = num.perKind ?? defaultPerKind(kinds.length, num.k);
  let perKind;
  try {
    perKind = fitPerKind(wanted, estimateAt, num.budget);
  } catch (err) {
    if (!Array.isArray(err?.unpriced)) throw err;
    fail(`no price for model: ${err.unpriced.map(String).join(', ')}`);
    return 2;
  }
  const sample = sampleAt(perKind);
  const est = estimate({ slices: sample, arms, k: num.k });
  say(`seed ${seed}`);
  if (perKind < wanted) say(`per-kind ${perKind} (cut from ${wanted} to fit the budget)`);
  const sampled = new Set(sample.flatMap((s) => units.map((u) => unitKey({ sliceId: s.sliceId, arm: u.arm, sample: u.sample }))));
  say(`recorded usd ${usd(rows.filter((r) => sampled.has(unitKey(r))).reduce((t, r) => t + (Number.isFinite(r.usd) ? r.usd : 0), 0))}`);

  if (opts.dryRun) {
    for (const kind of kinds) say(`${kind} ${sample.filter((s) => s.kind === kind).length}`);
    say(`calls ${est.calls}`);
    say(`estimate run ${usd(est.runUsd)} USD, judge ${usd(est.judgeUsd)} USD, total ${usd(est.usd)} USD`);
    return 0;
  }

  const runLine = (total, done, recorded, errors, spent) =>
    say(`run ${role}: units ${total}, done ${done}, recorded ${recorded}, errors ${errors}${excludedText(excluded)}; usd ${usd(spent)} of ${usd(num.budget)}`);

  if (!opts.paid) { fail(PAID_NOTE); return 1; }
  const authFile = authPath(env, home);
  let chain;
  try { chain = loadChain(authFile); } catch (err) { fail(err?.name === 'AuthError' ? err.message : 'eval-auth file: unreadable'); return 1; }
  const { usable, skippedOauth } = apiChain(usableChain(chain, { paid: true }));
  if (skippedOauth > 0) say(`skipped oauth ${skippedOauth}`);
  if (usable.length === 0) { fail(clearanceNote(chain, authFile) ?? `no usable credential entry (skipped oauth ${skippedOauth})`); return 1; }

  if (sample.length === 0) {
    runLine(0, 0, 0, 0, 0);
    if (perKind === 0 && eligible.length > 0) { fail(`the budget (${usd(num.budget)} USD) fits no slice`); return 1; }
    return 0;
  }

  let clean;
  try { clean = messageCleaner(evals); } catch { fail('the names list is unreadable'); return 1; }

  // Units grouped by slice and (model, effort): the first of a group writes the prompt cache, the rest read it.
  const everyUnit = [];
  const groups = new Map();
  for (const sampledSlice of sample) {
    const s = { ...sampledSlice, messages: cleanMessages(sampledSlice.messages, clean), cwd: clean(sampledSlice.cwd) };
    for (const a of armUnits(arms, num.k)) {
      const unit = { sliceId: s.sliceId, arm: a.arm, sample: a.sample, model: a.model, effort: a.effort, slice: s };
      everyUnit.push(unit);
      if (done.has(unitKey(unit))) continue;
      const key = `${s.sliceId}|${a.model}|${a.effort}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(unit);
    }
  }
  const total = everyUnit.length;
  const recorded = everyUnit.filter((u) => done.has(unitKey(u))).length;

  // One request per unit, the same for its reserve and its call.
  const requests = new Map();
  const requestOf = (unit) => {
    if (!requests.has(unit)) {
      requests.set(unit, buildRequest({ template: unit.slice.template, messages: unit.slice.messages, cwd: unit.slice.cwd, arm: unit }));
    }
    return requests.get(unit);
  };
  const spend = {
    authFile,
    command: 'slices run',
    now,
    estimate: (unit) => {
      const request = requestOf(unit);
      return upperBoundUsd({ bytes: Buffer.byteLength(JSON.stringify(request)), model: request.model, maxOutput: request.max_tokens, cached: true });
    },
    // A limit and an error that was not billed cost nothing; a result without usage keeps its reserve.
    cost: (result, unit) => {
      if (result?.limit === true || result?.unbilled === true) return 0;
      const u = result?.response?.usage;
      return isObject(u) ? priceUsage(u, unit.model) : null;
    },
  };
  const runner = withChain(usable, (unit, entry) => callMessages(requestOf(unit), entry, { fetch, home, sleep }), { spend });
  const attempt = async (unit) => (await runner.run(unit)).result;
  // Total over every model the run can call (estimate refused the unpriced ones): a paid response is never dropped. A response
  // without usage is charged at the estimate for its call.
  const price = (unit, response) => {
    const u = response?.usage;
    const usage = isObject(u) ? u : { input_tokens: unit.slice.prefixChars / CHARS_PER_TOKEN, output_tokens: EST_OUTPUT_TOKENS };
    const cost = priceUsage(usage, unit.model);
    return Number.isFinite(cost) ? Math.max(0, cost) : 0;
  };
  const onDone = (unit, response, cost) => {
    appendPrivate(paths.results, {
      sliceId: unit.sliceId, arm: unit.arm, sample: unit.sample, action: actionOf(response),
      usage: isObject(response?.usage) ? response.usage : null, usd: cost, at: now().toISOString(),
    });
  };

  let r;
  try {
    r = await runUnits({ units: [...groups.values()], attempt, price, budget: num.budget, concurrency: num.concurrency, onDone });
  } catch (err) {
    fail(`run failed: ${err?.code ?? err?.name ?? 'error'}`);
    return 1;
  }
  runLine(total, r.done, recorded, r.errors, r.spent);
  if (r.stopped === 'limit') fail(LIMIT_NOTE);
  if (r.stopped === 'budget') fail(`the budget of ${usd(num.budget)} USD was reached`);
  if (r.spend) fail(spendNote(r.spend, authFile));
  return r.stopped === null && r.errors === 0 && r.done + recorded === total ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
