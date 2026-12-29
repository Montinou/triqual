// `matrix run`: one role over models x efforts on the same replay cases. Every clone is cleaned, and before its first unit a case
// is checked on such a clone (the oracle and null check, stored in its case.json), so that a case the cleaning breaks is not
// run. Each attempt of a unit gets a new root, a one-commit clone, the repository's setup, the agent under the sandbox profile
// and the grade inside the same profile; a graded run is a row of results.jsonl and anything that is not the model's doing is a
// row of errors.jsonl. Only subscription entries are used, or with `paid` the API-key entry, each unit reserved in the weekly cap.
// The messages it returns hold counts, ids and names, never case or transcript text. node: built-ins only.
//
// Setup, cloning and grading are synchronous, so they block this process while other agents run. Each agent therefore runs
// under a small launcher process that keeps its own time limit and writes the stream to the transcript file as it arrives,
// with the token replaced, so that no transcript holds it, also when the run is interrupted.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AuthError, ChainExhausted, LIMIT_NOTE, SpendStop, apiKeyEntry, authPath, childEnv, isLimit, loadChain, spendNote, usableChain,
  withChain,
} from './eval-auth.mjs';
import { capLeft, upperBoundUsd } from './eval-spend.mjs';
import { spawnCapture } from './eval-judge.mjs';
import {
  agentsJson, claudeArgs, fillPrompt, hasEmptyToken, methodologyPluginDir, modelOk, sandboxNote, subscriptionEntries, writeShim,
} from './eval-matrix-agent.mjs';
import { caseRole, loadCases, namesLostBrief, writeCaseJson } from './eval-matrix-cases.mjs';
import { changedByCleaning, cleanerOf, cloneCleanerOf } from './eval-matrix-clean.mjs';
import { cloneAt } from './eval-matrix-clone.mjs';
import { mainCheckout } from './eval-matrix-git.mjs';
import { gradeRun, gradingEnv, validateCase } from './eval-matrix-grade.mjs';
import { gitEnv, loadReplayRepos, replayReposPath, runSetup, runShell, sourceRepo } from './eval-matrix-repos.mjs';
import {
  appendError, appendResult, doneKeys, finalStatus, parseStream, roleHash, testOutputPath, transcriptPath, unitKey,
} from './eval-matrix-results.mjs';
import {
  agentEnv, installDirs, sandboxAvailable, sandboxProfile, sandboxed, unitDirs,
} from './eval-matrix-sandbox.mjs';
import { ensureDir } from './eval-paths.mjs';
import { personalNames } from './eval-renders.mjs';
import { userInstalls } from './harness-sync.mjs';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// A full model id, never an alias, a date suffix or a `[...]` variant: the run must be checkable against what served it.
const MODEL_ID = /^claude-[a-z]+-\d{1,2}(-\d{1,2})?$/;
const ROLE_NAME = /^[a-z]+(-[a-z]+)*$/;
const RUN_RANGE = /^([1-9]\d{0,2})-([1-9]\d{0,2})$/;
const TIMEOUT_SECONDS = 2400;
// A day, the CLAUDE_CODE_API_KEY_HELPER_TTL_MS of a paid run: past it the CLI would ask for a key file that is gone.
const MAX_TIMEOUT_SECONDS = 86_400;
const PROBE_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 60_000;
// The launcher's backstop beyond the agent's own limit.
const LAUNCHER_MARGIN_MS = 600_000;
// Each try waits up to the store lock's 2 s, so the tries outlast a stale lock (30 s).
const LOCK_TRIES = 30;
// The results of a check that are about the case. The others can come from the machine, so they are not stored.
const STORED_CHECKS = ['pass', 'passes-at-base', 'fails-at-original'];
// The names of a settings `env` entry that would move a run to another credential or endpoint.
const PROVIDER_SETTING = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$)/;
// The environment variable that carries the credential: the API key of a paid run, else the subscription's token.
const PAID_VAR = 'ANTHROPIC_API_KEY';
const SUBSCRIPTION_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
const credentialVar = (paid) => (paid ? PAID_VAR : SUBSCRIPTION_VAR);
const HERE = dirname(fileURLToPath(import.meta.url));
// A paid unit: the CLI's own limit in USD (when the caller sets none), a window of 200,000 input tokens as a cache write and 32,000 output tokens, which
// the reserve covers with the limit, and the environment that keeps the CLI within them.
export const UNIT_BUDGET_USD = 3;
const UNIT_BYTES = 200_000;
const UNIT_OUTPUT = 32_000;
const PAID_ENV = {
  CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(UNIT_OUTPUT), CLAUDE_CODE_API_KEY_HELPER_TTL_MS: '86400000',
};

