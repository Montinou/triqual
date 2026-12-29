import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { main } from '../cli/eval-matrix-run.mjs';
import { pluginId } from '../cli/lib/brand.mjs';
import { sandboxNote } from '../cli/lib/eval-matrix-agent.mjs';
import { casesDir, loadCases, writeCaseJson } from '../cli/lib/eval-matrix-cases.mjs';
import { readErrors, readResults, roleHash, testOutputPath, transcriptPath } from '../cli/lib/eval-matrix-results.mjs';
import { loadReplayRepos, replayReposPath } from '../cli/lib/eval-matrix-repos.mjs';
import { spawnCapture } from '../cli/lib/eval-judge.mjs';
import { cleanCheckKey } from '../cli/lib/eval-matrix-run.mjs';
import { sandboxAvailable } from '../cli/lib/eval-matrix-sandbox.mjs';
import { personalNames } from '../cli/lib/eval-renders.mjs';

// Invented repository, invented credentials and a fake `claude`. Homes, the evals store, TMPDIR and the git config are all
// temporary: nothing reads the real store, ~/.claude or ~/.config, and no model is called.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cm-matrix-run-')));
const privateTmp = join(root, 'tmp');
mkdirSync(privateTmp);
const savedEnv = { ...process.env };
const S = 'claude-sonnet-5-6';
const O = 'claude-opus-5-6';
const ROLE_TEXT = '---\nname: tdd-implementer\ndescription: "Implements."\nmodel: sonnet\neffort: high\ndisallowedTools: Agent\n---\n\nImplement the brief.\n';

const put = (file, text, mode) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode) chmodSync(file, mode);
  return file;
};

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write('9.9.9 (Claude Code)\\n'); process.exit(0); }
const arg = (name) => argv[argv.indexOf(name) + 1];
const model = arg('--model');
const effort = arg('--effort');
const oauth = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null;
const prompt = fs.readFileSync(0, 'utf8');
const name = /CASE-NAME:(\\S+)/.exec(prompt)[1];
const caseDir = /CASE-DIR:(\\S+)/.exec(prompt)[1];
const plan = JSON.parse(fs.readFileSync(path.join(__dirname, 'plan.json'), 'utf8'));
const mode = plan.byToken?.[oauth] ?? plan.byCase?.[name] ?? plan.byModel?.[model] ?? 'good';
const log = (row) => { try { fs.appendFileSync(path.join(__dirname, 'log.jsonl'), JSON.stringify(row) + '\\n'); } catch {} };
log({
  argv, prompt, model, effort, case: name, token: oauth, cwd: process.cwd(), env: process.env,
  caseNote: fs.existsSync(caseDir + '/files/note.txt'), caseJson: fs.existsSync(caseDir + '/case.json'),
  hasHidden: fs.existsSync('test/b.test.mjs'),
  ownerNote: fs.existsSync('docs/owner.md') ? fs.readFileSync('docs/owner.md', 'utf8') : null,
  caseBrief: fs.existsSync(caseDir + '/files/brief.md') ? fs.readFileSync(caseDir + '/files/brief.md', 'utf8') : null,
  shim: fs.readFileSync(path.join(process.env.PATH.split(':')[0], 'triqual'), 'utf8'),
});
const emit = (line) => process.stdout.write(JSON.stringify(line) + '\\n');
const used = mode === 'other-model' || mode === 'budget-other-model' ? 'claude-opus-5-5' : model;
emit({ type: 'system', subtype: 'init' });
if (mode !== 'stall') emit({ type: 'assistant', message: { model: used, content: [{ type: 'text', text: 'SECRET-BRIEF-MARKER' }] } });
const result = (extra = {}) => emit({
  type: 'result', is_error: false, stop_reason: 'end_turn', result: 'SECRET-BRIEF-MARKER', modelUsage: { [used]: {} },
  usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: plan.usd ?? 0.5, num_turns: 3, duration_ms: 1500, ...extra,
});
const original = () => fs.writeFileSync('src/b.mjs', 'export function mul(a, b) { return a * b; }\\n');
// What Claude Code's Bash tool does: a command in its own process group. It ends on its own after 15 s.
const background = () => {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { detached: true, stdio: 'ignore' });
  child.unref();
  fs.writeFileSync(path.join(__dirname, 'child.pid'), String(child.pid));
};
if (mode === 'child-then-hang') {
  background();
  setInterval(() => {}, 100);
} else if (mode === 'child-then-exit') {
  background();
  original();
  setTimeout(() => result(), 1500);
} else if (mode === 'stall') {
  setInterval(() => {}, 100);
} else if (mode === 'print-env' || mode === 'print-env-then-hang') {
  emit({ type: 'user', message: { content: [{ type: 'tool_result', content: 'OAUTH=' + oauth + ' again ' + oauth }] } });
  if (mode === 'print-env') { original(); result(); } else setInterval(() => {}, 100);
} else if (mode === 'hang') {
  const beat = () => log({ beat: Date.now(), case: name });
  beat();
  setInterval(beat, 100);
} else if (mode === 'limit') {
  result({ is_error: true, api_error: 'usage_limit_reached', result: "You've hit your limit", modelUsage: {} });
} else if (mode === 'serving') {
  result({ is_error: true, result: 'API Error: 529 SECRET-BRIEF-MARKER', modelUsage: {} });
} else if (mode === 'no-result') {
  process.exit(1);
} else if (mode === 'refusal') result({ stop_reason: 'refusal' });
else if (mode === 'max-tokens') { original(); result({ stop_reason: 'max_tokens' }); }
else if (mode === 'no-usage') { original(); result({ modelUsage: undefined }); }
else if (mode === 'nothing') result();
else if (mode === 'blocked') result({ result: 'BLOCKED: the file is missing' });
else if (mode === 'bare-usage') { original(); result({ usage: plan.usage, total_cost_usd: 0 }); }
else if (mode === 'limit-bare-usage') result({ is_error: true, api_error: 'usage_limit_reached', result: "You've hit your limit", usage: plan.usage, total_cost_usd: 0 });
else if (mode === 'budget' || mode === 'budget-other-model') result({ subtype: 'error_max_budget_usd', is_error: true });
else if (mode === 'limit-cost') result({ is_error: true, api_error: 'usage_limit_reached', result: "You've hit your limit", modelUsage: {}, total_cost_usd: 0.7 });
else if (mode === 'helper') {
  // Asks the key helper of its settings twice, as Claude Code would, logs what each call printed and prints it into the stream.
  const ask = () => require('node:child_process').spawnSync('/bin/sh', ['-c', JSON.parse(arg('--settings')).apiKeyHelper], { encoding: 'utf8' }).stdout;
  const got = [ask(), ask()];
  log({ helper: got });
  emit({ type: 'user', message: { content: [{ type: 'tool_result', content: 'HELPER ' + got.join(' AGAIN ') }] } });
  original();
  result();
} else { original(); result(); }
`;

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const commitAll = (cwd, message) => {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
};

let repo; let base; let original; let named; let fakeDir; let realGit;
const gitLog = join(root, 'git.log');
const setupLog = join(root, 'setup.log');

before(() => {
  const gitHome = join(root, 'git-home');
  mkdirSync(gitHome);
  Object.assign(process.env, { HOME: gitHome, XDG_CONFIG_HOME: join(gitHome, 'xdg'), GIT_CONFIG_NOSYSTEM: '1', TMPDIR: privateTmp });
  delete process.env.NODE_TEST_CONTEXT;
  realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  // Every git call of the runner goes through this shim, so a test can count the clones that were made.
  const shimDir = join(root, 'git-shim');
  put(join(shimDir, 'git'), `#!/bin/sh\necho "$@" >> '${gitLog}'\nexec '${realGit}' "$@"\n`, 0o755);
  process.env.PATH = `${shimDir}${delimiter}${savedEnv.PATH}`;
  repo = join(root, 'app');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  put(join(repo, 'src/a.mjs'), 'export function add(a, b) { return a + b; }\n');
  put(join(repo, 'docs/owner.md'), 'Owner: Zelmira Quintanar\n');
  base = commitAll(repo, 'feat: a');
  put(join(repo, 'src/b.mjs'), 'export function mul(a, b) { return a * b; }\n');
  put(join(repo, 'test/b.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { mul } from '../src/b.mjs';",
    "test('mul', () => { assert.equal(mul(2, 3), 6); });",
    '',
  ].join('\n'));
  original = commitAll(repo, 'feat: b');
  // A solution that holds a name, which its hidden test expects.
  put(join(repo, 'src/c.mjs'), "export const owner = () => 'Zelmira Quintanar';\n");
  put(join(repo, 'test/c.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { owner } from '../src/c.mjs';",
    "test('owner', () => { assert.equal(owner(), 'Zelmira Quintanar'); });",
    '',
  ].join('\n'));
  named = commitAll(repo, 'feat: c');
  fakeDir = join(root, 'fake-bin');
  put(join(fakeDir, 'claude'), FAKE_CLAUDE, 0o755);
});

