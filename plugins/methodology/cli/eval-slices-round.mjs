// `triqual eval slices round [--budget <usd>] [--paid]`: one autonomous slices round over the roles of <config>/slice-roles.json
// (`{ "<role>": { "arms": { control: { model, effort }, <arm>: { model, effort } } } }`; each `arms` is validated as an arms file).
// Per role: harvest (cli/eval-slices-harvest.mjs), write <evals>/slices/arms/<role>.json (0600) and run (cli/eval-slices-run.mjs) with
// the budget left. The round's spent is the sum of `usd` of the result rows appended to results.jsonl since the round started (rows
// are counted by position, so rows of earlier rounds never count); a role is skipped, and its line says so, when nothing is left.
// Then, once, grade (`--judge-budget` = what is left after every result row of this round, paired or not; never `--budget`, which
// grade would reduce again by the rows of every ungraded pair, this round's and earlier rounds', down to a judge budget of 0),
// validate (`--budget` = what is left after the run rows and the judge spend of grade, so the gold re-judging stays inside the
// round's cap; a validate cut by it is a partial run and reads as unusable) and report.
// For every pooled row of the report with decision `non-inferior`, a `usdPerSlice` strictly below control's, the control's model in
// the roles file and an effort other than control's, proposeEffort (lib/eval-slices-pr.mjs) opens a draft PR (from = control's
// effort, to = the arm's) citing the report file; a proposal origin already has or an earlier round already pushed is skipped, prints
// `[pr] <label>: skipped (<why>)` and is not a failure. A null `usdPerSlice` on either side is "not cheaper": never a proposal.
// state.json ({ v: 1, lastRoundAt, counts }: the round's start and the new dispatches per role since the last round) is written when
// the report was written. Each step runs in-process with the round's deps and its output is captured; the round prints one line per
// step (`[harvest]`, `[run]`, `[grade]`, `[validate]`, `[report]`, `[pr]`: the step's last line, or its exit code) and
// `round: prs <n>, report <file>`. Output is counts, ids, paths, URLs and verdicts only: never stderr text of git or gh, transcript
// text, model output or a secret. Exit codes: 0 the report was written and no step failed (a role skipped for want of budget is not
// a failure); 1 a step failed (later steps still run when they can) or no report was written; 2 usage, or a missing or invalid roles
// file. Files: <config>/slice-roles.json (read), <evals>/slices/{arms/<role>.json,reports/<at>.json,state.json} (written) and what the
// steps use. deps (all injectable): env, home, stdout, stderr, fetch, sleep, now, run (git and gh for proposeEffort), git, spawn, cwd,
// judgeFile, steps (the mains of the steps). node: built-ins and the eval libraries only. main() is exported for tests and runs only
// when this file is the entry point.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as gradeStep from './eval-slices-grade.mjs';
import * as harvestStep from './eval-slices-harvest.mjs';
import * as reportStep from './eval-slices-report.mjs';
import * as runStep from './eval-slices-run.mjs';
import * as validateStep from './eval-slices-validate.mjs';
import { ensureDir, transcriptsRoot } from './lib/eval-paths.mjs';
import { KINDS } from './lib/eval-slices-action.mjs';
import { roleCheckout } from './lib/eval-slices-effort.mjs';
import { proposeEffort } from './lib/eval-slices-pr.mjs';
import { sliceRolesPath, slicesPaths } from './lib/eval-slices-paths.mjs';
import { ArmsError, loadArms } from './lib/eval-slices-sample.mjs';
import { countNewDispatches, readState, writeState } from './lib/eval-slices-state.mjs';
import { clip } from './lib/eval-slices-verdicts.mjs';
import { readJsonl } from './lib/eval-store.mjs';
import { writeAtomic } from './lib/fsx.mjs';

export const SUMMARY = 'harvest, run, grade, validate and report the configured roles, then open effort PRs (slices round)';

const DEFAULT_BUDGET = 50;
const TIMEOUT_MS = 120_000;
const BASELINES = new Set(['control', 'control-b']);

const USAGE = [
  'usage:',
  '  triqual eval slices round [--budget <usd>] [--paid]',
  '      Runs one round over the roles of <config>/slice-roles.json ({ "<role>": { "arms": { "control": { model, effort }, ... } } }):',
  '      per role it harvests, writes <evals dir>/slices/arms/<role>.json and runs the replay with the budget left; then it grades,',
  '      validates the judge (within the budget left) and writes the report once. For each cheaper arm of the control\'s model that the report calls non-inferior',
  '      it opens a draft pull request that changes the role\'s effort and cites the report file. It never merges.',
  `      --budget is in USD (default ${DEFAULT_BUDGET}) for the whole round (runs and judge). The paid steps need --paid.`,
  '      Prints one line per step and `round: prs <n>, report <file>`. Exit 0 report written and no step failed, 1 a step failed, 2 usage.',
  '  triqual eval slices round --help',
  '',
].join('\n');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const usd = (x) => String(Number(x.toFixed(4)));

