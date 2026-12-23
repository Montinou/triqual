// `triqual eval matrix compare --role <R> --before <model>/<effort>@<roleHash> --after <model>/<effort>@<roleHash> [--runs <from-to>]
// [--json]`: the before/after verdict of two arms of one role, read from the results under <evals>/matrix/. Prints the difference
// (after minus before) with its interval, the cost difference with its interval, the paired case count, the cases only one side
// passed, the verdict (better, worse or not enough data) and the warnings; --json prints the compare object instead. Exit codes:
// 0 done; 2 usage. Prints ids, model names and figures, never transcript text. node: built-ins only. main() is exported for tests
// and runs only when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { evalsDir } from './lib/eval-paths.mjs';
import { caseRole, loadCases, withoutUnfair } from './lib/eval-matrix-cases.mjs';
import { commonRuns, compare } from './lib/eval-matrix-compare.mjs';
import { readResults } from './lib/eval-matrix-results.mjs';
import { EFFORTS } from './lib/eval-matrix-report.mjs';

export const SUMMARY = 'the before/after verdict of two arms of one role: better, worse or not enough data';

const USAGE = [
  'usage:',
  '  triqual eval matrix compare --role <role> --before <model>/<effort>@<roleHash> --after <model>/<effort>@<roleHash>',
  '      [--runs <from-to>] [--json]',
  '      Pairs the cases both arms ran in the runs both have (or --runs, such as 2-3), bootstraps the pass-rate and cost',
  '      differences (after minus before) and prints the verdict. --json prints the compare object instead. Exit 0; 2 on usage.',
  '',
].join('\n');

const ROLE = /^[a-z]+(?:-[a-z]+)*$/;
const ARM = /^([^/@\s]+)\/([a-z]+)@([^@/\s]+)$/;
const RUNS = /^(\d+)-(\d+)$/;
const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
const bare = (role) => String(role ?? '').replace(/^roles:/, '');
const signed = (v) => (v === null || v === undefined ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(3)}`);
const interval = (ci) => (ci === null ? '-' : `[${signed(ci[0])}, ${signed(ci[1])}]`);

// One arm from its `<model>/<effort>@<roleHash>` text, or null when it is not that shape or the effort is not a known level.
function parseArm(text) {
  const m = ARM.exec(text ?? '');
  if (m === null || !EFFORTS.includes(m[2])) return null;
  return { model: m[1], effort: m[2], roleHash: m[3] };
}

// The run numbers of `from-to`, inclusive, or null when the text is not a range of runs from 1 up.
function parseRuns(text) {
  const m = RUNS.exec(text ?? '');
  if (m === null) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  if (from < 1 || to < from) return null;
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

// The lines of the text output.
function formatText({ role, before, after, runs, result }) {
  const specOf = (arm) => `${arm.model}/${arm.effort}@${arm.roleHash}`;
  const lines = [
    `role: ${role}`,
    `before: ${specOf(before)}`,
    `after: ${specOf(after)}`,
    `runs: ${runs.length > 0 ? runs.join(', ') : 'none'}`,
    `cases: ${result.cases} paired`,
    `difference (after - before, pass rate): ${signed(result.diff)} ci 95% ${interval(result.ci)}`,
    `cost difference (after - before, usd): ${result.costCi === null ? 'off' : `ci 95% ${interval(result.costCi)}`}`,
    `only before passed: ${result.onlyBefore.length > 0 ? result.onlyBefore.join(', ') : 'none'}`,
    `only after passed: ${result.onlyAfter.length > 0 ? result.onlyAfter.join(', ') : 'none'}`,
    `verdict: ${result.verdict}`,
  ];
  for (const w of result.warnings) lines.push(`warning: ${w}`);
  return `${lines.join('\n')}\n`;
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const usage = (m) => { stderr.write(`triqual eval matrix compare: ${m}\n${USAGE}`); return 2; };
  const given = {};
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { json = true; continue; }
    if (!['--role', '--before', '--after', '--runs'].includes(arg)) return usage(`unknown argument ${clip(arg)}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return usage(`${arg} needs a value`);
    if (given[arg] !== undefined) return usage(`${arg} given twice`);
    given[arg] = value;
    i += 1;
  }
  if (given['--role'] === undefined) return usage('--role is required');
  const role = given['--role'].replace(/^roles:/, '');
  if (!ROLE.test(role)) return usage('--role must be a role name, such as tdd-implementer');
  const before = parseArm(given['--before']);
  if (before === null) return usage('--before must be <model>/<effort>@<roleHash>, with a known effort');
  const after = parseArm(given['--after']);
  if (after === null) return usage('--after must be <model>/<effort>@<roleHash>, with a known effort');
  let runs;
  if (given['--runs'] !== undefined) {
    runs = parseRuns(given['--runs']);
    if (runs === null) return usage('--runs must be a range of runs from 1 up, such as 2-3');
  }

  const evals = evalsDir(env, env.HOME || homedir());
  const { kept: [rows], note } = withoutUnfair(
    loadCases(evals, { role: caseRole(role) }), readResults(evals).filter((r) => bare(r.role) === role),
  );
  const result = compare({ rows, before, after, runs });
  if (note !== null) result.warnings.push(note);
  if (json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const shown = runs ?? commonRuns(rows, before, after);
    stdout.write(formatText({ role, before, after, runs: shown, result }));
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