after(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  rmSync(root, { recursive: true, force: true });
});

let seq = 0;
let f;

// The key of a check made now: the installed version, the names list and the repository's entry.
const currentKey = () => cleanCheckKey({
  pluginVersion: '7.7.7', names: personalNames(f.evals), entry: loadReplayRepos(replayReposPath(f.env, f.home)).app,
});

// A case has a current passing check of its cleaned clone unless `over` gives `cleanCheck`, undefined for none.
const addCase = (id, over = {}) => {
  const dir = join(casesDir(f.evals), id);
  put(join(dir, 'files', 'note.txt'), 'a case file\n');
  put(join(dir, 'case.json'), JSON.stringify({
    v: 1, id, role: 'tdd-implementer', repo, repoName: 'app', base, original, fair: true, check: 'pass',
    prompt: `Implement mul in {{WORK}}. CASE-NAME:${id} CASE-DIR:{{CASE}} SECRET-BRIEF-MARKER`,
    hiddenTests: ['test/b.test.mjs'], supportFiles: [], testCommand: 'node --test test/b.test.mjs',
    cleanCheck: { result: 'pass', key: currentKey() }, ...over,
  }));
};
const plan = (p) => put(join(fakeDir, 'plan.json'), JSON.stringify(p));
const chain = (entries, top = {}) => put(f.env.TRIQUAL_EVAL_AUTH_FILE, JSON.stringify({ ...top, chain: entries }));
const OAUTH_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
const sub = (name) => ({ name, env: { [OAUTH_VAR]: `tok-${name}` } });
// A stored check is current for one entry, so the cases that have one are stamped for the new one.
const repos = (entry) => {
  put(replayReposPath(f.env, f.home), JSON.stringify({ app: entry }));
  for (const kase of loadCases(f.evals)) {
    if (kase.cleanCheck) writeCaseJson(kase.dir, { ...kase, cleanCheck: { ...kase.cleanCheck, key: currentKey() } });
  }
};
const SETUP = () => ({ setup: `echo "GIT_DIR=$GIT_DIR OAUTH=$CLAUDE_CODE_OAUTH_TOKEN" >> '${setupLog}'; echo out > setup-output` });

beforeEach(() => {
  const dir = join(root, `t${seq += 1}`);
  const home = join(dir, 'home');
  const pluginDir = join(dir, 'plugin');
  mkdirSync(pluginDir, { recursive: true });
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
    plugins: { [pluginId(home, 'methodology')]: [{ scope: 'user', installPath: pluginDir, version: '7.7.7' }] },
  }));
  f = {
    dir,
    home,
    pluginDir,
    evals: join(dir, 'evals'),
    roleFile: put(join(dir, 'role.md'), ROLE_TEXT),
    wraps: [],
    env: {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      PATH: `${fakeDir}${delimiter}${process.env.PATH}`,
      TRIQUAL_EVALS_DIR: join(dir, 'evals'),
      TRIQUAL_EVAL_AUTH_FILE: join(dir, 'auth.json'),
      GH_TOKEN: 'fake-gh',
      ANTHROPIC_API_KEY: 'fake-key',
      GIT_DIR: join(dir, 'nowhere'),
    },
  };
  chain([{ name: 'api', paid: true, env: { ANTHROPIC_API_KEY: 'paid-key' } }, sub('pro'), sub('work')]);
  repos(SETUP());
  plan({});
  addCase('case-a');
  addCase('case-b');
  for (const file of [gitLog, setupLog, join(fakeDir, 'log.jsonl'), join(fakeDir, 'child.pid')]) rmSync(file, { force: true });
});

const fakeSandbox = (over = {}) => ({
  available: () => true,
  wrap: (argv, { profileFile }) => {
    f.wraps.push({ argv, profileFile, profile: readFileSync(profileFile, 'utf8') });
    return argv;
  },
  ...over,
});

const sink = () => {
  const s = { text: '', write(chunk) { s.text += chunk; return true; } };
  return s;
};

const run = async (flags = {}, deps = {}) => {
  const all = { role: 'tdd-implementer', models: `${S},${O}`, efforts: 'low,high', 'role-file': f.roleFile, ...flags };
  const argv = Object.entries(all).flatMap(([k, v]) => {
    if (v === undefined) return [];
    return v === true ? [`--${k}`] : [`--${k}`, String(v)];
  });
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env: f.env, cwd: f.dir, stdout, stderr, sandbox: fakeSandbox(), ...deps });
  return { code, out: stdout.text + stderr.text, stdout: stdout.text, stderr: stderr.text };
};

const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const claudeLog = () => lines(join(fakeDir, 'log.jsonl')).map((l) => JSON.parse(l));
const calls = () => claudeLog().filter((r) => r.argv);
const clonesMade = () => lines(gitLog).filter((l) => l.includes('checkout -q --detach')).length;
const transcripts = () => {
  const dir = join(f.evals, 'matrix', 'transcripts');
  return existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [];
};
const one = { models: S, efforts: 'low', cases: 'case-a' };

test('2 models x 2 efforts x 2 cases write 8 rows and 8 transcripts, and a rerun writes 0', async () => {
  const first = await run();
  assert.equal(first.code, 0, first.out);
  const rows = readResults(f.evals);
  assert.equal(rows.length, 8);
  assert.equal(transcripts().length, 8);
  assert.equal(clonesMade(), 8);
  for (const file of transcripts()) assert.equal(statSync(file).mode & 0o777, 0o600);
  const { at, ...row } = rows.find((r) => r.model === S && r.effort === 'low' && r.case === 'case-a');
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.deepEqual(row, {
    v: 1, role: 'tdd-implementer', roleHash: roleHash(ROLE_TEXT), pluginVersion: '7.7.7', claudeVersion: '9.9.9 (Claude Code)',
    model: S, modelsSeen: [S], effort: 'low', case: 'case-a', run: 1, account: 'pro', outcome: 'pass', status: null, fair: true,
    usage: { input_tokens: 10, output_tokens: 5 }, usd: 0.5, seconds: 1.5, turns: 3, attempts: 1, cleaned: true, unitSeconds: 2400,
  });
  assert.equal(readErrors(f.evals).length, 0);
  // fresh units, removed afterwards, and clones beside no other clone
  assert.equal(new Set(calls().map((c) => c.cwd)).size, 8);
  assert.deepEqual(readdirSync(privateTmp), ['triqual-matrix']);
  assert.deepEqual(readdirSync(join(privateTmp, 'triqual-matrix')), []);
  const c = calls()[0];
  assert.deepEqual([c.caseNote, c.caseJson, c.hasHidden], [true, false, false]);
  assert.match(c.shim, /triqual disabled/);
  assert.equal(c.argv[c.argv.indexOf('--plugin-dir') + 1], f.pluginDir);
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, 'tok-pro');
  for (const key of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'GIT_DIR', 'TRIQUAL_EVALS_DIR']) assert.equal(key in c.env, false, key);
  assert.deepEqual(lines(setupLog), Array(8).fill('GIT_DIR= OAUTH='));
  // claude is launched by its absolute path
  assert.ok(f.wraps.some((w) => w.argv[0] === realpathSync(join(fakeDir, 'claude')) && w.argv[1] === '-p'));

  rmSync(join(fakeDir, 'log.jsonl'), { force: true });
  const second = await run();
  assert.equal(second.code, 0, second.out);
  assert.equal(readResults(f.evals).length, 8);
  assert.equal(calls().length, 0);
  assert.match(second.stdout, /already done 8/);
});

