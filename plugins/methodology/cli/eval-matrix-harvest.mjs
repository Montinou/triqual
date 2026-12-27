// `triqual eval matrix harvest --role <R> [--repo <name>]`: harvests past dispatches and finished plan tasks of a role into replay
// cases (cli/lib/eval-matrix-harvest.mjs) under <evals dir>/replay/cases/<id>/. Prints counts and repository names, never
// transcript, plan or case text.
// Exit codes: 0 done (or --help); 1 the transcripts root is unreadable or the harvest failed; 2 usage (no or unknown role,
// unknown or valueless flag, a --repo the replay-repos file does not give a path for, an invalid replay-repos file).
// node: built-ins and the eval libraries only. main() is exported for tests and runs only when this file is the entry point.
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { REASONS, harvest } from './lib/eval-matrix-harvest.mjs';
import { readLedger as readTriqualLedger } from './lib/eval-matrix-plan-tasks.mjs';
import { loadReplayRepos, replayReposPath } from './lib/eval-matrix-repos.mjs';
import { evalsDir, transcriptsRoot } from './lib/eval-paths.mjs';

export const SUMMARY = 'harvest past role dispatches into replay cases (matrix harvest)';

// The roles whose dispatch is a brief to implement. A review fixer takes a report file as input, which a case does not keep.
const ROLES = ['tdd-implementer', 'complex-implementer'];

const USAGE = [
  'usage:',
  '  triqual eval matrix harvest --role <R> [--repo <name>]',
  `      Reads the past dispatches of role <R> (${ROLES.join(' or ')}) from the Claude Code transcripts and writes one replay case per`,
  '      task with tests and source to <evals dir>/replay/cases/<id>/ (case.json and the recovered briefs). A stored case is never',
  '      rewritten; only a missing goldModel is filled. No test command, setup or model runs.',
  '      It also reads the finished plan tasks of each listed repository (`triqual tasks export`) and writes one case per',
  '      task of the role. Prints counts only, and names a repository whose task ledger was not read:',
  '      `<role>: dispatches <n>, cases kept <n>, goldModel filled <n>; excluded <reason> <n>, ...`',
  '      `<role>: plan tasks <n>, cases kept <n>; excluded <reason> <n>, ...`.',
  '      Only repositories of ~/.config/triqual/replay-repos.json (or $XDG_CONFIG_HOME/triqual/) with a "path" are read:',
  '      { "<name>": { "setup": "<shell command>", "path": "<absolute path>", "exclude": ["<relative path>"] } }.',
  '      An "exclude" path is literal: `*`, `?`, `[`, `\\` and `.` are refused at load, and a mistyped or case-mismatched one',
  '      matches nothing.',
  '      --repo reads only that entry.',
  `      Exclusion reasons: ${REASONS.join(', ')}.`,
  '  triqual eval matrix harvest --help',
  '',
].join('\n');

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--(role|repo)(?:=(.*))?$/s.exec(argv[i]);
    if (!m) return { error: `unknown argument ${clip(argv[i])}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

// `; excluded <reason> <n>, ...` for the reasons with a count, or nothing.
function excludedTail(excluded) {
  const reasons = REASONS.filter((reason) => excluded[reason] > 0).map((reason) => `${reason} ${excluded[reason]}`);
  return reasons.length > 0 ? `; excluded ${reasons.join(', ')}` : '';
}

function textLines(role, { found, kept, filled, excluded, plan }) {
  return `${role}: dispatches ${found}, cases kept ${kept}, goldModel filled ${filled}${excludedTail(excluded)}\n`
    + `${role}: plan tasks ${plan.found}, cases kept ${plan.kept}${excludedTail(plan.excluded)}\n`;
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, readLedger = readTriqualLedger } = {}) {
  const usage = (m) => { stderr.write(`triqual eval matrix harvest: ${m}\n${USAGE}`); return 2; };
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (opts.role === undefined) return usage('--role is needed');
  if (!ROLES.includes(opts.role)) return usage(`role ${clip(opts.role)} is not one of ${ROLES.join(', ')}`);

  const home = env.HOME || homedir();
  let repos;
  try { repos = loadReplayRepos(replayReposPath(env, home)); } catch (err) { return usage(err.message); }
  if (opts.repo !== undefined && !(Object.hasOwn(repos, opts.repo) && repos[opts.repo].path !== undefined)) {
    return usage(`repository ${clip(opts.repo)} has no entry with a path in the replay-repos file`);
  }
  const root = transcriptsRoot(env, home);
  try {
    if (!statSync(root).isDirectory()) throw new Error('not a directory');
  } catch {
    stderr.write('triqual eval matrix harvest: the transcripts root is unreadable\n');
    return 1;
  }

  let result;
  try {
    result = harvest({ role: opts.role, repoName: opts.repo, root, evals: evalsDir(env, home), repos, env, readLedger });
  } catch (err) {
    stderr.write(`triqual eval matrix harvest: harvest failed: ${err?.code ?? 'error'}\n`);
    return 1;
  }
  stdout.write(textLines(opts.role, result));
  for (const name of result.noLedger) stderr.write(`no task ledger for ${name}: its plan tasks were not read\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