// Run by node with one JSON argument: starts `argv` as the leader of its own process group with stdin from the file `input`,
// writes its stdout into the file `output` (0600) one whole line at a time, with the text read from its own stdin replaced
// (the credential, which is in no argument and no environment), and prints { code, timedOut } or { spawnError }. At `ms`, and again when the
// leader exits, it stops and then kills what it can prove descends from the agent: Claude Code starts each shell command in
// a group of its own, so killing the agent's group is not enough. It reads the process table every 200 ms; a process is
// proven by its parent, or by a group a proven process was in, and stays known by pid and start time after it is
// reparented. Not covered: a process that lost its parent and left every known group before a reading saw it.
const LAUNCHER = `
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const spec = JSON.parse(process.argv[1]);
const input = fs.openSync(spec.input, 'r');
const output = fs.openSync(spec.output, 'w', 0o600);
fs.fchmodSync(output, 0o600);
const mask = fs.readFileSync(0, 'utf8');
const write = (text) => fs.writeFileSync(output, mask ? text.split(mask).join('[credential removed]') : text);
const child = spawn(spec.argv[0], spec.argv.slice(1), { detached: true, stdio: [input, 'pipe', 'ignore'] });
// A token holds no newline, so a whole line holds all of it or none; the unfinished line is kept here.
let partial = [];
child.stdout?.setEncoding('utf8').on('data', (chunk) => {
  const end = chunk.lastIndexOf('\\n') + 1;
  if (end === 0) { partial.push(chunk); return; }
  write(partial.join('') + chunk.slice(0, end));
  partial = [chunk.slice(end)];
});
let known = new Map();
let groups = new Set([child.pid]);
const table = () => {
  const r = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart='], { encoding: 'utf8', timeout: 10000, maxBuffer: 16777216 });
  if (r.status !== 0 || r.error) return null;
  return r.stdout.split('\\n').map((line) => line.trim().split(/\\s+/)).filter((c) => c.length > 3)
    .map(([pid, ppid, pgid, ...start]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), start: start.join(' ') }));
};
// The agent's live descendants. This process, its ancestors and their groups are never among them.
const descendants = () => {
  const rows = table();
  if (rows === null) return [];
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const above = new Map();
  for (let r = byPid.get(process.pid); r && r.pid > 1 && !above.has(r.pid); r = byPid.get(r.ppid)) above.set(r.pid, r.pgid);
  const aboveGroups = new Set([0, 1, ...above.values()]);
  const found = new Map();
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const r of rows) {
      if (r.pid <= 1 || above.has(r.pid) || aboveGroups.has(r.pgid)) continue;
      if ((r.pid === child.pid && r.ppid === process.pid) || known.get(r.pid) === r.start || groups.has(r.pgid)
        || found.has(r.ppid)) found.set(r.pid, r);
    }
  }
  const live = [...found.values()];
  known = new Map(live.map((r) => [r.pid, r.start]));
  groups = new Set(live.map((r) => r.pgid));
  return live;
};
const signal = (pid, name) => { try { process.kill(pid, name); } catch {} };
// Stopped first, so that nothing forks or loses its parent while the tree is read again.
const sweep = () => {
  const stopped = new Set();
  for (let round = 0; round < 10; round += 1) {
    const fresh = descendants().filter((r) => !stopped.has(r.pid));
    if (fresh.length === 0) break;
    for (const r of fresh) { signal(r.pid, 'SIGSTOP'); stopped.add(r.pid); }
  }
  signal(-child.pid, 'SIGKILL');
  for (const pid of stopped) signal(pid, 'SIGKILL');
};
let timedOut = false;
let sampler;
let timer;
if (child.pid) {
  descendants();
  sampler = setInterval(descendants, 200);
  timer = setTimeout(() => { timedOut = true; sweep(); }, spec.ms);
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { sweep(); process.exit(1); });
}
const done = (out) => { clearInterval(sampler); clearTimeout(timer); process.stdout.write(JSON.stringify(out)); };
child.on('error', (err) => done({ spawnError: err.code || 'error' }));
child.on('exit', (code) => {
  clearInterval(sampler);
  clearTimeout(timer);
  sweep();
  // What is left in the pipe is read first; a process the sweep missed must not hold it open.
  let grace;
  const finish = () => {
    clearTimeout(grace);
    child.removeListener('close', finish);
    child.stdout?.destroy();
    write(partial.join(''));
    done({ code, timedOut });
  };
  child.on('close', finish);
  grace = setTimeout(finish, 2000);
});
`;

// What a stored check of a cleaned clone was made with: a result under another key is not current.
export function cleanCheckKey({ pluginVersion, names, entry }) {
  return createHash('sha256').update(JSON.stringify([pluginVersion, names, entry])).digest('hex').slice(0, 12);
}

// A failure that ends the whole run; its message is safe to print.
class Stop extends Error {}