test('--runs adds the runs of the range', async () => {
  assert.equal((await run({ ...one, runs: '2-3' })).code, 0);
  assert.deepEqual(readResults(f.evals).map((r) => r.run).sort(), [2, 3]);
});

test('another model is an error with modelsSeen, not a result, and a rerun tries it again', async () => {
  plan({ byCase: { 'case-a': 'other-model', 'case-b': 'no-usage' } });
  const flags = { models: S, efforts: 'low' };
  assert.equal((await run(flags)).code, 0);
  assert.equal(readResults(f.evals).length, 0);
  const errors = readErrors(f.evals).sort((a, b) => a.case.localeCompare(b.case));
  assert.deepEqual(errors.map((e) => [e.case, e.class, e.modelsSeen]), [
    ['case-a', 'model-mismatch', ['claude-opus-5-5']], ['case-b', 'model-mismatch', [S]],
  ]);
  plan({});
  assert.equal((await run(flags)).code, 0);
  assert.equal(readResults(f.evals).length, 2);
});

test('a timeout and a refusal are results with their own outcome', async () => {
  plan({ byCase: { 'case-a': 'hang', 'case-b': 'refusal' } });
  const r = await run({ models: S, efforts: 'low' }, { timeoutSeconds: 2 });
  assert.equal(r.code, 0, r.out);
  const rows = readResults(f.evals).sort((a, b) => a.case.localeCompare(b.case));
  assert.deepEqual(rows.map((x) => [x.case, x.outcome, x.usd, x.turns, x.seconds]), [
    ['case-a', 'timeout', null, null, 2], ['case-b', 'refusal', 0.5, 3, 1.5],
  ]);
  assert.equal(rows[0].usage, null);
});

test('the grade decides pass, tests-failed and no-change, setup output is not a change', async () => {
  plan({ byCase: { 'case-a': 'nothing' } });
  addCase('case-b', { testCommand: 'false' });
  assert.equal((await run({ models: S, efforts: 'low' })).code, 0);
  const rows = readResults(f.evals).sort((a, b) => a.case.localeCompare(b.case));
  assert.deepEqual(rows.map((r) => r.outcome), ['no-change', 'tests-failed']);
});

test('a graded unit leaves its test output in a private file of its own, outside the transcripts; an ungraded unit leaves none', async () => {
  plan({ byCase: { 'case-a': 'nothing' } });
  addCase('case-b', { testCommand: 'echo GRADER-SAYS-NO; echo printed tok-pro >&2; false' });
  assert.equal((await run({ models: S, efforts: 'low' })).code, 0);
  const [a, b] = readResults(f.evals).sort((x, y) => x.case.localeCompare(y.case));
  assert.deepEqual([a.outcome, b.outcome], ['no-change', 'tests-failed']);
  const kept = testOutputPath(f.evals, b);
  assert.equal(dirname(kept), join(f.evals, 'matrix', 'test-output'));
  const text = readFileSync(kept, 'utf8');
  assert.match(text, /^GRADER-SAYS-NO$/m);
  assert.match(text, /^printed \[credential removed\]$/m);
  assert.equal(statSync(kept).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(kept)).mode & 0o777, 0o700);
  assert.equal(existsSync(testOutputPath(f.evals, a)), false);
  assert.equal(transcripts().length, 2);
});

test('a rerun of a unit replaces the test output an earlier attempt left', async () => {
  addCase('case-a', { testCommand: 'echo SECOND-ATTEMPT; false' });
  const stale = testOutputPath(f.evals, { role: 'tdd-implementer', roleHash: roleHash(ROLE_TEXT), model: S, effort: 'low', case: 'case-a', run: 1 });
  put(stale, 'FIRST-ATTEMPT\n', 0o600);
  assert.equal((await run(one)).code, 0);
  assert.equal(readFileSync(stale, 'utf8').includes('FIRST-ATTEMPT'), false);
  assert.match(readFileSync(stale, 'utf8'), /^SECOND-ATTEMPT$/m);
});

test('a rerun that fails before the agent starts leaves no test output and no transcript of an earlier attempt', async () => {
  addCase('case-a', { original: 'f'.repeat(40) });
  const id = { role: 'tdd-implementer', roleHash: roleHash(ROLE_TEXT), model: S, effort: 'low', case: 'case-a', run: 1 };
  const stale = [testOutputPath(f.evals, id), transcriptPath(f.evals, id)];
  for (const file of stale) put(file, 'FIRST-ATTEMPT\n', 0o600);
  assert.equal((await run(one)).code, 0);
  assert.deepEqual(readErrors(f.evals).map((e) => `${e.case} ${e.class}`), ['case-a setup']);
  assert.deepEqual(stale.filter((file) => existsSync(file)), []);
});

test('setup runs with the PATH of its unit, whose first entry is the unit bin the agent and the tests get', async () => {
  // A tool that setup installs into the first PATH entry is then found by the agent and by the hidden tests.
  repos({ setup: `printf '%s\n' "$PATH" >> '${setupLog}'; test -x "\${PATH%%:*}/test-lock" && echo shim >> '${setupLog}'` });
  assert.equal((await run(one)).code, 0);
  const [path, shim] = lines(setupLog);
  assert.equal(shim, 'shim');
  // The whole PATH is the agent's, not the unit bin put before the caller's PATH.
  assert.equal(path, calls()[0].env.PATH);
  const first = path.split(delimiter)[0];
  assert.match(first, /\/unit\/bin$/);
  assert.ok(!first.startsWith(fakeDir));
});

test('max_tokens, a serving error and a failed setup go to errors.jsonl', async () => {
  plan({ byCase: { 'case-a': 'max-tokens', 'case-b': 'serving', 'case-c': 'no-result' } });
  addCase('case-c');
  addCase('case-d', { repoName: 'unlisted' });
  addCase('case-e', { original: 'f'.repeat(40) });
  addCase('case-f', { prompt: undefined });
  const r = await run({ models: S, efforts: 'low' });
  assert.equal(r.code, 0, r.out);
  assert.equal(readResults(f.evals).length, 0);
  assert.deepEqual(readErrors(f.evals).map((e) => `${e.case} ${e.class}`).sort(), [
    'case-a output-limit', 'case-b serving', 'case-c serving', 'case-d setup', 'case-e setup', 'case-f setup',
  ]);
  assert.equal(calls().length, 3);

  rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
  rmSync(join(fakeDir, 'log.jsonl'), { force: true });
  repos({ setup: 'false' });
  assert.equal((await run(one)).code, 0);
  assert.deepEqual(readErrors(f.evals).map((e) => e.class), ['setup']);
  assert.equal(calls().length, 0);
});

test('a limit moves to the next entry; all limited exits 1', async () => {
  plan({ byToken: { 'tok-pro': 'limit' } });
  const flags = { models: S, efforts: 'low', concurrency: 1 };
  assert.equal((await run(flags)).code, 0);
  assert.deepEqual(readResults(f.evals).map((r) => [r.account, r.attempts, r.outcome]), [['work', 2, 'pass'], ['work', 1, 'pass']]);
  assert.equal(calls().filter((c) => c.token === 'tok-pro').length, 1);
  assert.equal(new Set(calls().map((c) => c.cwd)).size, 3);

  rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
  plan({ byToken: { 'tok-pro': 'limit', 'tok-work': 'limit' } });
  const r = await run(flags);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /usage limit.*pro, work/);
  assert.equal(readResults(f.evals).length, 0);
  assert.equal(readErrors(f.evals).length, 0);
});

