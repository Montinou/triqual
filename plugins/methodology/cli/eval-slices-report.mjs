// `triqual eval slices report [--json]`: turns the verdicts of <evals>/slices/verdicts.jsonl into per-role, per-arm decisions
// (lib/eval-slices-report.mjs). The judge is the current slice judge prompt (evals/slices/judge.md, deps.judgeFile overrides it); its TPR
// and TNR come from the owner's gold labels (<evals>/slices/gold.jsonl) over the verdicts of that prompt hash. Writes the report to
// <evals>/slices/reports/<at>.json (`at` an ISO time with `:` replaced by `-`; mode 0600, directory 0700) and prints one line per row
//   <id> slices <n> pairs <p> agree <a> worse <w> [<l>, <u>] newDefect <d> usd/slice <x> floor <f> <decision>
// (a rate that is not known prints n/a, the decision is left out on rows that have none), or with --json the report itself.
// Prints counts, ids, rates, USD and decisions only: never transcript or judge text.
// Exit codes: 0 report written (or --help); 1 no verdicts or a failed write; 2 usage (also an unreadable judge prompt).
// Files: <evals>/slices/{results.jsonl,verdicts.jsonl,gold.jsonl} (read only), <evals>/slices/reports/<at>.json (written),
// evals/slices/judge.md. node: built-ins and the eval libraries only. main() is exported for tests and runs only when this file is
// the entry point.
import { chmodSync, closeSync, existsSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureDir } from './lib/eval-paths.mjs';
import { uniqueResults } from './lib/eval-slices-cases.mjs';
import { loadSliceJudge } from './lib/eval-slices-judge.mjs';
import { slicesPaths } from './lib/eval-slices-paths.mjs';
import { buildReport } from './lib/eval-slices-report.mjs';
import { clip } from './lib/eval-slices-verdicts.mjs';
import { readJsonl } from './lib/eval-store.mjs';
import { writeAtomic } from './lib/fsx.mjs';

export const SUMMARY = 'per-role, per-arm decisions from the slice verdicts, with the noise floor (slices report)';

const JUDGE_FILE = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));

const USAGE = [
  'usage:',
  '  triqual eval slices report [--json]',
  '      Tallies <evals dir>/slices/verdicts.jsonl per role, arm and kind, corrects the `worse` rate for the judge error with the TPR and',
  '      TNR of the gold labels, sets the noise floor from the control-b arm and decides each cheaper arm (non-inferior, inferior or',
  '      insufficient). Writes <evals dir>/slices/reports/<at>.json and prints one line per row, or the report with --json.',
  '  triqual eval slices report --help',
  '',
].join('\n');

const num = (x) => (x === null || x === undefined ? 'n/a' : String(Number(x.toFixed(3))));
const usd = (x) => (x === null ? 'n/a' : String(Number(x.toFixed(4))));

const line = (r) => [
  r.id, 'slices', r.slices, 'pairs', r.pairs, 'agree', num(r.agreement),
  'worse', num(r.worse), `[${num(r.worseCI?.[0])}, ${num(r.worseCI?.[1])}]`,
  'newDefect', num(r.newDefect), 'usd/slice', usd(r.usdPerSlice), 'floor', num(r.floor),
].join(' ') + (r.decision === null ? '' : ` ${r.decision}`);

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, now = () => new Date() } = deps;
  const home = deps.home ?? env.HOME ?? homedir();
  const fail = (s) => stderr.write(`triqual eval slices report: ${s}\n`);
  const usage = (m) => { stderr.write(`triqual eval slices report: ${m}\n${USAGE}`); return 2; };

  const opts = { json: false, help: false };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else return usage(`unknown argument ${clip(arg)}`);
  }
  if (opts.help) { stdout.write(USAGE); return 0; }

  let judge;
  try { judge = loadSliceJudge(deps.judgeFile ?? JUDGE_FILE); } catch (err) {
    fail(err?.name === 'JudgePromptError' ? err.message : 'slice judge: unreadable');
    return 2;
  }

  const paths = slicesPaths(env, home);
  const verdicts = existsSync(paths.verdicts) ? readJsonl(paths.verdicts).rows : [];
  if (verdicts.length === 0) { fail('no verdicts (run `triqual eval slices grade` first)'); return 1; }
  const results = existsSync(paths.results) ? uniqueResults(readJsonl(paths.results).rows) : [];
  const gold = existsSync(paths.gold) ? readJsonl(paths.gold).rows : [];

  const at = now().toISOString();
  const report = buildReport({ verdicts, results, gold, judge, at });
  try {
    ensureDir(paths.reports);
    const file = join(paths.reports, `${at.replaceAll(':', '-')}.json`);
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600);
    writeAtomic(file, `${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    fail(`report not written: ${err?.code ?? err?.name ?? 'error'}`);
    return 1;
  }

  if (opts.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else for (const r of report.rows) stdout.write(`${line(r)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
