// `triqual eval matrix report --role <R> [--json]`: the model x effort matrix of one role, read from the results and errors
// files under <evals>/matrix/ and the case store. Prints one row per role hash, model and effort, then the noise floor, the
// saturated cases, the stops by case, the finalists and the notes; --json prints the report object instead. Exit codes: 0 done;
// 2 usage. Prints ids, model names and figures, never transcript text. node: built-ins only. main() is exported for tests and
// runs only when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { evalsDir } from './lib/eval-paths.mjs';
import { caseRole, loadCases } from './lib/eval-matrix-cases.mjs';
import { readErrors, readResults } from './lib/eval-matrix-results.mjs';
import { matrixReport } from './lib/eval-matrix-report.mjs';

export const SUMMARY = 'the model x effort matrix of one role: pass rates, costs, saturated cases and finalists';

const USAGE = [
  'usage:',
  '  triqual eval matrix report --role <role> [--json]',
  '      Prints one row per role hash, model and effort, then the noise floor, the saturated cases, the stops by case, the',
  '      finalists and the notes. --json prints the report object instead. Exit 0; 2 on usage.',
  '',
].join('\n');

const ROLE = /^[a-z]+(?:-[a-z]+)*$/;
const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);
const pct = (v) => (v === null || v === undefined ? '-' : `${(100 * v).toFixed(0)}%`);
const fixed = (v, d) => (v === null || v === undefined ? '-' : v.toFixed(d));

// The table and the lines after it, as text.
function formatText(report, role) {
  const head = ['roleHash', 'model', 'effort', 'cases', 'pass', 'ci 95%', 'all runs', 'median usd', 'median s', 'p90 s',
    'cache read', 'timeouts', 'budgets', 'refusals', 'errors', 'stops', 'by gold model'];
  const body = report.rows.map((r) => [
    r.roleHash, r.model, r.effort, String(r.cases), pct(r.passRate),
    r.ci === null ? '-' : `${pct(r.ci[0])}-${pct(r.ci[1])}`, pct(r.allRunsShare),
    fixed(r.medianUsd, 3), fixed(r.medianSeconds, 0), fixed(r.p90Seconds, 0), pct(r.cacheReadShare),
    String(r.timeouts), String(r.budgets), String(r.refusals), String(r.errors), String(r.stops),
    Object.entries(r.byGoldModel).map(([gold, rate]) => `${gold} ${pct(rate)}`).join(', ') || '-',
  ]);
  const grid = [head, ...body];
  const widths = head.map((_, c) => Math.max(...grid.map((line) => line[c].length)));
  const lines = grid.map((line) => line.map((cell, c) => cell.padEnd(widths[c])).join('  ').trimEnd());
  if (body.length === 0) lines.push(`no results for role ${role}`);
  const floorOf = report.noiseFloorOf ? `, of ${report.noiseFloorOf}, the combination with the fewest units` : '';
  lines.push('', `noise floor: ${fixed(report.noiseFloor, 3)} (1/sqrt(cases x runs))${floorOf}`);
  const combinations = report.rows.filter((r) => r.cases > 0).length;
  const saturated = report.saturated.map((id) => (report.saturatedBy?.[id] < combinations
    ? `${id} (run by ${report.saturatedBy[id]} of ${combinations} combinations)`
    : id));
  lines.push(`saturated: ${saturated.length > 0 ? saturated.join(', ') : 'none'}`);
  const stops = Object.entries(report.stopsByCase).map(([id, [count, of]]) => `${id} ${count}/${of}`);
  if (stops.length > 0) lines.push(`stops by case: ${stops.join(', ')}`);
  const finalists = report.finalists.map((f) => `${f.model}/${f.effort}`);
  lines.push(`finalists: ${finalists.length > 0 ? finalists.join(', ') : 'none'}`);
  for (const note of report.notes) lines.push(`note: ${note}`);
  return `${lines.join('\n')}\n`;
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const usage = (m) => { stderr.write(`triqual eval matrix report: ${m}\n${USAGE}`); return 2; };
  let role;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { json = true; continue; }
    if (arg !== '--role') return usage(`unknown argument ${clip(arg)}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return usage('--role needs a value');
    if (role !== undefined) return usage('--role given twice');
    role = value.replace(/^roles:/, '');
    i += 1;
  }
  if (role === undefined) return usage('--role is required');
  if (!ROLE.test(role)) return usage('--role must be a role name, such as tdd-implementer');

  const evals = evalsDir(env, env.HOME || homedir());
  const report = matrixReport({
    rows: readResults(evals), errors: readErrors(evals), cases: loadCases(evals, { role: caseRole(role) }), role,
  });
  stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatText(report, role));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