test('no usable subscription entry, no sandbox or an alias is refused before any clone', async () => {
  const refused = async (flags, deps, code, pattern) => {
    const r = await run(flags, deps);
    assert.equal(r.code, code, r.out);
    assert.match(r.stderr, pattern);
  };
  await refused({ models: 'sonnet' }, {}, 2, /full model id/);
  await refused({ models: 'claude-sonnet' }, {}, 2, /full model id/);
  await refused({ efforts: 'huge' }, {}, 2, /effort/);
  await refused({ runs: '2-1' }, {}, 2, /--runs/);
  await refused({ concurrency: '0' }, {}, 2, /--concurrency/);
  await refused({ cases: 'nope' }, {}, 2, /unknown case nope/);
  await refused({}, { sandbox: fakeSandbox({ available: () => false }) }, 1, /sandbox/);
  chain([{ name: 'api', paid: true, env: { ANTHROPIC_API_KEY: 'paid-key' } }, { name: 'key', env: { ANTHROPIC_API_KEY: 'k' } }]);
  await refused({}, {}, 1, /subscription/);
  rmSync(f.env.TRIQUAL_EVAL_AUTH_FILE);
  await refused({}, {}, 1, /subscription/);
  chain([{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: { file: join(f.dir, 'absent') } } }]);
  await refused({}, {}, 1, /pro: CLAUDE_CODE_OAUTH_TOKEN/);
  chain([sub('pro')]);
  rmSync(join(f.home, '.claude'), { recursive: true });
  await refused({}, {}, 1, /methodology plugin/);
  assert.equal(clonesMade(), 0);
  assert.equal(calls().length, 0);
});

test('node or npm failing under the profile is exit 1 with no clone', async () => {
  for (const tool of ['node', 'npm']) {
    const wrap = (argv) => (argv[0] === tool ? ['/usr/bin/false'] : argv);
    const r = await run({}, { sandbox: fakeSandbox({ wrap }) });
    assert.equal(r.code, 1, r.out);
    assert.match(r.stderr, new RegExp(`${tool} does not run inside the sandbox`));
  }
  assert.equal(clonesMade(), 0);
  assert.equal(calls().length, 0);
});

test('grading runs through the sandbox without the credential', async () => {
  const seen = join(f.dir, 'grade-env.json');
  addCase('case-a', { testCommand: `node -e 'require("fs").writeFileSync("${seen}", JSON.stringify(process.env))' && node --test test/b.test.mjs` });
  const caller = { DATABASE_URL: 'fake-database', GITHUB_PAT: 'fake-pat', NODE_OPTIONS: '--no-warnings', NODE_ENV: 'fake-mode' };
  Object.assign(f.env, caller);
  assert.equal((await run(one)).code, 0);
  assert.equal(readResults(f.evals)[0].outcome, 'pass');
  const env = JSON.parse(readFileSync(seen, 'utf8'));
  for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'GH_TOKEN', 'GIT_DIR', ...Object.keys(caller)]) {
    assert.equal(key in env, false, key);
  }
  assert.equal(env.PATH.split(delimiter)[0], join(dirname(env.HOME), 'bin'));
  const shell = f.wraps.find((w) => w.argv[0] === '/bin/sh');
  const agent = f.wraps.find((w) => w.argv[1] === '-p');
  assert.ok(shell && f.wraps.some((w) => w.argv[0] === 'git'));
  assert.equal(shell.profileFile, agent.profileFile);
  // the profile file is outside the unit root; the account's home, the parent of every run's root, the evals store and the
  // source repository are closed
  assert.equal(dirname(env.HOME), join(dirname(agent.profileFile), 'unit'));
  for (const path of [userInfo().homedir, join(privateTmp, 'triqual-matrix'), f.evals, repo, f.home]) {
    assert.ok(agent.profile.includes(JSON.stringify(realpathSync(existsSync(path) ? path : dirname(path)))), basename(path));
  }
});

test('the order of combinations rotates from case to case', async () => {
  addCase('case-c');
  assert.equal((await run({ concurrency: 1 })).code, 0);
  const order = (name) => calls().filter((c) => c.case === name).map((c) => `${c.model} ${c.effort}`);
  const combos = [`${S} low`, `${S} high`, `${O} low`, `${O} high`];
  assert.deepEqual(order('case-a'), combos);
  assert.deepEqual(order('case-b'), [...combos.slice(1), combos[0]]);
  assert.deepEqual(order('case-c'), [...combos.slice(2), ...combos.slice(0, 2)]);
});

test('dry-run prints units, cases per repository and the noise floor, and starts nothing', async () => {
  addCase('case-c', { repoName: 'other' });
  addCase('case-d', { fair: false });
  addCase('case-e', { fair: undefined });
  rmSync(f.env.TRIQUAL_EVAL_AUTH_FILE);
  const r = await run({ 'dry-run': true, runs: '1-3' }, { sandbox: fakeSandbox({ available: () => false }) });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.stdout, 'units 36, already done 0\ncases app 2\ncases other 1\nnoise floor 0.333\n');
  assert.equal(clonesMade(), 0);
  assert.equal(calls().length, 0);
  assert.equal(existsSync(join(f.evals, 'matrix')), false);
});

test('complex-implementer uses the tdd-implementer cases, and the role file defaults to the checkout', async () => {
  const r = await run({ role: 'complex-implementer', 'role-file': undefined, 'dry-run': true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /units 8,/);
  const none = await run({ role: 'no-such-role', 'role-file': undefined, 'dry-run': true });
  assert.equal(none.code, 2);
  assert.match(none.stderr, /--role-file/);
});

test('output holds counts and ids only', async () => {
  plan({ byCase: { 'case-b': 'serving' } });
  const r = await run({ models: S, efforts: 'low' });
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /SECRET-BRIEF-MARKER|tok-pro|feat: /);
  assert.equal(r.stdout, 'units 2: run 2, already done 0\nresults pass 1\nerrors serving 1\n');
  assert.equal(readErrors(f.evals)[0].cleaned, true);
});

test('an agent keeps its time limit while another unit is graded', async () => {
  // grading is synchronous: case-a's test command blocks the runner for longer than case-b's agent may run
  addCase('case-a', { testCommand: 'sleep 6 && node --test test/b.test.mjs' });
  plan({ byCase: { 'case-b': 'hang' } });
  const r = await run({ models: S, efforts: 'low', concurrency: 2 }, { timeoutSeconds: 2 });
  assert.equal(r.code, 0, r.out);
  const beats = claudeLog().filter((x) => x.beat).map((x) => x.beat);
  assert.ok(beats.at(-1) - beats[0] < 4000, `ran ${beats.at(-1) - beats[0]} ms`);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome).sort(), ['pass', 'timeout']);
});

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const gone = async (pid) => {
  for (let i = 0; i < 20 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
};
const childPid = () => Number(readFileSync(join(fakeDir, 'child.pid'), 'utf8'));

test('the time limit also ends a detached child of the agent', async () => {
  plan({ byCase: { 'case-a': 'child-then-hang' } });
  const r = await run(one, { timeoutSeconds: 2 });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['timeout']);
  assert.equal(await gone(childPid()), true, 'the detached child outlived the time limit');
});

test('a detached child of an agent that exits is ended before the grade', async () => {
  // the test command passes only when the child is already gone while the grade runs
  const pidFile = join(fakeDir, 'child.pid');
  addCase('case-a', { testCommand: `! kill -0 "$(cat '${pidFile}')" 2>/dev/null && node --test test/b.test.mjs` });
  plan({ byCase: { 'case-a': 'child-then-exit' } });
  const r = await run(one);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass']);
  assert.equal(await gone(childPid()), true, 'the detached child outlived the agent');
});

test('a row is not lost while the store lock is held', async () => {
  const lock = put(join(f.evals, 'matrix', 'results.jsonl.lock'), 'another run\n');
  const release = spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").unlinkSync(process.argv[1]), 5000)', lock], { stdio: 'ignore' });
  const r = await run(one);
  release.kill();
  assert.equal(r.code, 0, r.out);
  assert.equal(readResults(f.evals).length, 1);
});