const real = (path) => {
  try { return realpathSync(path); } catch { return null; }
};
const clip = (s) => (String(s).length > 60 ? `${String(s).slice(0, 60)}...` : String(s));
// What a unit reserves: its limit and one more response, the most the CLI can add after its check.
const unitUsd = (model, budgetUsd) => budgetUsd + upperBoundUsd({ bytes: UNIT_BYTES, model, maxOutput: UNIT_OUTPUT, cached: true });
// An amount in a message; `unknown` for a ledger that cannot be read.
const usdText = (usd) => (usd === null ? 'unknown' : String(Number(usd.toFixed(4))));
// A reply without both token counts reports no cost that can be trusted: its reserve stands, and it is never settled at 0.
const usageKnown = (usage) => Number.isFinite(usage?.input_tokens) && Number.isFinite(usage?.output_tokens);
// A path as one word of a shell command.
const shellWord = (path) => `'${path.replaceAll("'", "'\\''")}'`;
// The settings of a paid run: the agent's key helper prints the key file and removes it, so the key is read once.
const helperSettings = (file) => JSON.stringify({ apiKeyHelper: `cat ${shellWord(file)} && rm -f ${shellWord(file)}` });

// plugins/roles/agents/<role>.md of the first git top level that holds it: of this command's directory, else of `cwd`.
function defaultRoleFile(role, cwd) {
  for (const dir of [HERE, cwd]) {
    const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { env: gitEnv(), encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
    if (r.status !== 0 || r.error) continue;
    const file = join(r.stdout.trim(), 'plugins', 'roles', 'agents', `${role}.md`);
    if (existsSync(file)) return file;
  }
  return null;
}

// Rewrites every file under `dir` with `fill`, as the prompt is.
function fillFiles(dir, fill) {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const text = readFileSync(file, 'utf8');
    const filled = fill(text);
    if (filled !== text) writeFileSync(file, filled);
  }
}

// The real path of `claude` on the caller's PATH, or null.
function findClaude(env) {
  for (const entry of (env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(entry)) continue;
    const file = join(entry, 'claude');
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return realpathSync(file);
    } catch { /* not here */ }
  }
  return null;
}