// git or gh with an args array; a missing binary or a timeout reads as a failed result (status null).
const realRun = (cmd, args, { cwd } = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: TIMEOUT_MS });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const realGit = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: TIMEOUT_MS });

function parseArgs(argv) {
  const opts = { paid: false, help: false, budget: DEFAULT_BUDGET };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--paid') { opts.paid = true; continue; }
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    const m = /^--budget(?:=(.*))?$/s.exec(arg);
    if (!m) return { error: `unknown argument ${clip(arg)}` };
    const value = m[1] ?? argv[++i];
    if (value === undefined || value === '' || (m[1] === undefined && value.startsWith('--'))) return { error: '--budget needs a value' };
    if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) return { error: '--budget must be a number of USD >= 0' };
    opts.budget = Number(value);
  }
  return { opts };
}

// The roles of the roles file as { role: arms } after validating each arms object as an arms file, or { error }. Validation goes through
// a scratch file outside <arms>; the real arms files are written only after every role passed, so an invalid entry changes none.
function loadRoles(rolesFile, armsFile) {
  let doc;
  try { doc = JSON.parse(readFileSync(rolesFile, 'utf8')); } catch { return { error: 'the roles file is missing or not JSON' }; }
  if (!isObject(doc) || Object.keys(doc).length === 0) return { error: 'the roles file must be an object of roles' };
  const roles = new Map();
  let scratch;
  try {
    scratch = mkdtempSync(join(tmpdir(), 'triqual-round-arms-'));
    const probe = join(scratch, 'arms.json');
    for (const [role, entry] of Object.entries(doc)) {
      if (!Object.hasOwn(KINDS, role)) return { error: `role ${clip(role)} is not one of ${Object.keys(KINDS).join(', ')}` };
      if (!isObject(entry) || !isObject(entry.arms)) return { error: `${role}: arms is needed` };
      try {
        writeFileSync(probe, JSON.stringify(entry.arms), { mode: 0o600 });
        roles.set(role, { arms: loadArms(probe), file: armsFile(role) });
      } catch (err) {
        return { error: err instanceof ArmsError ? `${role}: ${err.message}` : `${role}: arms not validated` };
      }
    }
  } catch {
    return { error: 'arms not validated' };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  for (const [role, { arms, file }] of roles) {
    try {
      ensureDir(dirname(file));
      if (!existsSync(file)) writeFileSync(file, '', { mode: 0o600 });
      chmodSync(file, 0o600);
      writeAtomic(file, `${JSON.stringify(arms, null, 2)}\n`);
    } catch {
      return { error: `${role}: arms file not written` };
    }
  }
  return { roles };
}

// The usd of the rows after the first `from` rows.
const spentSince = (file, from) => readJsonl(file).rows.slice(from).reduce((t, r) => t + (typeof r.usd === 'number' && Number.isFinite(r.usd) ? r.usd : 0), 0);

// The `usd <x>` of the last line of grade (`...; usd <x> of <judge budget>`), or 0: it counts the outcomes that wrote no row too.
const GRADE_SPEND = /; usd ([0-9]+(?:\.[0-9]+)?) of /;
const printedSpend = (line) => Number(GRADE_SPEND.exec(line ?? '')?.[1] ?? 0);

export async function main(argv, deps = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr, now = () => new Date(), cwd = process.cwd() } = deps;
  const home = deps.home ?? env.HOME ?? homedir();
  const say = (s) => stdout.write(`${s}\n`);
  const usage = (m) => { stderr.write(`triqual eval slices round: ${m}\n${USAGE}`); return 2; };
  const steps = { harvest: harvestStep.main, run: runStep.main, grade: gradeStep.main, validate: validateStep.main, report: reportStep.main, ...deps.steps };

  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (opts.help) { stdout.write(USAGE); return 0; }

  const paths = slicesPaths(env, home);
  const loaded = loadRoles(sliceRolesPath(env, home), (role) => join(paths.arms, `${role}.json`));
  if (loaded.error) return usage(loaded.error);
  const { roles } = loaded;

  const startedAt = now().toISOString();
  const previous = readState(paths.state);
  const counts = countNewDispatches({ root: transcriptsRoot(env, home), since: previous?.lastRoundAt ?? null, roles: [...roles.keys()] });
  const startRows = readJsonl(paths.results).rows.length;
  const startVerdicts = readJsonl(paths.verdicts).rows.length;
  let failed = false;
  let lastLine = '';

  // One step of the round, in-process with the round's deps and a captured stdout; prints its last line (or `show`).
  const step = async (label, name, argv2, { show, extra } = {}) => {
    const out = [];
    let code;
    try {
      code = await steps[name](argv2, {
        env: { ...env, HOME: home }, home, stderr, fetch: deps.fetch, sleep: deps.sleep, now: deps.now, cwd, git: deps.git, spawn: deps.spawn,
        judgeFile: deps.judgeFile, ...extra, stdout: { write: (s) => out.push(s) },
      });
    } catch (err) {
      code = 1;
      out.push(`failed: ${err?.code ?? err?.name ?? 'error'}\n`);
    }
    const last = out.join('').split('\n').filter((l) => l.trim() !== '').at(-1) ?? 'no output';
    lastLine = last;
    say(`[${label}] ${show ? show(code) : last}${code === 0 ? '' : ` (exit ${code})`}`);
    if (code !== 0) failed = true;
    return code;
  };
  const paid = opts.paid ? ['--paid'] : [];

  for (const [role, { file }] of roles) {
    await step('harvest', 'harvest', ['--role', role]);
    const left = opts.budget - spentSince(paths.results, startRows);
    if (!(left >= 0.000001)) {
      say(`[run] ${role}: skipped, nothing left of the round budget (spent ${usd(opts.budget - left)} of ${usd(opts.budget)})`);
      continue;
    }
    await step('run', 'run', ['--role', role, '--arms', file, '--budget', left.toFixed(6), ...paid]);
  }
  const runSpent = spentSince(paths.results, startRows);
  await step('grade', 'grade', ['--judge-budget', Math.max(0, opts.budget - runSpent).toFixed(6), ...paid]);
  const gradeSpent = Math.max(printedSpend(lastLine), spentSince(paths.verdicts, startVerdicts));
  await step('validate', 'validate', ['--budget', Math.max(0, opts.budget - runSpent - gradeSpent).toFixed(6), ...paid]);

  let reportAt = null;
  const reportCode = await step('report', 'report', [], { extra: { now: () => (reportAt = now()) }, show: (code) => (code === 0 ? 'written' : 'not written') });
  const reportFile = reportAt === null ? null : join(paths.reports, `${reportAt.toISOString().replaceAll(':', '-')}.json`);
  let report = null;
  if (reportCode === 0 && reportFile !== null) {
    try { report = JSON.parse(readFileSync(reportFile, 'utf8')); } catch { /* reported below */ }
    if (!report || !Array.isArray(report.rows)) { report = null; failed = true; }
  }

  let prs = 0;
  if (report !== null) {
    const run = deps.run ?? realRun;
    let checkout;
    for (const [role, { arms }] of roles) {
      const pooled = report.rows.filter((r) => r.role === role && r.kind === null);
      const control = pooled.find((r) => r.arm === 'control');
      for (const row of pooled) {
        const arm = arms[row.arm];
        if (BASELINES.has(row.arm) || row.decision !== 'non-inferior' || !arm) continue;
        const cheaper = Number.isFinite(row.usdPerSlice) && Number.isFinite(control?.usdPerSlice) && row.usdPerSlice < control.usdPerSlice;
        if (!cheaper || arm.model !== arms.control.model || arm.effort === arms.control.effort) continue;
        checkout ??= roleCheckout({ here: dirname(fileURLToPath(import.meta.url)), cwd, git: deps.git ?? realGit });
        const label = `${role} effort ${arms.control.effort} -> ${arm.effort}`;
        const res = checkout === null
          ? { error: 'no checkout with plugins/roles/agents' }
          : proposeEffort({
            checkout, role, from: arms.control.effort, to: arm.effort, reportFile, run, now,
            rows: pooled.filter((r) => r.arm === 'control' || r.arm === 'control-b' || r.arm === row.arm),
          });
        if (res.error) { failed = true; say(`[pr] ${label}: ${res.error}`); }
        else if (res.skipped) say(`[pr] ${label}: skipped (${res.skipped})`);
        else { prs += 1; say(`[pr] ${label}: ${res.url}`); }
      }
    }
    try {
      writeState(paths.state, { v: 1, lastRoundAt: startedAt, counts });
    } catch (err) {
      failed = true;
      say(`[state] not written: ${err?.code ?? err?.name ?? 'error'}`);
    }
  }
  say(`round: prs ${prs}, report ${report === null ? 'none' : reportFile}`);
  return report !== null && !failed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