test('the real sandbox checks a case and runs a unit end to end', { skip: !sandboxAvailable() }, async () => {
  addCase('case-a', { cleanCheck: undefined });
  const r = await run(one, { sandbox: undefined });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readResults(f.evals).map((x) => [x.outcome, x.modelsSeen]), [['pass', [S]]]);
  assert.equal(transcripts().length, 1);
  assert.match(readFileSync(transcripts()[0], 'utf8'), /"type":"result"/);
  assert.equal(JSON.parse(readFileSync(join(casesDir(f.evals), 'case-a', 'case.json'), 'utf8')).cleanCheck.result, 'pass');
});

test('a stall before the first assistant line is a serving error, and a rerun tries it again', async () => {
  plan({ byCase: { 'case-a': 'stall' } });
  const r = await run(one, { timeoutSeconds: 2 });
  assert.equal(r.code, 0, r.out);
  assert.equal(readResults(f.evals).length, 0);
  assert.deepEqual(readErrors(f.evals).map((e) => [e.class, e.modelsSeen]), [['serving', []]]);
  plan({});
  assert.equal((await run(one)).code, 0);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass']);
});

test('the credential is removed from the stored transcript on every path', async () => {
  const check = (label) => {
    const [file] = transcripts();
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /tok-pro/, label);
    assert.match(text, /\[credential removed\]/, label);
    assert.equal(statSync(file).mode & 0o777, 0o600, label);
    rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
  };
  for (const [mode, timeoutSeconds] of [['print-env'], ['print-env-then-hang', 2]]) {
    plan({ byCase: { 'case-a': mode } });
    const r = await run(one, { timeoutSeconds });
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /tok-pro/);
    check(mode);
  }
  // a launcher that fails after the agent wrote
  const broken = async (bin, args) => {
    writeFileSync(JSON.parse(args.at(-1)).output, 'printed tok-pro\n', { mode: 0o600 });
    return { code: 1, stdout: '' };
  };
  const r = await run(one, { spawn: broken });
  assert.equal(r.code, 1, r.out);
  assert.match(r.stderr, /launcher failed/);
  assert.doesNotMatch(r.out, /tok-pro/);
  check('launcher failure');
});

// Runs `body` with the grader's 600 s limit cut to 1 s for the one test command that holds `marker`.
const withShortGraderLimit = async (marker, body) => {
  const cp = createRequire(import.meta.url)('node:child_process');
  const actual = cp.spawnSync;
  cp.spawnSync = (file, args, options) => (
    args?.[3] === '600000' && args[2].includes(marker) ? actual(file, [...args.slice(0, 3), '1000'], options) : actual(file, args, options));
  syncBuiltinESMExports();
  try { return await body(); } finally {
    cp.spawnSync = actual;
    syncBuiltinESMExports();
  }
};

test('a test command that passes the grader limit is tests-failed, not the agent timeout', async () => {
  addCase('case-a', { testCommand: 'sleep 5 # SLOW-SUITE' });
  const r = await withShortGraderLimit('SLOW-SUITE', () => run(one));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readResults(f.evals).map((x) => [x.outcome, x.seconds, x.usd]), [['tests-failed', 1.5, 0.5]]);
});

test('a clone whose Claude settings can move the run elsewhere is a setup error and never starts', async () => {
  const fixture = join(f.dir, 'settings.json');
  const value = 'VALUE-MARKER';
  const attempt = async (name, content) => {
    put(fixture, content);
    repos({ setup: `mkdir -p .claude && cp '${fixture}' .claude/${name}` });
    rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
    rmSync(join(fakeDir, 'log.jsonl'), { force: true });
    const r = await run(one);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /VALUE-MARKER/);
    return r;
  };
  const refused = [
    ['settings.json', JSON.stringify({ apiKeyHelper: value }), 'sets apiKeyHelper'],
    ['settings.local.json', JSON.stringify({ env: { ANTHROPIC_BASE_URL: value } }), 'sets env.ANTHROPIC_BASE_URL'],
    ['settings.json', JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: value } }), 'sets env.CLAUDE_CODE_USE_BEDROCK'],
    ['settings.local.json', JSON.stringify({ env: { [OAUTH_VAR]: value } }), `sets env.${OAUTH_VAR}`],
    ['settings.json', `{ ${value}`, 'cannot be read as JSON'],
  ];
  for (const [name, content, said] of refused) {
    const r = await attempt(name, content);
    assert.equal(calls().length, 0, said);
    assert.equal(readResults(f.evals).length, 0, said);
    assert.deepEqual(readErrors(f.evals).map((e) => e.class), ['setup'], said);
    assert.ok(r.stderr.includes(`case case-a: .claude/${name} ${said}`), r.stderr);
  }
  const harmless = await attempt('settings.json', JSON.stringify({ env: { LOG_LEVEL: 'debug' }, permissions: {} }));
  assert.equal(harmless.stderr, '');
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass']);
});

test('a unit cannot read what another run left behind', { skip: !sandboxAvailable() }, async () => {
  // where an interrupted run leaves its unit: under the root of that run
  assert.equal((await run(one, { sandbox: undefined })).code, 0);
  assert.equal((await run({ ...one, runs: '2-2' })).code, 0);
  const { cwd } = calls().at(-1);
  const left = put(join(cwd, 'answer.txt'), 'left behind\n');
  // own file readable, the other run's file not
  addCase('case-a', { testCommand: `cat src/a.mjs > /dev/null && ! cat '${left}' > /dev/null 2>&1 && node --test test/b.test.mjs` });
  assert.equal((await run({ ...one, runs: '3-3' }, { sandbox: undefined })).code, 0);
  rmSync(dirname(dirname(dirname(cwd))), { recursive: true, force: true });
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass', 'pass', 'pass']);
});