// The paths `git status` lists in a clone right after setup (setup's output, not the agent's change), or null.
function setupPathsOf(clone) {
  const r = spawnSync('git', ['-C', clone, 'status', '--porcelain', '--untracked-files=all', '--no-renames', '-z'], {
    env: gitEnv(), encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 || r.error) return null;
  return r.stdout.split('\0').filter(Boolean).map((line) => line.slice(3));
}

// The first setting of the clone's own Claude settings files that could replace the subscription, as "<file> <what>" with
// no value, or null.
function providerSetting(clone) {
  for (const name of ['.claude/settings.json', '.claude/settings.local.json']) {
    let settings;
    try {
      settings = JSON.parse(readFileSync(join(clone, name), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      return `${name} cannot be read as JSON`;
    }
    if (settings?.apiKeyHelper !== undefined) return `${name} sets apiKeyHelper`;
    const found = Object.keys(settings?.env ?? {}).find((entry) => PROVIDER_SETTING.test(entry));
    if (found !== undefined) return `${name} sets env.${clip(found)}`;
  }
  return null;
}

// Replaces every occurrence of `credential` in the file, if there is one: the agent can print what it was given.
function redact(file, credential) {
  if (!credential || !existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  if (text.includes(credential)) writeFileSync(file, text.replaceAll(credential, '[credential removed]'), { mode: 0o600 });
}

function parseOptions({ role, models, efforts, runs, concurrency, budgetUsd, timeoutSeconds }) {
  if (typeof role !== 'string' || !ROLE_NAME.test(role)) return { error: '--role needs a role name' };
  const list = (value) => [...new Set((value ?? []).filter(Boolean))];
  const ids = list(models);
  const levels = list(efforts);
  if (ids.length === 0 || !ids.every((id) => MODEL_ID.test(id))) {
    return { error: '--models needs full model id(s) claude-<family>-<version>, never an alias' };
  }
  if (levels.length === 0 || !levels.every((level) => EFFORTS.includes(level))) return { error: `--efforts needs effort level(s): ${EFFORTS.join(', ')}` };
  const range = RUN_RANGE.exec(runs);
  const [from, to] = range ? [Number(range[1]), Number(range[2])] : [1, 0];
  if (from > to) return { error: '--runs needs <from>-<to>, such as 1-3' };
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) return { error: '--concurrency needs a positive integer' };
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) return { error: '--unit-usd needs a positive amount' };
  if (!(timeoutSeconds > 0 && timeoutSeconds <= MAX_TIMEOUT_SECONDS)) return { error: '--unit-minutes needs a number of minutes up to 1440' };
  const combos = ids.flatMap((model) => levels.map((effort) => ({ model, effort })));
  return { combos, runNumbers: Array.from({ length: to - from + 1 }, (_, i) => from + i) };
}

// Every unit of the matrix, case by case; the order of the combinations rotates from case to case.
function unitsOf({ role, hash, cases, combos, runNumbers }) {
  return cases.flatMap((kase, index) => {
    const at = index % combos.length;
    const rotated = [...combos.slice(at), ...combos.slice(0, at)];
    return runNumbers.flatMap((run) => rotated.map(({ model, effort }) => (
      { kase, id: { role, roleHash: hash, model, effort, case: kase.id, run } }
    )));
  });
}

const tally = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

// Why a unit that reserves `room.need` cannot start with the room `room` describes (capLeft and that reserve), or null.
function shortOf(room, authFile) {
  if (room.cap === null) return spendNote({ reason: 'no-cap' }, authFile);
  if (room.spent === null || room.left < room.need) {
    return `${spendNote({ reason: 'cap', cap: room.cap, spent: room.spent }, authFile)}; a unit reserves ${usdText(room.need)} USD`;
  }
  return null;
}

export async function runMatrix({
  role, models, efforts, roleFile, cases: caseIds, runs = '1-1', concurrency = 3, dryRun = false, evals, env = process.env,
  home, cwd = process.cwd(), spawn = spawnCapture, sandbox = { available: sandboxAvailable, wrap: sandboxed },
  timeoutSeconds = TIMEOUT_SECONDS, budgetUsd = UNIT_BUDGET_USD, paid = false, now = () => new Date(),
}) {
  const usage = (message) => ({ code: 2, summary: { message } });
  const refuse = (message) => ({ code: 1, summary: { message } });

  const options = parseOptions({ role, models, efforts, runs, concurrency, budgetUsd, timeoutSeconds });
  if (options.error) return usage(options.error);
  const file = roleFile === undefined ? defaultRoleFile(role, cwd) : resolve(cwd, roleFile);
  let roleText;
  try { roleText = readFileSync(file, 'utf8'); } catch { return usage(`no role file for ${role}: pass --role-file <path>`); }

  const stored = loadCases(evals, { role: caseRole(role) });
  let cases;
  let unchecked = 0;
  if (caseIds === undefined) {
    const fair = stored.filter((c) => c.fair === true);
    cases = fair.filter((c) => c.check === 'pass');
    unchecked = fair.length - cases.length;
  } else {
    const unknown = caseIds.filter((id) => !stored.some((c) => c.id === id));
    if (unknown.length > 0) return usage(`unknown case ${unknown.map(clip).join(', ')}`);
    cases = stored.filter((c) => caseIds.includes(c.id));
  }
  // The names of a check's key are read before the cleaners read theirs: a list changed in between leaves an old key.
  let names;
  let clean;
  let cloneClean;
  try {
    names = personalNames(evals);
    clean = cleanerOf(evals);
    cloneClean = cloneCleanerOf(evals);
  } catch (err) { return refuse(err.message); }
  const pluginDir = methodologyPluginDir(home);
  const lost = cases.filter((c) => namesLostBrief(c.prompt, pluginDir)).map((c) => c.id);
  cases = cases.filter((c) => !lost.includes(c.id));
  const changed = cases.filter((c) => changedByCleaning(c, clean)).map((c) => c.id);
  cases = cases.filter((c) => !changed.includes(c.id));
  // What was left out, said with whatever the run returns.
  const left = [
    unchecked > 0 && `${unchecked} fair case(s) left out: no passing check`,
    lost.length > 0 && `not run, a brief the prompt names is not there: case ${lost.join(', ')}`,
    changed.length > 0 && `not run, cleaning would change the prompt or a brief: case ${changed.join(', ')}`,
  ].filter(Boolean);
  if (cases.length === 0) return refuse(left.join('; ') || `no fair case for ${caseRole(role)} in the case store`);

  let repos;
  try { repos = loadReplayRepos(replayReposPath(env, home)); } catch (err) { return usage(err.message); }
  const entryOf = (kase) => (Object.hasOwn(repos, kase.repoName) ? repos[kase.repoName] : null);
  const pluginVersion = userInstalls(home).methodology?.version;

  const hash = roleHash(roleText);
  const done = doneKeys(evals);
  const unitsFor = (list) => unitsOf({ role, hash, cases: list, ...options });
  const isPending = (u) => !done.has(unitKey(u.id));
  // Of the cases with a unit left to run and a listed repository: the stored result of each current check, and those to check.
  const waiting = new Set(unitsFor(cases).filter(isPending).map((u) => u.kase.id));
  const checked = new Map();
  const due = [];
  for (const kase of cases) {
    const entry = entryOf(kase);
    if (!waiting.has(kase.id) || entry === null) continue;
    const key = cleanCheckKey({ pluginVersion, names, entry });
    if (kase.cleanCheck?.key === key && STORED_CHECKS.includes(kase.cleanCheck.result)) checked.set(kase.id, kase.cleanCheck.result);
    else due.push({ kase, entry, key });
  }

  // With --paid and a unit left: the cap, what it has spent and the room left, against the smallest reserve of the units left.
  // Asked before any clone or check, so a run that cannot pay for one unit makes none.
  const authFile = authPath(env, home);
  let room = null;
  if (paid) {
    try {
      const pendingNow = unitsFor(cases).filter(isPending);
      if (pendingNow.length > 0) room = { ...capLeft({ authFile, now }), need: Math.min(...pendingNow.map((u) => unitUsd(u.id.model, budgetUsd))) };
    } catch (err) { return refuse(err.message); }
  }
  const refusal = room === null ? null : shortOf(room, authFile);
  const roomLine = room === null || room.cap === null
    ? undefined : `room left ${usdText(room.spent === null ? null : room.left)} of ${usdText(room.cap)} USD this week`;

  // The cases that run are those whose check passed or that have none. Returns the units and their counts.
  const settle = () => {
    const failed = {};
    for (const kase of cases) {
      const result = checked.get(kase.id) ?? 'pass';
      if (result !== 'pass') (failed[result] ??= []).push(kase.id);
    }
    for (const [result, ids] of Object.entries(failed)) left.push(`not run, ${result} on the cleaned clone: case ${ids.join(', ')}`);
    cases = cases.filter((c) => (checked.get(c.id) ?? 'pass') === 'pass');
    const all = unitsFor(cases);
    const pending = all.filter(isPending);
    return { pending, summary: { units: all.length, done: all.length - pending.length } };
  };
  const dryReport = () => {
    const { summary } = settle();
    if (cases.length === 0) return refuse(left.join('; '));
    const perRepo = {};
    for (const kase of cases) tally(perRepo, kase.repoName);
    const noiseFloor = 1 / Math.sqrt(cases.length * options.runNumbers.length);
    const message = [left.join('; '), refusal].filter(Boolean).join('; ') || undefined;
    return { code: 0, summary: { ...summary, cases: perRepo, noiseFloor, message, spend: roomLine } };
  };
  if (dryRun && due.length === 0) return dryReport();

  // Everything below refuses the run before any clone is made. A dry run only checks: it needs no credential and no claude.
  if (!sandbox.available()) return refuse('the sandbox (sandbox-exec) is not available: nothing runs without it');
  let chain = [];
  if (!dryRun) {
    try {
      const all = loadChain(authFile);
      // With --paid, the one entry that may call the API (never a subscription); else the subscriptions.
      const key = paid ? apiKeyEntry(usableChain(all, { paid: true, sessions: false })) : null;
      chain = paid ? (key === null ? [] : [key]) : subscriptionEntries(all);
      const name = credentialVar(paid);
      if (hasEmptyToken(chain, home, name)) return refuse('a credential entry has an empty token');
    } catch (err) {
      if (err instanceof AuthError) return refuse(err.message);
      throw err;
    }
    if (chain.length === 0) {
      const none = 'no subscription entry in the credential chain (only CLAUDE_CODE_OAUTH_TOKEN entries that are not paid)';
      return refuse(paid ? 'no paid entry with an Anthropic API key' : none);
    }
  }
  if (pluginDir === null || !existsSync(pluginDir)) return refuse('the methodology plugin is not installed at user scope');
  const claudeBin = findClaude(env);
  if (claudeBin === null && !dryRun) return refuse('claude is not on PATH');
  if (refusal !== null && !dryRun) return refuse(refusal);

  // The preferences and the files of the account's own home must be closed, whatever HOME says.
  const accountHome = userInfo().homedir;
  const sources = new Map(cases.map((kase) => {
    const entry = entryOf(kase);
    return [kase.id, { entry, source: entry === null ? null : sourceRepo(kase, entry) }];
  }));
  const closed = [evals, real(home) === real(accountHome) ? null : home];
  for (const kase of cases) {
    const { entry, source } = sources.get(kase.id);
    for (const repo of [source, kase.repo, entry?.path]) {
      if (repo && existsSync(repo)) closed.push(repo, mainCheckout(repo));
    }
  }

  ensureDir(evals);
  // Every run's root lies under one fixed parent, which the profile closes: also the roots that other runs hold or left.
  ensureDir(join(tmpdir(), 'triqual-matrix'));
  const runsRoot = realpathSync(join(tmpdir(), 'triqual-matrix'));
  const runRoot = mkdtempSync(join(runsRoot, 'r'));
  const allowRead = installDirs({ claudeBin, execPath: process.execPath, pluginDir });
  const denyRead = [...new Set(closed.filter(Boolean).map(real).filter(Boolean))];

  // A new root for one attempt. Its profile file lies outside the unit root, where the sandboxed process cannot rewrite it.
  const newUnit = () => {
    const dir = mkdtempSync(join(runRoot, 'u-'));
    const unit = unitDirs(join(dir, 'unit'));
    writeShim(unit.bin);
    const profileFile = join(dir, 'unit.sb');
    writeFileSync(profileFile, sandboxProfile({ home: accountHome, runRoot: runsRoot, unitRoot: unit.root, allowRead, denyRead }), { mode: 0o600 });
    return { dir, unit, profileFile };
  };
  // What a unit's processes run with; no credential unless `token` is given.
  const envFor = (unit, token) => agentEnv({ env, unit, token, home: accountHome });
  // Setup runs outside the sandbox with the caller's environment, without a credential, and with the PATH of its unit, as in a
  // screen: what it resolves (node, npm) and what it installs into the unit's bin is what the agent and the hidden tests find.
  const setupEnv = (unit) => ({ ...gradingEnv(env), PATH: envFor(unit).PATH });
  const drop = (dir) => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* what a unit left unremovable stays in the temp directory */ }
  };

  // Each of `tools` must run under the real profile. Returns { version } (of the last one) or { failed }.
  const probe = (tools) => {
    const box = newUnit();
    try {
      let out = '';
      for (const tool of tools) {
        const [bin, ...args] = sandbox.wrap([tool, '--version'], { profileFile: box.profileFile });
        const r = spawnSync(bin, args, { cwd: box.unit.root, env: envFor(box.unit), encoding: 'utf8', timeout: PROBE_TIMEOUT_MS });
        if (r.status !== 0 || r.error) return { failed: tool === claudeBin ? 'claude' : tool };
        out = r.stdout.trim().split('\n')[0];
      }
      return { version: out };
    } finally {
      drop(box.dir);
    }
  };

  // The oracle and null check of one case on cleaned clones, in a unit of its own, as a screen checks a case.
  const checkCase = ({ kase, entry }) => {
    const { source } = sources.get(kase.id);
    if (source === null) return 'clone-failed';
    const { dir, unit, profileFile } = newUnit();
    try {
      const unitEnv = { ...env, PATH: envFor(unit).PATH };
      // A profile that cannot be applied fails every test run, which would read as a verdict on the case.
      if (!runShell(unit.root, 'true', { timeoutSeconds: 60, env: unitEnv, wrap: sandbox.wrap, profileFile }).ok) return 'launch-failed';
      // The test command runs as a graded run does, with the allowlist environment and no credential; setup keeps `unitEnv`.
      const allowed = Object.entries(envFor(unit)).map(([key, value]) => `${key}=${value}`);
      const wrap = (argv, options) => sandbox.wrap(['/usr/bin/env', '-i', ...allowed, ...argv], options);
      return validateCase({ repo: source, kase, entry, env: unitEnv, unit, profileFile, wrap, clean: cloneClean });
    } catch {
      return 'setup-failed';
    } finally {
      drop(dir);
    }
  };
  // The file is read again, so that what was written to it during the check stays. A result that cannot be written still
  // holds for this run, and the next run checks again.
  const storeCheck = (kase, result, key) => {
    try {
      const doc = JSON.parse(readFileSync(join(kase.dir, 'case.json'), 'utf8'));
      writeCaseJson(kase.dir, { ...doc, cleanCheck: { result, key } });
    } catch { /* not stored */ }
  };

  // A paid attempt is reserved first. A unit that ended before its agent started costs 0; any other, what its result reports.
  const spend = {
    authFile,
    command: 'matrix run',
    estimate: (unit) => unitUsd(unit.id.model, budgetUsd),
    cost: (result) => (result.unstarted === true ? 0 : result.usd ?? null),
    now,
  };
  const chained = withChain(chain, (job, entry) => job.attempt(entry), { spend });
  // Which case was not run for which setting, once each.
  const barred = new Set();

  // The clone, set up, with the case's files and the prompt beside it: { source, base, setupPaths, input }, or null on any failure.
  const prepare = (kase, unit) => {
    const { entry, source } = sources.get(kase.id);
    if (source === null) return null;
    try {
      const { base } = cloneAt(source, kase.base, { exclude: entry.exclude ?? [], dir: unit.clone, clean: cloneClean });
      if (!runSetup(unit.clone, entry, { repo: source, env: setupEnv(unit) }).ok) return null;
      const setupPaths = setupPathsOf(unit.clone);
      if (setupPaths === null) return null;
      const caseDir = join(unit.root, 'case');
      mkdirSync(caseDir, { recursive: true });
      const fill = (text) => fillPrompt(text, { work: unit.clone, caseDir, bin: unit.bin });
      if (existsSync(join(kase.dir, 'files'))) {
        cpSync(join(kase.dir, 'files'), join(caseDir, 'files'), { recursive: true });
        fillFiles(join(caseDir, 'files'), fill);
      }
      const input = join(unit.tmp, 'prompt.txt');
      writeFileSync(input, `${fill(kase.prompt)}\n\n${sandboxNote(unit.root)}\n`, { mode: 0o600 });
      return { source, base, setupPaths, input };
    } catch {
      return null;
    }
  };

  // One start of a unit on one credential entry: { limit } or { outcome | class, modelsSeen, usage, usd, seconds, turns, resultText }.
  async function startUnit({ kase, id }, entry, box) {
    const none = { modelsSeen: [], usage: null, usd: null, seconds: null, turns: null };
    const { unit, profileFile } = box;
    // The transcript and what the grader's test command prints are kept per unit: files an earlier attempt left would describe that
    // attempt, also when this one ends before the agent starts.
    const output = transcriptPath(evals, id);
    const testOutput = testOutputPath(evals, id);
    for (const file of [output, testOutput]) {
      ensureDir(dirname(file));
      rmSync(file, { force: true });
    }
    const ready = prepare(kase, unit);
    if (ready === null) return { ...none, class: 'setup', unstarted: true };
    // Checked after setup, which can write these files.
    const setting = providerSetting(unit.clone);
    if (setting !== null) {
      barred.add(`case ${id.case}: ${setting}`);
      return { ...none, class: 'setup', unstarted: true };
    }

    const agents = agentsJson(roleText, role, id);
    // The credential of this entry: the key of a paid run, else the subscription's token. It reaches the launcher on its stdin only.
    const mask = childEnv(entry, {}, { home })[credentialVar(paid)] ?? '';
    // A paid agent gets the key from a file its key helper prints and removes; the file is written right before the launch.
    const keyFile = join(unit.root, 'api-key');
    if (paid) writeFileSync(keyFile, mask, { mode: 0o600 });
    const limits = paid ? { budgetUsd, settings: helperSettings(keyFile) } : {};
    const argv = sandbox.wrap([claudeBin, ...claudeArgs({ role, agents, model: id.model, effort: id.effort, pluginDir, ...limits })], { profileFile });
    const spec = JSON.stringify({ argv, input: ready.input, output, ms: timeoutSeconds * 1000 });
    const launchEnv = paid ? { ...envFor(unit), ...PAID_ENV } : envFor(unit, mask);
    let launched;
    try {
      launched = await spawn(process.execPath, ['-e', LAUNCHER, spec], {
        env: launchEnv, cwd: unit.clone, timeoutMs: timeoutSeconds * 1000 + LAUNCHER_MARGIN_MS, input: mask,
      });
    } finally {
      rmSync(keyFile, { force: true });
    }
    // Before anything reads the transcript or fails on what the launcher said.
    redact(output, mask);
    let ended;
    try { ended = JSON.parse(launched.stdout); } catch { throw new Stop('the agent launcher failed'); }
    if (ended.spawnError) throw new Stop(`the agent could not be started (${ended.spawnError})`);

    let text = '';
    try { text = readFileSync(output, 'utf8'); } catch { /* no transcript reads as no result */ }
    const { result, modelsSeen } = parseStream(text);
    const wrongModel = (used) => !modelOk(used, id.model);
    if (result === null) {
      // A time-out with no model seen is a stalled API or network, not the model's doing.
      if (!ended.timedOut || modelsSeen.length === 0) return { ...none, modelsSeen, class: 'serving' };
      if (wrongModel(Object.fromEntries(modelsSeen.map((m) => [m, {}])))) return { ...none, modelsSeen, class: 'model-mismatch' };
      return { ...none, modelsSeen, seconds: timeoutSeconds, outcome: 'timeout' };
    }
    const figures = {
      modelsSeen,
      usage: result.usage ?? null,
      usd: usageKnown(result.usage) ? result.total_cost_usd ?? null : null,
      seconds: typeof result.duration_ms === 'number' ? result.duration_ms / 1000 : null,
      turns: result.num_turns ?? null,
      resultText: result.result ?? null,
    };
    // The budget stop is read before the limit and the serving error, which would make it an error that is paid for again on a rerun.
    if (result.subtype === 'error_max_budget_usd') {
      return wrongModel(result.modelUsage ?? {}) ? { ...figures, class: 'model-mismatch' } : { ...figures, outcome: 'budget' };
    }
    if (isLimit(result)) return { limit: true, usd: figures.usd };
    const stop = result.stop_reason;
    if (result.is_error === true && stop !== 'max_tokens' && stop !== 'refusal') return { ...figures, class: 'serving' };
    if (wrongModel(result.modelUsage ?? {})) return { ...figures, class: 'model-mismatch' };
    if (stop === 'max_tokens') return { ...figures, class: 'output-limit' };
    if (stop === 'refusal') return { ...figures, outcome: 'refusal' };

    let graded;
    try {
      graded = gradeRun({
        repo: ready.source, clone: unit.clone, cloneBase: ready.base, kase: { ...kase, setupPaths: ready.setupPaths },
        // The tests run on what the agent wrote, and the agent can write what it was given.
        env: envFor(unit), unit, profileFile, wrap: sandbox.wrap, outputFile: testOutput, mask,
      }).outcome;
    } catch {
      graded = 'setup-failed';
    }
    // `timeout` is the agent's own limit; a test command that passes the grader's limit is a failed one.
    if (graded === 'timeout') graded = 'tests-failed';
    return graded === 'setup-failed' ? { ...figures, class: 'setup' } : { ...figures, outcome: graded };
  }

  // A row is never dropped silently: a held store lock is waited out, and a row that still cannot be written ends the run.
  const record = (append, row) => {
    for (let tries = 1; ; tries += 1) {
      try {
        append(evals, row);
        return;
      } catch (err) {
        if (!String(err?.message).startsWith('lock timeout')) throw err;
        if (tries >= LOCK_TRIES) {
          throw new Stop(`a row was not recorded, the store is locked: case ${row.case}, ${row.model}, ${row.effort}, run ${row.run}`);
        }
      }
    }
  };

  let claudeVersion;
  let summary;

  async function runUnit(job) {
    let attempts = 0;
    const attempt = async (entry) => {
      attempts += 1;
      const box = newUnit();
      try {
        return await startUnit(job, entry, box);
      } finally {
        drop(box.dir);
      }
    };
    const { result, entry } = await chained.run({ id: job.id, attempt });
    const { outcome, class: errorClass, modelsSeen, usage: used, usd, seconds, turns, resultText } = result;
    const row = {
      v: 1, at: new Date().toISOString(), role, roleHash: hash, pluginVersion, claudeVersion, model: job.id.model, modelsSeen,
      effort: job.id.effort, case: job.id.case, run: job.id.run, account: entry.name,
      ...(errorClass ? { class: errorClass } : {
        outcome, status: finalStatus(resultText), fair: typeof job.kase.fair === 'boolean' ? job.kase.fair : null,
      }),
      usage: used, usd, seconds, turns, attempts, cleaned: true,
      // The limits the unit ran under: a higher one alone can turn a `timeout` or a `budget` into a pass.
      unitSeconds: timeoutSeconds, ...(paid ? { unitUsd: budgetUsd } : {}),
    };
    record(errorClass ? appendError : appendResult, row);
    tally(errorClass ? summary.errors : summary.results, errorClass ?? outcome);
  }

  const outside = (tool) => refuse(`${tool} does not run inside the sandbox: nothing was run`);
  try {
    if (due.length > 0) {
      const { failed } = probe(['node', 'npm']);
      if (failed) return outside(failed);
      for (const job of due) {
        const result = checkCase(job);
        checked.set(job.kase.id, result);
        if (STORED_CHECKS.includes(result)) storeCheck(job.kase, result, job.key);
      }
    }
    if (dryRun) return dryReport();
    // The counts and the units are of the cases that are left after the checks.
    const settled = settle();
    if (cases.length === 0) return refuse(left.join('; '));
    const { pending } = settled;
    summary = { ...settled.summary, results: {}, errors: {} };
    const probed = probe(['node', 'npm', claudeBin]);
    if (probed.failed) return outside(probed.failed);
    claudeVersion = probed.version;

    let next = 0;
    let failure = null;
    // The units a worker gave back at the cap: the others take them before the next unit of the list.
    const back = [];
    const worker = async () => {
      while (failure === null) {
        const job = back.shift() ?? (next < pending.length ? pending[next++] : undefined);
        if (job === undefined) return;
        try { await runUnit(job); } catch (err) {
          if (err instanceof SpendStop && err.reason === 'cap') { back.push(job); return; }
          failure ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
    const unrun = back.length + pending.length - next;
    if (failure instanceof ChainExhausted) summary.message = `${LIMIT_NOTE} (tried: ${failure.tried.join(', ')}); run again to finish`;
    else if (failure instanceof Stop || failure instanceof AuthError) summary.message = failure.message;
    else if (failure instanceof SpendStop) summary.message = spendNote(failure, authFile);
    else if (failure !== null) summary.message = `a unit failed (${failure?.code ?? failure?.name ?? 'error'})`;
    else if (unrun > 0) {
      const after = capLeft({ authFile, now });
      summary.message = `${spendNote({ reason: 'cap', cap: after.cap, spent: after.spent }, authFile)}; run again to finish`;
    }
    if (paid) {
      const after = capLeft({ authFile, now });
      summary.spend = `usd ${usdText(after.spent)} of ${usdText(after.cap)}`;
    }
    const skipped = barred.size > 0 ? `not run, ${[...barred].join('; ')}` : null;
    summary.message = [summary.message, skipped, ...left].filter(Boolean).join('; ') || undefined;
    return { code: failure === null && unrun === 0 ? 0 : 1, summary };
  } finally {
    drop(runRoot);
  }
}
