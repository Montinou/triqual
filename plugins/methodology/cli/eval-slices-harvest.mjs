// `triqual eval slices harvest --role <R> [--since <ISO>] [--json]`: cuts the subagent transcripts of role <R> at their decision points
// and writes one slice case per point under <evals dir>/slices/cases/<agentId>-<kind>.json (cli/lib/eval-slices-harvest.mjs). Prints
// counts only, never transcript text, prompt text or model output:
// `<role>: transcripts <n>, slices <k> (<kind> <m>, ...); excluded <reason> <n>, ...` (followed by `; skipped lines <n>` when malformed
// transcript lines were skipped), or the result object with --json. A rerun leaves existing cases untouched.
// Exit codes: 0 done (or --help); 1 the transcripts root is unreadable or a case could not be written; 2 usage (no or unknown role,
// unknown or valueless flag, --since not an ISO date). node: built-ins and the eval libraries only. main() is exported for tests and
// runs only when this file is the entry point.
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transcriptsRoot } from './lib/eval-paths.mjs';
import { KINDS } from './lib/eval-slices-action.mjs';
import { originalEffort, roleCheckout } from './lib/eval-slices-effort.mjs';
import { EXCLUDE_REASONS, harvestRole } from './lib/eval-slices-harvest.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';

export const SUMMARY = 'cut subagent transcripts at their decision points into slice cases (slices harvest)';

const ROLES = Object.keys(KINDS);
const TIMEOUT_MS = 60_000;

const USAGE = [
  'usage:',
  '  triqual eval slices harvest --role <R> [--since <ISO>] [--json]',
  `      Reads the subagent transcripts of role <R> (${ROLES.join(', ')}) from the Claude Code transcripts and writes one slice case per`,
  '      decision point to <evals dir>/slices/cases/<agentId>-<kind>.json (an existing case is never rewritten). A dispatch is excluded',
  '      when it has no readable transcript (no-transcript), when no template exists for its Claude Code version (no-template), or when',
  '      neither the tasks activity record nor the role file gives its effort (no-effort); a slice when its prefix exceeds the model\'s',
  '      context (context). Prints counts only:',
  '      `<role>: transcripts <n>, slices <k> (<kind> <m>, ...); excluded <reason> <n>, ...`, or the result object with --json.',
  `      Exclusion reasons: ${EXCLUDE_REASONS.join(', ')}.`,
  '      --since is an ISO date or date-time; without it every dispatch is read.',
  '  triqual eval slices harvest --help',
  '',
].join('\n');

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);

function parseArgs(argv) {
  const opts = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { opts.json = true; continue; }
    const m = /^--(role|since)(?:=(.*))?$/s.exec(arg);
    if (!m) return { error: `unknown argument ${clip(arg)}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

function textLine(role, r) {
  const slices = Object.entries(r.byKind).filter(([, n]) => n > 0);
  const total = slices.reduce((sum, [, n]) => sum + n, 0);
  const kinds = slices.length > 0 ? ` (${slices.map(([k, n]) => `${k} ${n}`).join(', ')})` : '';
  const reasons = EXCLUDE_REASONS.filter((x) => r.excluded[x] > 0).map((x) => `${x} ${r.excluded[x]}`);
  const excluded = reasons.length > 0 ? `; excluded ${reasons.join(', ')}` : '';
  const skipped = r.skippedLines > 0 ? `; skipped lines ${r.skippedLines}` : '';
  return `${role}: transcripts ${r.transcripts}, slices ${total}${kinds}${excluded}${skipped}\n`;
}

// git with an args array; a missing git or a timeout reads as a failed result.
const realGit = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: TIMEOUT_MS });
// The triqual CLI as { code, stdout }; a missing binary or a timeout has no code.
const realSpawn = (bin, args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: TIMEOUT_MS });
  return { code: r.error ? null : r.status, stdout: r.stdout ?? '' };
};

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), spawn = realSpawn, git = realGit } = deps;
  const usage = (m) => { stderr.write(`triqual eval slices harvest: ${m}\n${USAGE}`); return 2; };
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (opts.role === undefined) return usage('--role is needed');
  if (!ROLES.includes(opts.role)) return usage(`role ${clip(opts.role)} is not one of ${ROLES.join(', ')}`);
  if (opts.since !== undefined && Number.isNaN(Date.parse(opts.since))) return usage('--since must be an ISO date or date-time');

  const home = env.HOME || homedir();
  const root = transcriptsRoot(env, home);
  try {
    if (!statSync(root).isDirectory()) throw new Error('not a directory');
  } catch {
    stderr.write('triqual eval slices harvest: the transcripts root is unreadable\n');
    return 1;
  }

  const checkout = roleCheckout({ here: dirname(fileURLToPath(import.meta.url)), cwd, git });
  const effortOf = (d) => originalEffort({ ...d, checkout, spawn, git });
  let result;
  try {
    result = harvestRole({ role: opts.role, root, since: opts.since, paths: slicesPaths(env, home), effortOf });
  } catch (err) {
    stderr.write(`triqual eval slices harvest: harvest failed: ${err?.code ?? 'error'}\n`);
    return 1;
  }
  stdout.write(opts.json ? `${JSON.stringify(result)}\n` : textLine(opts.role, result));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