test('a case whose brief is not there is not run, and its id is printed', async () => {
  const outside = put(join(f.dir, 'outside.md'), 'x\n');
  const guide = put(join(f.pluginDir, 'skills', 'guide.md'), 'x\n');
  const told = (id, text) => addCase(id, { prompt: `${text} CASE-NAME:${id} CASE-DIR:{{CASE}}` });
  told('case-c', 'Read your task brief first: /nowhere/briefs/task.md');
  told('case-d', `Read ${outside}.`);
  told('case-e', `Read ${guide}, {{WORK}}/notes.md and {{CASE}}/files/brief.md.`);
  const r = await run({ models: S, efforts: 'low' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(calls().map((c) => c.case).sort(), ['case-a', 'case-b', 'case-e']);
  assert.match(r.stderr, /not run, a brief the prompt names is not there: case case-c, case-d/);
  assert.doesNotMatch(r.out, /nowhere|outside\.md/);
  const made = clonesMade();
  const named = await run({ ...one, cases: 'case-c' });
  assert.equal(named.code, 1, named.out);
  assert.match(named.stderr, /a brief the prompt names is not there: case case-c/);
  assert.equal(clonesMade(), made);
});

test('the prompt and every copied case file are filled, test-lock included', async () => {
  const lock = 'node /nowhere/methodology/1.16.0/skills/executing-plans/scripts/test-lock -- npm test';
  addCase('case-a', { prompt: `Run ${lock} CASE-NAME:case-a CASE-DIR:{{CASE}}` });
  put(join(casesDir(f.evals), 'case-a', 'files', 'brief.md'), `Add it in {{WORK}}/src/x.mjs, then ${lock}\n`);
  assert.equal((await run(one)).code, 0);
  const [c] = calls();
  const shim = `node ${join(dirname(c.env.HOME), 'bin', 'test-lock')} -- npm test`;
  assert.ok(c.prompt.startsWith(`Run ${shim} CASE-NAME:case-a`), c.prompt);
  assert.equal(c.caseBrief, `Add it in ${c.cwd}/src/x.mjs, then ${shim}\n`);
});

test('the prompt ends with the note that says where the sandbox lets a run write', async () => {
  assert.equal((await run(one)).code, 0);
  const [c] = calls();
  assert.ok(c.prompt.endsWith(`\n\n${sandboxNote(dirname(c.env.HOME))}\n`), c.prompt);
});

test('the default case set is every fair case with a passing check, and the others are counted', async () => {
  addCase('case-c', { check: undefined });
  addCase('case-d', { check: 'fails-at-original' });
  const r = await run({ 'dry-run': true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /^units 8,/);
  assert.match(r.stderr, /2 fair case\(s\) left out: no passing check/);
  const named = await run({ 'dry-run': true, cases: 'case-c,case-d' });
  assert.match(named.stdout, /^units 8,/);
  assert.equal(named.stderr, '');
});

test('the credential is never in clear in the transcript of a runner that is interrupted mid-unit', async () => {
  plan({ byCase: { 'case-a': 'print-env-then-hang' } });
  const runner = put(join(f.dir, 'runner.mjs'), [
    `import { main } from ${JSON.stringify(new URL('../cli/eval-matrix-run.mjs', import.meta.url).href)};`,
    'const sandbox = { available: () => true, wrap: (argv) => argv };',
    'process.exitCode = await main(process.argv.slice(2), { sandbox });',
    '',
  ].join('\n'));
  const argv = [runner, '--role', 'tdd-implementer', '--models', S, '--efforts', 'low', '--cases', 'case-a', '--role-file', f.roleFile];
  const env = { ...f.env, TMPDIR: privateTmp, GIT_CONFIG_NOSYSTEM: '1' };
  const written = () => transcripts().map((file) => readFileSync(file, 'utf8')).join('');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
    const child = spawn(process.execPath, argv, { env, cwd: f.dir, detached: true, stdio: 'ignore' });
    const exited = new Promise((done) => child.on('exit', done));
    try {
      for (let i = 0; i < 200 && !written().includes('OAUTH='); i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.match(written(), /OAUTH=/, 'the agent wrote');
      assert.doesNotMatch(written(), /tok-pro/, `${signal}: while the agent runs`);
    } finally {
      process.kill(-child.pid, signal);
      await exited;
    }
    assert.doesNotMatch(written(), /tok-pro/, signal);
    assert.match(written(), /\[credential removed\]/, signal);
  }
});

test('the credential is never in clear in the test output of a runner that is killed while the hidden tests run', async () => {
  const started = join(f.dir, 'tests-started');
  addCase('case-a', { testCommand: `echo printed tok-pro; touch '${started}'; sleep 2; false` });
  const runner = put(join(f.dir, 'runner.mjs'), [
    `import { main } from ${JSON.stringify(new URL('../cli/eval-matrix-run.mjs', import.meta.url).href)};`,
    'const sandbox = { available: () => true, wrap: (argv) => argv };',
    'process.exitCode = await main(process.argv.slice(2), { sandbox });',
    '',
  ].join('\n'));
  const argv = [runner, '--role', 'tdd-implementer', '--models', S, '--efforts', 'low', '--cases', 'case-a', '--role-file', f.roleFile];
  const env = { ...f.env, TMPDIR: privateTmp, GIT_CONFIG_NOSYSTEM: '1' };
  const kept = testOutputPath(f.evals, { role: 'tdd-implementer', roleHash: roleHash(ROLE_TEXT), model: S, effort: 'low', case: 'case-a', run: 1 });
  const until = async (seen) => {
    for (let i = 0; i < 300 && !seen(); i += 1) await new Promise((r) => setTimeout(r, 100));
  };
  const child = spawn(process.execPath, argv, { env, cwd: f.dir, stdio: 'ignore' });
  const exited = new Promise((done) => child.on('exit', done));
  try {
    await until(() => existsSync(started));
    assert.ok(existsSync(started), 'the hidden tests started');
  } finally {
    // The runner alone, with no chance to tidy up: what it started goes on and writes the file.
    child.kill('SIGKILL');
    await exited;
  }
  await until(() => existsSync(kept));
  const text = readFileSync(kept, 'utf8');
  assert.doesNotMatch(text, /tok-pro/);
  assert.match(text, /^printed \[credential removed\]$/m);
});

test('a graded row carries how the arm ended and the label its case had; an error row carries neither', async () => {
  plan({ byCase: { 'case-a': 'blocked', 'case-b': 'hang', 'case-e': 'other-model' } });
  addCase('case-c', { fair: undefined });
  addCase('case-d', { fair: false });
  addCase('case-e');
  const r = await run({ models: S, efforts: 'low', cases: 'case-a,case-b,case-c,case-d,case-e' }, { timeoutSeconds: 2 });
  assert.equal(r.code, 0, r.out);
  const rows = readResults(f.evals).sort((a, b) => a.case.localeCompare(b.case));
  assert.deepEqual(rows.map((x) => [x.case, x.status, x.fair]), [
    ['case-a', 'BLOCKED', true], ['case-b', null, true], ['case-c', null, null], ['case-d', null, false],
  ]);
  const [failed] = readErrors(f.evals);
  assert.deepEqual(['status' in failed, 'fair' in failed], [false, false]);
});

test('a case cleaning would change is not run, and is reported wherever a lost brief is', async () => {
  put(join(f.evals, 'review', 'names.txt'), 'Zelmira Quintanar\n');
  addCase('case-c');
  put(join(casesDir(f.evals), 'case-c', 'files', 'brief.md'), 'For Zelmira Quintanar.\n');
  const said = /not run, cleaning would change the prompt or a brief: case case-c/;
  const flags = { models: S, efforts: 'low' };
  assert.match((await run({ ...flags, 'dry-run': true })).stderr, said);
  const only = await run({ ...flags, cases: 'case-c' });
  assert.equal(only.code, 1);
  assert.match(only.stderr, said);
  assert.equal(calls().length, 0);
  const all = await run(flags);
  assert.equal(all.code, 0, all.out);
  assert.match(all.stderr, said);
  assert.deepEqual(readResults(f.evals).map((x) => x.case).sort(), ['case-a', 'case-b']);
});

test('a names list that cannot be read refuses the run before any model', async () => {
  mkdirSync(join(f.evals, 'review', 'names.txt'), { recursive: true });
  for (const flags of [{}, { 'dry-run': true }]) {
    const r = await run(flags);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /renders: the names list cannot be read/);
  }
  assert.equal(calls().length, 0);
});

// The names list of the store; the standard cases are stamped again for it.
const listNames = (text = 'Zelmira Quintanar\n') => {
  put(join(f.evals, 'review', 'names.txt'), text);
  addCase('case-a');
  addCase('case-b');
};
const addNamedCase = () => addCase('case-n', {
  base: original, original: named, hiddenTests: ['test/c.test.mjs'], testCommand: 'node --test test/c.test.mjs', cleanCheck: undefined,
});
const caseFile = (id) => join(casesDir(f.evals), id, 'case.json');
const caseDoc = (id) => JSON.parse(readFileSync(caseFile(id), 'utf8'));
const notRun = (result, id) => new RegExp(`not run, ${result} on the cleaned clone: case ${id}(;|\n)`);
const both = { models: S, efforts: 'low' };

test('the key of a check is 12 hex characters of the version, the names and the entry', () => {
  const entry = { setup: 'true', timeoutSeconds: 600 };
  const key = cleanCheckKey({ pluginVersion: '7.7.7', names: ['Zelmira Quintanar'], entry });
  const text = JSON.stringify(['7.7.7', ['Zelmira Quintanar'], entry]);
  assert.equal(key, createHash('sha256').update(text).digest('hex').slice(0, 12));
});

test('a case the cleaning breaks is stored, named and not run, and is checked again only when the names change', async () => {
  listNames();
  addNamedCase();
  const first = await run(both);
  assert.equal(first.code, 0, first.out);
  assert.match(first.stderr, notRun('fails-at-original', 'case-n'));
  assert.match(first.stdout, /^units 2: run 2, /);
  const doc = caseDoc('case-n');
  assert.deepEqual([doc.cleanCheck, doc.fair, doc.check], [{ result: 'fails-at-original', key: currentKey() }, true, 'pass']);
  assert.deepEqual(calls().map((c) => c.case).sort(), ['case-a', 'case-b']);
  assert.equal(readErrors(f.evals).length, 0);
  // two clones of the check and one for each agent
  assert.equal(clonesMade(), 4);

  const second = await run(both);
  assert.equal(second.code, 0, second.out);
  assert.match(second.stderr, notRun('fails-at-original', 'case-n'));
  assert.equal(clonesMade(), 4);

  // the cases whose units are all recorded are not checked, though their stored key is no longer current
  put(join(f.evals, 'review', 'names.txt'), 'Zelmira Quintanar\nQuintanar Zelmira\n');
  const third = await run(both);
  assert.equal(third.code, 0, third.out);
  assert.equal(clonesMade(), 6);
  assert.equal(caseDoc('case-n').cleanCheck.key, currentKey());

  const only = await run({ ...both, cases: 'case-n' });
  assert.equal(only.code, 1, only.out);
  assert.match(only.stderr, notRun('fails-at-original', 'case-n'));
  assert.equal(clonesMade(), 6);
  assert.equal(calls().length, 2);
});

test('a case that passes its check runs on a cleaned clone, and what was written to it during the check stays', async () => {
  put(join(f.evals, 'review', 'names.txt'), 'Zelmira Quintanar\n');
  // adds a key to case.json the first time the test command runs, which is during the check
  const add = put(join(f.dir, 'add.cjs'), [
    "const fs = require('node:fs');",
    'const [file, mark] = process.argv.slice(2);',
    'if (!fs.existsSync(mark)) {',
    "  fs.writeFileSync(mark, '');",
    "  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), added: 'during' }));",
    '}',
    '',
  ].join('\n'));
  addCase('case-a', {
    testCommand: `node '${add}' '${caseFile('case-a')}' '${join(f.dir, 'added')}' && node --test test/b.test.mjs`, cleanCheck: undefined,
  });
  const r = await run(one);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.stderr, '');
  const doc = caseDoc('case-a');
  assert.deepEqual([doc.added, doc.cleanCheck], ['during', { result: 'pass', key: currentKey() }]);
  const [c] = calls();
  assert.match(c.ownerNote, /^Owner: /);
  assert.doesNotMatch(c.ownerNote, /Zelmira|Quintanar/);
  assert.deepEqual(readResults(f.evals).map((x) => [x.outcome, x.cleaned]), [['pass', true]]);
});

test('a check that the machine can have failed is named, not stored and made again', async () => {
  const refused = async (result, deps) => {
    const bytes = readFileSync(caseFile('case-a'), 'utf8');
    const made = clonesMade();
    const r = await run(one, deps);
    assert.equal(r.code, 1, r.out);
    assert.match(r.stderr, notRun(result, 'case-a'));
    assert.equal(readFileSync(caseFile('case-a'), 'utf8'), bytes);
    assert.equal(calls().length, 0);
    assert.equal(readResults(f.evals).length + readErrors(f.evals).length, 0);
    return clonesMade() - made;
  };
  repos({ setup: 'false' });
  addCase('case-a', { cleanCheck: undefined });
  assert.equal(await refused('setup-failed'), 1);
  assert.equal(await refused('setup-failed'), 1);
  // a profile that cannot be applied would read as tests that fail at the original
  repos(SETUP());
  addCase('case-a', { cleanCheck: undefined });
  const wrap = (argv) => (['node', 'npm'].includes(argv[0]) ? argv : ['/usr/bin/false']);
  assert.equal(await refused('launch-failed', { sandbox: fakeSandbox({ wrap }) }), 0);
  addCase('case-a', { original: 'f'.repeat(40), cleanCheck: undefined });
  assert.equal(await refused('clone-failed'), 0);
  // a check that throws
  addCase('case-a', { testCommand: undefined, cleanCheck: undefined });
  assert.equal(await refused('setup-failed'), 1);
});

test('dry-run checks what a run would check, needs no claude and no credential, and counts without the failing case', async () => {
  listNames();
  addNamedCase();
  addCase('case-u', { repoName: 'unlisted', cleanCheck: undefined });
  rmSync(f.env.TRIQUAL_EVAL_AUTH_FILE);
  f.env.PATH = process.env.PATH.split(delimiter).filter((entry) => !existsSync(join(entry, 'claude'))).join(delimiter);
  const flags = { ...both, 'dry-run': true };
  const closed = await run(flags, { sandbox: fakeSandbox({ available: () => false }) });
  assert.equal(closed.code, 1, closed.out);
  assert.match(closed.stderr, /sandbox/);
  assert.equal(clonesMade(), 0);
  for (let i = 0; i < 2; i += 1) {
    const r = await run(flags);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.stdout, 'units 3, already done 0\ncases app 2\ncases unlisted 1\nnoise floor 0.577\n');
    assert.match(r.stderr, notRun('fails-at-original', 'case-n'));
    // the second one has the stored result and makes no clone
    assert.equal(clonesMade(), 2);
  }
  assert.equal(caseDoc('case-n').cleanCheck.result, 'fails-at-original');
  assert.equal('cleanCheck' in caseDoc('case-u'), false);
  assert.equal(calls().length, 0);
  assert.equal(existsSync(join(f.evals, 'matrix')), false);
});

