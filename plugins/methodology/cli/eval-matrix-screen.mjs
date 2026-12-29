// `triqual eval matrix screen --role <R>`: screens the role's replay cases (cli/lib/eval-matrix-screen.mjs) and prints counts
// and case ids; `--compare <file>` checks the model against the stored labels of the listed cases. node: built-ins only.
// main() is exported for tests and runs only when this file is the entry point.
import { readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import { authPath, loadChain } from './lib/eval-auth.mjs';
import { PRICES } from './lib/eval-plans.mjs';
import { loadReplayRepos, replayReposPath } from './lib/eval-matrix-repos.mjs';
import { SCREEN_MODEL, compareCases, screenCases } from './lib/eval-matrix-screen.mjs';
import { evalsDir } from './lib/eval-paths.mjs';
import { priceOf } from './lib/eval-slices-budget.mjs';

export const SUMMARY = 'check the replay cases of a role and whether each one is fair';

const USAGE = [
  'usage: triqual eval matrix screen --role <R> [--model <id>] [--compare <file>] [--paid]',
  '      Checks every case of the role that has not passed: the original solution must pass the hidden tests and the',
  '      untouched base must fail them, both under sandbox-exec (required). Then the model (claude-fable-5-2 unless --model',
  '      names another id that prices.json lists) says whether each checked case without `fair` is fair, on a subscription',
  '      entry of the eval-auth chain. With --paid the questions go as one Message Batches job on the paid entry that has an',
  '      API key, the only use of a paid entry, and a weekly cap in eval-auth is required.',
  '      A case whose diff is over 800 changed lines (added plus removed, excluded paths not counted) is skipped, not asked.',
  '      An `unknown` answer is not asked again for the same case and question; a changed prompt or brief asks it again.',
  '      --compare <file> asks only the case ids the file lists (one per line) and prints how the model agrees with their stored',
  '      labels: passes when at least 80% of the fair cases are answered fair and at least 95% of the unfair ones unfair, with',
  '      none left. No check runs and no case file is written.',
  '      The repositories are those of ~/.config/triqual/replay-repos.json. Its `exclude` entries are literal paths, and',
  '      one that is mistyped or differs in case matches nothing. Output is counts and case ids.',
  '',
].join('\n');

const FLAGS = ['--role', '--model', '--compare', '--paid'];
const usd = (x) => (x === null ? 'unknown' : String(Number(x.toFixed(4))));
// The ids of a --compare file: one per line, trimmed (a CRLF ending included), blank lines left out.
const compareIds = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');

// `--role <R> [--model <id>] [--compare <file>] [--paid]`, each flag at most once, as the options with the defaults; null for anything else.
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const eq = argv[i].startsWith('--') ? argv[i].indexOf('=') : -1;
    const flag = eq === -1 ? argv[i] : argv[i].slice(0, eq);
    if (!FLAGS.includes(flag) || Object.hasOwn(opts, flag)) return null;
    if (flag === '--paid') {
      if (eq !== -1) return null;
      opts[flag] = true;
    } else {
      if (eq === -1) i += 1;
      const value = eq === -1 ? argv[i] : argv[i].slice(eq + 1);
      if (typeof value !== 'string' || value === '' || value.startsWith('--')) return null;
      opts[flag] = value;
    }
  }
  if (opts['--role'] === undefined) return null;
  return {
    role: opts['--role'], model: opts['--model'] ?? SCREEN_MODEL, compare: opts['--compare'], paid: opts['--paid'] === true,
  };
}

// `home` is what the sandbox profile denies: the account's home, not $HOME, or the stored preferences stay readable.
export async function main(argv, {
  env = process.env, home = userInfo().homedir, stdout = process.stdout, stderr = process.stderr, spawn, sandbox, now, fetch, sleep,
} = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const opts = parseArgs(argv);
  if (opts === null) {
    stderr.write(`triqual eval matrix screen: --role <R> is required; --model <id>, --compare <file> and --paid are the only other arguments\n${USAGE}`);
    return 2;
  }
  if (priceOf(opts.model, PRICES) === null) {
    stderr.write('triqual eval matrix screen: --model names a model that prices.json does not list\n');
    return 2;
  }
  const configHome = env.HOME || homedir();
  try {
    const authFile = authPath(env, configHome);
    const common = {
      role: opts.role, model: opts.model, evals: evalsDir(env, configHome), repos: loadReplayRepos(replayReposPath(env, configHome)),
      chain: loadChain(authFile), env, home, spawn, sandbox, now, paid: opts.paid, authFile, fetch, sleep,
    };
    const r = opts.compare === undefined
      ? await screenCases(common)
      : await compareCases({ ...common, ids: compareIds(readFileSync(opts.compare, 'utf8')) });
    if (opts.compare === undefined) {
      for (const [name, ids] of Object.entries(r.out)) {
        stdout.write(`${name} ${ids.length}${ids.length > 0 ? `: ${ids.join(', ')}` : ''}\n`);
      }
    } else if (r.report !== null) {
      const c = r.report;
      stdout.write(`compare ${opts.model}: fair ${c.fair.join('/')}; unfair ${c.unfair.join('/')}; unknown ${c.unknown}; left ${c.left}; not eligible ${c.notEligible}\n`);
      stdout.write(`${c.passes ? 'passes' : 'does not pass'}\n`);
    }
    if (opts.paid) {
      stdout.write(`pending ${r.left}\n`);
      if (r.cap !== null) stdout.write(`usd ${usd(r.spent)} of ${usd(r.cap)}\n`);
    }
    if (r.note) stderr.write(`triqual eval matrix screen: ${r.note}\n`);
    if (r.errors > 0) stderr.write(`triqual eval matrix screen: ${r.errors} answer(s) with no usable output\n`);
    return r.stop === null && r.errors === 0 && r.left === 0 ? 0 : 1;
  } catch (err) {
    stderr.write(`triqual eval matrix screen: ${err.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
