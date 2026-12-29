// `triqual eval matrix run`: runs one role over models x efforts on the replay cases (cli/lib/eval-matrix-run.mjs) and prints
// counts and ids only. Exit codes: 0 every unit was recorded (or --help, --dry-run); 1 refused (also when no case is left to
// run), a usage limit on every entry or a failed run; 2 usage. node: built-ins only. main() is exported for tests and runs only
// when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { runMatrix } from './lib/eval-matrix-run.mjs';
import { evalsDir } from './lib/eval-paths.mjs';

export const SUMMARY = 'run a role over models x efforts on the replay cases (matrix run)';

const USAGE = [
  'usage:',
  '  triqual eval matrix run --role <R> --models <id,...> --efforts <level,...> [--role-file <path>] [--cases <id,...>]',
  '                          [--runs <from-to>] [--concurrency <c>] [--unit-minutes <m>] [--dry-run]',
  '                          [--paid [--unit-usd <n>]]',
  '      Runs role <R> on each replay case for every model and effort, sandboxed (macOS sandbox-exec), and grades it with the',
  '      hidden tests. A graded run is a line of <evals dir>/matrix/results.jsonl; setup failures, serving errors, another model',
  '      and output cut at the token limit go to errors.jsonl and are tried again on a rerun. Recorded units are skipped.',
  '      A model is a full id (claude-<family>-<version>), never an alias. Efforts: low, medium, high, xhigh, max.',
  '      --role-file defaults to plugins/roles/agents/<R>.md of the checkout; --cases to every fair case with a passing',
  '      check (the others are counted); --runs to 1-1; --concurrency to 3; --unit-minutes, the time limit of the agent, to',
  '      40 (at most 1440). A case whose prompt names a brief that is not there is not run and its id is printed. The text files of',
  '      every clone are cleaned of credentials and personal data.',
  '      Before its first unit a case is checked on such a clone (the tests fail at base and pass at the original); one that does',
  '      not pass is not run and is printed with the result. --dry-run prints the units, the cases per repository and the noise',
  '      floor and starts no agent; it runs the checks too, about a minute per case, once.',
  '      Without --paid only subscription entries of the credential chain are used. --paid charges the units to its entry with an',
  '      Anthropic API key (paid) instead: each unit is limited to --unit-usd (3 USD by default) and 32,000 output tokens, and reserves',
  '      its cost in paidWeeklyCapUsd of eval-auth.json before it starts; the run stops before a unit that would pass the cap and',
  '      says how much is left. At effort max the 3 USD limit cut 11 of 19 Opus 5.6 units on record. A unit that reaches',
  '      its cost or time limit is recorded and skipped by a rerun: to try it under a higher one, pass new --runs numbers. One that',
  '      reaches 32,000 output tokens in one response is an output-limit error, paid for again on a rerun.',
  '  triqual eval matrix run --help',
  '',
].join('\n');

const FLAGS = ['role', 'models', 'efforts', 'role-file', 'cases', 'runs', 'concurrency', 'unit-usd', 'unit-minutes'];
const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);

function parseArgs(argv) {
  const opts = { dryRun: false, paid: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') { opts.dryRun = true; continue; }
    if (arg === '--paid') { opts.paid = true; continue; }
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (!m || !FLAGS.includes(m[1])) return { error: `unknown argument ${clip(arg)}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

const counts = (map) => Object.keys(map).sort().map((k) => `${k} ${map[k]}`).join(', ') || 'none';

function report(summary) {
  const spend = summary.spend ? `${summary.spend}\n` : '';
  if (summary.cases) {
    const cases = Object.keys(summary.cases).sort().map((repo) => `cases ${repo} ${summary.cases[repo]}\n`).join('');
    return `units ${summary.units}, already done ${summary.done}\n${cases}noise floor ${summary.noiseFloor.toFixed(3)}\n${spend}`;
  }
  if (!summary.results) return '';
  const recorded = [summary.results, summary.errors].flatMap(Object.values).reduce((a, b) => a + b, 0);
  return `units ${summary.units}: run ${recorded}, already done ${summary.done}\nresults ${counts(summary.results)}\nerrors ${counts(summary.errors)}\n${spend}`;
}

export async function main(argv, {
  env = process.env, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), spawn, sandbox, timeoutSeconds,
} = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const usage = (message) => { stderr.write(`triqual eval matrix run: ${message}\n${USAGE}`); return 2; };
  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  for (const flag of ['role', 'models', 'efforts']) if (opts[flag] === undefined) return usage(`--${flag} is needed`);
  if (opts['unit-usd'] !== undefined && !opts.paid) return usage('--unit-usd needs --paid');

  const home = env.HOME || homedir();
  const list = (value) => value?.split(',').map((s) => s.trim()).filter(Boolean);
  const { code, summary } = await runMatrix({
    role: opts.role,
    models: list(opts.models),
    efforts: list(opts.efforts),
    roleFile: opts['role-file'],
    cases: list(opts.cases),
    runs: opts.runs,
    concurrency: opts.concurrency === undefined ? undefined : Number(opts.concurrency),
    dryRun: opts.dryRun,
    paid: opts.paid,
    evals: evalsDir(env, home),
    env,
    home,
    cwd,
    spawn,
    sandbox,
    timeoutSeconds: opts['unit-minutes'] === undefined ? timeoutSeconds : Number(opts['unit-minutes']) * 60,
    budgetUsd: opts['unit-usd'] === undefined ? undefined : Number(opts['unit-usd']),
  });
  if (code === 2) return usage(summary.message);
  stdout.write(report(summary));
  if (summary.message) stderr.write(`triqual eval matrix run: ${summary.message}\n`);
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