// --paid: the API-key entry, the weekly cap and the ledger. The stub's cost of a unit is `usd` of its plan (0.5 by default).
const keyEntry = { name: 'api', paid: true, env: { ANTHROPIC_API_KEY: 'paid-key' } };
const payOne = { ...one, paid: true };
const ledger = () => lines(join(f.dir, 'eval-spend.jsonl')).map((l) => JSON.parse(l));
const ledgerRows = () => ledger().map((l) => [l.kind, Number(l.usd.toFixed(4))]);
const spawnSpy = () => {
  const seen = [];
  const spy = (bin, args, options) => { seen.push({ args, options }); return spawnCapture(bin, args, options); };
  return { seen, spy };
};

test('--paid is refused before any clone without an API-key entry, a cap, a key or room for a unit', async () => {
  const refused = async (top, entries, pattern, flags = payOne) => {
    chain(entries, top);
    const r = await run(flags);
    assert.equal(r.code, 1, r.out);
    assert.match(r.stderr, pattern);
    assert.equal(clonesMade(), 0);
    assert.equal(calls().length, 0);
  };
  await refused({ paidWeeklyCapUsd: 11 }, [sub('pro')], /no paid entry with an Anthropic API key/);
  await refused({ paidWeeklyCapUsd: 11 }, [{ name: 'api', paid: true, env: { ANTHROPIC_API_KEY: '' } }], /a credential entry has an empty token/);
  await refused({}, [keyEntry, sub('pro')], /no spend cap: set "paidWeeklyCapUsd" in /);
  await refused({ paidWeeklyCapUsd: 3 }, [keyEntry, sub('pro')], /spend cap reached: 0 of 3 USD this week/);
  await refused({ paidWeeklyCapUsd: 11 }, [keyEntry, sub('pro')], /no price for model: claude-sonnet-4-5/, { ...payOne, models: 'claude-sonnet-4-5' });
});

test('--dry-run --paid prints the room left and ends nothing, with a cap or without one', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 3 });
  const short = await run({ ...payOne, 'dry-run': true });
  assert.equal(short.code, 0, short.out);
  assert.match(short.stdout, /^room left 3 of 3 USD this week$/m);
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  assert.match((await run({ ...payOne, 'dry-run': true })).stdout, /^room left 11 of 11 USD this week$/m);
  chain([keyEntry, sub('pro')]);
  const none = await run({ ...payOne, 'dry-run': true });
  assert.equal(none.code, 0, none.out);
  assert.match(none.stderr, /no spend cap: set "paidWeeklyCapUsd"/);
  assert.equal(calls().length, 0);
  assert.equal(existsSync(join(f.evals, 'matrix')), false);
});

test('a paid unit has neither key nor token in its environment, the key on the launcher stdin, and the limits it is given', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  const { seen, spy } = spawnSpy();
  const r = await run(payOne, { spawn: spy });
  assert.equal(r.code, 0, r.out);
  const [c] = calls();
  for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) assert.equal(key in c.env, false, key);
  assert.equal(c.argv[c.argv.indexOf('--max-budget-usd') + 1], '3');
  const limits = ['CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS'];
  assert.deepEqual(limits.map((key) => c.env[key]), ['1', '32000', '86400000']);
  assert.equal(seen[0].options.input, 'paid-key');
  assert.equal(JSON.stringify([seen[0].args, seen[0].options.env, c.argv]).includes('paid-key'), false);
});

test('--unit-usd sets the limit a paid unit is given and what it reserves', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  const tooMuch = await run({ ...payOne, 'unit-usd': '15' });
  assert.equal(tooMuch.code, 1, tooMuch.out);
  assert.match(tooMuch.stderr, /spend cap reached: 0 of 11 USD this week; a unit reserves 15\.82 USD/);
  assert.equal(clonesMade(), 0);
  assert.equal(calls().length, 0);
  assert.equal((await run({ ...payOne, 'unit-usd': '7.5' })).code, 0);
  const [c] = calls();
  assert.equal(c.argv[c.argv.indexOf('--max-budget-usd') + 1], '7.5');
  // 7.5 and one more response of Sonnet: 200,000 tokens as a cache write (0.5) and 32,000 output tokens (0.32)
  assert.deepEqual(ledgerRows(), [['reserve', 8.32], ['settle', 0.5]]);
  assert.equal(readResults(f.evals)[0].unitUsd, 7.5);
});

test('--unit-minutes sets the time limit of the agent', async () => {
  const { seen, spy } = spawnSpy();
  assert.equal((await run({ ...one, 'unit-minutes': '120' }, { spawn: spy })).code, 0);
  assert.equal(JSON.parse(seen[0].args.at(-1)).ms, 7_200_000);
  assert.equal(seen[0].options.timeoutMs, 7_800_000);
  const [row] = readResults(f.evals);
  assert.deepEqual([row.unitSeconds, 'unitUsd' in row], [7200, false]);
});

test('a unit limit that is no usable amount is a usage error, and --unit-usd needs --paid', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  for (const [flags, pattern] of [
    [{ ...payOne, 'unit-usd': '0' }, /--unit-usd needs a positive amount/],
    [{ ...payOne, 'unit-usd': 'lots' }, /--unit-usd needs a positive amount/],
    [{ ...one, 'unit-usd': '5' }, /--unit-usd needs --paid/],
    [{ ...one, 'unit-minutes': '0' }, /--unit-minutes needs a number of minutes up to 1440/],
    // a day: the time a paid run's key helper is not asked again
    [{ ...one, 'unit-minutes': '1441' }, /--unit-minutes needs a number of minutes up to 1440/],
  ]) {
    const r = await run(flags);
    assert.equal(r.code, 2, r.out);
    assert.match(r.stderr, pattern);
  }
  assert.equal(calls().length, 0);
});

test('without --paid the agent gets none of the paid arguments and variables, and its token on the launcher stdin', async () => {
  const { seen, spy } = spawnSpy();
  assert.equal((await run(one, { spawn: spy })).code, 0);
  const [c] = calls();
  assert.equal(c.argv.includes('--max-budget-usd') || c.argv.includes('--settings'), false);
  for (const key of ['CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS']) {
    assert.equal(key in c.env, false, key);
  }
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, 'tok-pro');
  assert.equal(seen[0].options.input, 'tok-pro');
});

test('the agent reads the key once from its key helper, and the key is masked wherever it is printed', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  plan({ byCase: { 'case-a': 'helper' } });
  addCase('case-a', { testCommand: 'echo printed paid-key; node --test test/b.test.mjs' });
  const r = await run(payOne);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /paid-key/);
  assert.deepEqual(claudeLog().find((x) => x.helper)?.helper, ['paid-key', '']);
  const [kept] = transcripts();
  const text = readFileSync(kept, 'utf8');
  assert.doesNotMatch(text, /paid-key/);
  assert.match(text, /\[credential removed\]/);
  const id = { role: 'tdd-implementer', roleHash: roleHash(ROLE_TEXT), model: S, effort: 'low', case: 'case-a', run: 1 };
  assert.match(readFileSync(testOutputPath(f.evals, id), 'utf8'), /^printed \[credential removed\]$/m);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass']);
});

test('the key file is gone before the grade when the agent never asked for the key', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  addCase('case-a', { testCommand: 'test ! -e ../api-key && node --test test/b.test.mjs' });
  const r = await run(payOne);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readResults(f.evals).map((x) => x.outcome), ['pass']);
});

test('a capped run stops with the room it has, never settles past the cap, and says how to finish', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  plan({ usd: 1 });
  const flags = { models: S, efforts: 'low', runs: '1-5', concurrency: 3, paid: true };
  const r = await run(flags);
  assert.equal(r.code, 1, r.out);
  assert.equal(readResults(f.evals).length, 8);
  assert.match(r.stderr, /spend cap reached: 8 of 11 USD this week; run again to finish/);
  assert.match(r.stdout, /^usd 8 of 11$/m);
  assert.equal(ledger().filter((l) => l.kind === 'settle').reduce((t, l) => t + l.usd, 0), 8);

  rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
  rmSync(join(f.dir, 'eval-spend.jsonl'));
  const fits = await run({ ...flags, runs: '1-4' });
  assert.equal(fits.code, 0, fits.out);
  assert.equal(readResults(f.evals).length, 8);
  assert.match(fits.stdout, /^usd 8 of 11$/m);
});

test('a unit that stops at its budget is a budget row and is not run again; another model is a model-mismatch', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  plan({ byCase: { 'case-a': 'budget' } });
  assert.equal((await run(payOne)).code, 0);
  const [row] = readResults(f.evals);
  assert.deepEqual([row.outcome, row.usd, row.usage], ['budget', 0.5, { input_tokens: 10, output_tokens: 5 }]);
  const before = calls().length;
  assert.equal((await run(payOne)).code, 0);
  assert.equal(calls().length, before);

  rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
  plan({ byCase: { 'case-a': 'budget-other-model' } });
  assert.equal((await run(payOne)).code, 0);
  assert.deepEqual(readErrors(f.evals).map((e) => [e.class, e.modelsSeen]), [['model-mismatch', ['claude-opus-5-5']]]);
});

test('the ledger settles a limit at its cost, a unit whose setup fails at 0, and a timeout keeps its reserve', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  plan({ byCase: { 'case-a': 'limit-cost' } });
  const limited = await run(payOne);
  assert.equal(limited.code, 1, limited.out);
  assert.match(limited.stderr, /every credential entry hit a usage limit \(tried: api\)/);
  assert.deepEqual(ledgerRows(), [['reserve', 3.82], ['settle', 0.7]]);

  rmSync(join(f.dir, 'eval-spend.jsonl'));
  repos({ setup: 'false' });
  plan({});
  assert.equal((await run(payOne)).code, 0);
  assert.deepEqual(ledgerRows(), [['reserve', 3.82], ['settle', 0]]);

  rmSync(join(f.dir, 'eval-spend.jsonl'));
  repos(SETUP());
  plan({ byCase: { 'case-a': 'hang' } });
  assert.equal((await run(payOne, { timeoutSeconds: 2 })).code, 0);
  assert.deepEqual(ledgerRows(), [['reserve', 3.82]]);
});

test('a reply without both token counts keeps its reserve, also on a limit, and is never settled at 0', async () => {
  chain([keyEntry, sub('pro')], { paidWeeklyCapUsd: 11 });
  const shapes = [{}, { service_tier: 'standard' }, { input_tokens: null, output_tokens: null }, { input_tokens: 10 }, { output_tokens: 5 }];
  for (const usage of shapes) {
    for (const [mode, code] of [['bare-usage', 0], ['limit-bare-usage', 1]]) {
      rmSync(join(f.dir, 'eval-spend.jsonl'), { force: true });
      rmSync(join(f.evals, 'matrix'), { recursive: true, force: true });
      plan({ usage, byCase: { 'case-a': mode } });
      const where = `${mode} ${JSON.stringify(usage)}`;
      assert.equal((await run(payOne)).code, code, where);
      assert.deepEqual(ledgerRows(), [['reserve', 3.82]], where);
    }
  }
});
