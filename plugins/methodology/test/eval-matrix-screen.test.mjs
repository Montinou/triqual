import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { main as evalMain } from '../cli/eval.mjs';
import { main } from '../cli/eval-matrix-screen.mjs';
import { casesDir } from '../cli/lib/eval-matrix-cases.mjs';
import { cleanerOf } from '../cli/lib/eval-matrix-clean.mjs';
import { gitEnv, replayReposPath } from '../cli/lib/eval-matrix-repos.mjs';
import { SCREEN_MODEL } from '../cli/lib/eval-matrix-screen.mjs';
import { PRICES } from '../cli/lib/eval-plans.mjs';
import { priceUsage } from '../cli/lib/eval-slices-budget.mjs';

// Invented repo, temporary HOME and evals store, a stub `claude` and a recording sandbox: no model call, nothing real is read.
const scratch = mkdtempSync(join(tmpdir(), 'eval-matrix-screen-test-'));
const gitHome = join(scratch, 'git-home');
const saved = { HOME: process.env.HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
let repo;
let base;
let original;

function git(...args) {
  const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', timeout: 60_000, env: gitEnv({ HOME: gitHome, GIT_CONFIG_NOSYSTEM: '1' }) });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}
const write = (path, body) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};
const commit = (files) => {
  for (const [path, body] of Object.entries(files)) write(join(repo, path), body);
  git('add', '-A');
  git('commit', '-q', '-m', 'c');
  return git('rev-parse', 'HEAD');
};
const HIDDEN = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { mul } from '../src/b.mjs';",
  "test('mul', () => assert.equal(mul(2, 3), 6));",
  '',
].join('\n');

before(() => {
  mkdirSync(gitHome);
  Object.assign(process.env, { HOME: gitHome, GIT_CONFIG_NOSYSTEM: '1' });
  repo = join(scratch, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  base = commit({
    'src/a.mjs': 'export const A_AT_BASE = 1;\n',
    'candidates.md': 'EXCLUDED-MARKER old\n',
    'private/notes.txt': 'EXCLUDED-MARKER dir\n',
    'private/task.md': 'EXCLUDED-MARKER brief\n',
    'docs/brief.md': 'TRACKED-BRIEF-LINE\n',
  });
  original = commit({
    'src/a.mjs': 'export const A_AT_BASE = 2;\n',
    'src/b.mjs': 'export const mul = (a, b) => a * b;\n',
    'test/b.test.mjs': HIDDEN,
    'candidates.md': 'EXCLUDED-MARKER new\n',
    'private/notes.txt': 'EXCLUDED-MARKER dir new\n',
    'private/p.test.mjs': '// EXCLUDED-MARKER hidden\n',
  });
});
after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

const PRO = { name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok-pro' } };
const WORK = { name: 'work', env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok-work' } };

// A fresh temporary store with the cases given (each the fields that differ from a good case), and its environment.
function fixture({ cases = [{}], chain = [PRO], repos, cap } = {}) {
  const dir = mkdtempSync(join(scratch, 'fx-'));
  const home = join(dir, 'home');
  const evals = join(dir, 'evals');
  mkdirSync(home);
  const env = {
    HOME: home, PATH: `${join(home, 'screen-home-bin')}:${process.env.PATH}`, TRIQUAL_EVALS_DIR: evals,
    TRIQUAL_EVAL_AUTH_FILE: join(dir, 'auth.json'), ANTHROPIC_API_KEY: 'paid-key', GIT_CONFIG_NOSYSTEM: '1',
  };
  write(env.TRIQUAL_EVAL_AUTH_FILE, JSON.stringify({ ...(cap === undefined ? {} : { paidWeeklyCapUsd: cap }), chain }));
  write(replayReposPath(env, home), JSON.stringify(repos ?? { fixture: { setup: 'true', exclude: ['./candidates.md', 'private/'] } }));
  const file = (id) => join(casesDir(evals), id, 'case.json');
  cases.forEach((extra, i) => {
    const id = `case-${i + 1}`;
    write(file(id), JSON.stringify({
      v: 1, id, role: 'tdd-implementer', repo, repoName: 'fixture', base, original, prompt: 'Add mul(a, b) in src/b.mjs.',
      hiddenTests: ['test/b.test.mjs', 'private/p.test.mjs'], supportFiles: [], testCommand: 'node --test test/b.test.mjs',
      originalUsd: 987.654, ...extra,
    }));
  });
  return { dir, home, env, evals, file, read: (id = 'case-1') => JSON.parse(readFileSync(file(id), 'utf8')) };
}

const answer = (verdict, quotes = [], why = 'because') => ({ type: 'result', structured_output: { verdict, quotes, why } });
const LIMIT = { type: 'result', is_error: true, api_error: 'usage_limit_reached' };

// Runs the command with a stub `claude` that replies in order (the last reply repeats) and a sandbox that records each wrap.
async function screen(fx, { replies = [answer('fair')], sandbox, now, argv = ['--role', 'tdd-implementer'], fetch, sleep, home } = {}) {
  const calls = [];
  const wraps = [];
  const spawn = async (bin, args, { input, env, cwd }) => {
    calls.push({ args, input, env, cwd, entries: readdirSync(cwd) });
    return { code: 0, stdout: JSON.stringify(replies[Math.min(calls.length, replies.length) - 1]), stderr: '' };
  };
  const recorder = {
    available: () => true,
    wrap: (argv, { profileFile }) => {
      wraps.push({ argv, profileFile, profile: readFileSync(profileFile, 'utf8') });
      return argv;
    },
  };
  const out = { text: '', write(chunk) { this.text += chunk; } };
  const err = { text: '', write(chunk) { this.text += chunk; } };
  const code = await main(argv, {
    env: fx.env, home: home ?? fx.home, stdout: out, stderr: err, spawn, sandbox: sandbox ?? recorder, now, fetch, sleep,
  });
  return { code, calls, wraps, out: out.text, err: err.text };
}

test('the check runs on a case that already has fair', async () => {
  const fx = fixture({ cases: [{ fair: true, fairWhy: 'by hand' }] });
  const r = await screen(fx);
  assert.equal(r.code, 0);
  assert.equal(fx.read().check, 'pass');
  assert.equal(fx.read().fairWhy, 'by hand');
  assert.equal(r.calls.length, 0);
  assert.equal(r.out, 'checked 1: case-1\nfailed 0\nfair 0\nunfair 0\nunknown 0\nskipped 0\n');
});

test('the check keeps nothing of what its test runs printed: the store holds the case file alone', async () => {
  const fx = fixture({ cases: [{ testCommand: 'echo ORACLE-OUTPUT; node --test test/b.test.mjs' }] });
  const r = await screen(fx);
  assert.equal(fx.read().check, 'pass');
  assert.equal(r.calls.length, 1);
  const files = readdirSync(fx.evals, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  assert.deepEqual(files.sort(), [fx.file('case-1'), join(fx.evals, 'matrix', 'screen.jsonl')].sort());
  assert.doesNotMatch(r.out + r.err, /ORACLE-OUTPUT/);
});

test('a case whose base passes is not fair', async () => {
  const fx = fixture({ cases: [{ testCommand: 'true' }] });
  const r = await screen(fx);
  assert.equal(fx.read().fair, false);
  assert.equal(fx.read().check, 'passes-at-base');
  assert.ok(fx.read().fairWhy);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /^failed 1: case-1$/m);
});

test('the oracle and null check runs under a sandbox profile, and without a sandbox it is refused', async () => {
  // The command fails when the PATH still holds the entry under the home.
  const fx = fixture({ cases: [{ testCommand: 'test "${PATH#*screen-home-bin}" = "$PATH" && node --test test/b.test.mjs' }] });
  const r = await screen(fx);
  assert.equal(fx.read().check, 'pass');
  const runs = r.wraps.filter((w) => w.argv.at(-1).includes('node --test'));
  assert.equal(runs.length, 2);
  const [{ profile, profileFile }] = runs;
  for (const denied of [fx.home, fx.evals, repo]) assert.ok(profile.includes(`(subpath ${JSON.stringify(realpathSync(denied))}`), denied);
  const unitRoot = JSON.parse(/\(allow file-write\* \(subpath ("[^"]+")\)/.exec(profile)[1]);
  assert.ok(!profileFile.startsWith(`${unitRoot}/`), 'the profile is outside the unit root');
  assert.equal(existsSync(unitRoot), false);

  const bare = fixture();
  const refused = await screen(bare, { sandbox: { available: () => false, wrap: (argv) => argv } });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /sandbox/);
  assert.equal('check' in bare.read(), false);
  assert.equal(refused.calls.length, 0);
});

test('nothing of an excluded path reaches the model', async () => {
  const fx = fixture();
  write(join(dirname(fx.file('case-1')), 'files', 'brief.md'), 'BRIEF-FILE-LINE\n');
  const r = await screen(fx);
  const [{ input }] = r.calls;
  assert.doesNotMatch(input, /EXCLUDED-MARKER|candidates\.md|private\//);
  for (const part of ['Add mul(a, b)', 'BRIEF-FILE-LINE', "test('mul'", '+export const mul', 'A_AT_BASE = 1']) assert.ok(input.includes(part), part);
});

test('the model is told what the copy holds, and the three ways a case is unfair', async () => {
  const [{ input }] = (await screen(fixture())).calls;
  const said = input.slice(0, input.indexOf('## Brief')).replace(/\s+/g, ' ');
  assert.match(said, /holds that one version and what its setup installs/);
  assert.match(said, /no earlier commit or other git history/);
  assert.match(said, /a plugin named methodology, whose skills the programmer can use by name/);
  assert.match(said, /is there only while that version is installed, so count it as not held/);
  assert.match(said, /1\. The brief does not state everything those tests check/);
  assert.match(said, /2\. The brief or a brief file sends the programmer to something the copy does not hold/);
  assert.match(said, /A helper command the copy lacks, such as a wrapper to run the tests through, is not such a case/);
  assert.match(said, /3\. A hidden test would fail another solution that does what the brief asks/);
  assert.match(said, /find every place where the base version already does the same kind of thing/);
  assert.match(said, /also when the brief points outside the copy for how to do that step/);
  assert.match(said, /Of the base version you are shown only the files the original diff changes/);
  assert.match(said, /Answer "unknown" when the verdict rests on code of the base version that is not shown below, and name the file you would need/);
});

test('a quote from a brief file marks a case unfair', async () => {
  const fx = fixture();
  write(join(dirname(fx.file('case-1')), 'files', 'brief.md'), 'The rules of rules-elsewhere.md bind this task.\n');
  const r = await screen(fx, { replies: [answer('unfair', ['rules-elsewhere.md bind this task'], 'the rules are not in the copy')] });
  assert.equal(fx.read().fair, false);
  assert.equal(fx.read().fairWhy, 'the rules are not in the copy');
  assert.match(r.out, /^unfair 1: case-1$/m);
});

test('a tracked brief the prompt names is sent as it is at base, an excluded one is not', async () => {
  const fx = fixture({ cases: [{ prompt: 'Do {{WORK}}/docs/brief.md and {{WORK}}/private/task.md. Report to {{WORK}}/replay-report.md.' }] });
  const [{ input }] = (await screen(fx)).calls;
  assert.ok(input.includes('TRACKED-BRIEF-LINE'));
  assert.doesNotMatch(input, /EXCLUDED-MARKER/);
});

test('the test command runs with the allowlist environment, setup with the caller environment', async () => {
  const fx = fixture({
    cases: [{ testCommand: 'test -z "$MY_DSN" && node --test test/b.test.mjs' }],
    repos: { fixture: { setup: 'test "$MY_DSN" = dsn-x' } },
  });
  fx.env.MY_DSN = 'dsn-x';
  await screen(fx);
  assert.equal(fx.read().check, 'pass');
});

test('a made-up quote does not mark a case unfair', async () => {
  for (const quotes of [['assert.equal(mul(2, 3), 6)', 'this text is nowhere'], [], [' ']]) {
    const fx = fixture();
    const r = await screen(fx, { replies: [answer('unfair', quotes)] });
    assert.equal('fair' in fx.read(), false, JSON.stringify(quotes));
    assert.match(r.out, /^unknown 1: case-1$/m);
  }
  const fx = fixture();
  const r = await screen(fx, { replies: [answer('unfair', ['assert.equal(mul(2, 3), 6)'], 'the value is not stated')] });
  assert.equal(fx.read().fair, false);
  assert.equal(fx.read().fairWhy, 'the value is not stated');
  assert.equal(fx.read().check, 'pass');
  assert.match(r.out, /^unfair 1: case-1$/m);
});

test('fair sets fair, and unknown or an unusable answer leaves it unset', async () => {
  const fair = fixture();
  await screen(fair);
  assert.equal(fair.read().fair, true);
  assert.equal(fair.read().fairWhy, 'because');
  for (const [reply, line] of [[answer('unknown'), /^unknown 1: case-1$/m], [{ type: 'result' }, /^failed 1: case-1$/m]]) {
    const fx = fixture();
    const r = await screen(fx, { replies: [reply] });
    assert.equal('fair' in fx.read(), false);
    assert.match(r.out, line);
  }
});

test('fable is asked with no tools, in an empty directory, with no run result', async () => {
  const fx = fixture();
  write(join(fx.evals, 'matrix', 'results.jsonl'), '{"case":"case-1","outcome":"RUN-RESULT"}\n');
  const [{ args, env, cwd, entries, input }] = (await screen(fx)).calls;
  assert.equal(SCREEN_MODEL, 'claude-fable-5-2');
  assert.equal(args[args.indexOf('--model') + 1], SCREEN_MODEL);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.deepEqual(entries, []);
  assert.equal(existsSync(cwd), false);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'tok-pro');
  assert.equal('ANTHROPIC_API_KEY' in env, false);
  assert.doesNotMatch(input, /RUN-RESULT|987\.654/);
});

test('an auth file with only paid entries is refused', async () => {
  const fx = fixture({ chain: [{ name: 'api', env: { ANTHROPIC_API_KEY: 'k' }, paid: true }] });
  const r = await screen(fx);
  assert.equal(r.code, 1);
  assert.match(r.err, /every credential entry is paid, and a paid entry is never used here/);
  assert.equal(r.calls.length, 0);
  assert.equal(r.wraps.length, 0);
});

test('a limit moves to the next subscription entry, and when all are limited the command is exit 1', async () => {
  const moved = fixture({ chain: [PRO, WORK] });
  const r = await screen(moved, { replies: [LIMIT, answer('fair')] });
  assert.deepEqual(r.calls.map((c) => c.env.CLAUDE_CODE_OAUTH_TOKEN), ['tok-pro', 'tok-work']);
  assert.equal(moved.read().fair, true);
  const spent = fixture({ chain: [PRO, WORK] });
  const all = await screen(spent, { replies: [LIMIT] });
  assert.equal(all.code, 1);
  assert.match(all.err, /limit/);
  assert.equal(spent.read().check, 'pass');
  assert.equal('fair' in spent.read(), false);
});

test('a case that cannot be checked is left as it was and asked nothing', async () => {
  const unusable = { available: () => true, wrap: () => ['/bin/sh', '-c', 'exit 71'] };
  for (const [name, options, run] of [
    ['no replay-repos entry', { repos: {} }, {}],
    ['a test run without an exit code', { cases: [{ testCommand: 'kill -9 $$' }] }, {}],
    ['a sandbox that cannot apply its profile', {}, { sandbox: unusable }],
  ]) {
    const fx = fixture(options);
    const stored = readFileSync(fx.file('case-1'), 'utf8');
    const r = await screen(fx, run);
    assert.equal(r.code, 0, name);
    assert.equal(readFileSync(fx.file('case-1'), 'utf8'), stored, name);
    assert.equal(r.calls.length, 0, name);
    assert.match(r.out, /^failed 1: case-1$/m, name);
  }
});

test('a check that passes after a failed one drops its verdict, so the case is asked', async () => {
  const fx = fixture({ cases: [{ check: 'fails-at-original', fair: false, fairWhy: 'old' }] });
  const r = await screen(fx, { replies: [answer('unknown')] });
  assert.equal(fx.read().check, 'pass');
  assert.equal('fair' in fx.read(), false);
  assert.equal(r.calls.length, 1);
});

test('triqual eval matrix screen is listed and answers --help', async () => {
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  assert.equal(await evalMain(['matrix', '--help'], { stdout, stderr: stdout }), 0);
  assert.match(stdout.text, /matrix screen\s+\S/);
  assert.equal(await evalMain(['matrix', 'screen', '--help'], { stdout, stderr: stdout }), 0);
  assert.match(stdout.text, /--role <R>/);
});

test('a case whose brief is not there is listed as failed, neither checked nor asked', async () => {
  const fx = fixture({ cases: [{ prompt: 'Read your task brief first: /nowhere/briefs/task.md' }] });
  const stored = readFileSync(fx.file('case-1'), 'utf8');
  const r = await screen(fx);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'checked 0\nfailed 1: case-1\nfair 0\nunfair 0\nunknown 0\nskipped 0\n');
  assert.equal(readFileSync(fx.file('case-1'), 'utf8'), stored);
  assert.deepEqual([r.wraps.length, r.calls.length], [0, 0]);
});

test('an empty subscription token is refused before anything runs', async () => {
  const fx = fixture({ chain: [PRO, { name: 'empty', env: { CLAUDE_CODE_OAUTH_TOKEN: '' } }] });
  const r = await screen(fx);
  assert.equal(r.code, 1);
  assert.match(r.err, /empty token/);
  assert.deepEqual([r.wraps.length, r.calls.length], [0, 0]);
});

const listNames = (fx) => write(join(fx.evals, 'review', 'names.txt'), 'Zelmira Quintanar\n');

test('what the model reads is cleaned as one text, and quotes are matched against it', async () => {
  git('checkout', '-q', '-b', 'named', original);
  // The hidden test holds the surname alone, in a part without the full name: only cleaning the material as one text replaces it there.
  const named = commit({
    'src/b.mjs': '// kept by Zelmira Quintanar\nexport const mul = (a, b) => a * b;\n',
    'test/b.test.mjs': `${HIDDEN}// asked by Quintanar\n`,
  });
  git('checkout', '-q', 'main');
  const fx = fixture({ cases: [{ original: named, check: 'pass' }] });
  listNames(fx);
  const quote = cleanerOf(fx.evals)('// kept by Zelmira Quintanar');
  const r = await screen(fx, { replies: [answer('unfair', [quote])] });
  assert.doesNotMatch(r.calls[0].input, /Zelmira|Quintanar/);
  assert.equal(fx.read().fair, false);
});

test('a case cleaning would change is failed, neither checked nor asked', async () => {
  const fx = fixture();
  listNames(fx);
  write(join(dirname(fx.file('case-1')), 'files', 'brief.md'), 'For Zelmira Quintanar.\n');
  const stored = readFileSync(fx.file('case-1'), 'utf8');
  const r = await screen(fx);
  assert.equal(r.out, 'checked 0\nfailed 1: case-1\nfair 0\nunfair 0\nunknown 0\nskipped 0\n');
  assert.equal(readFileSync(fx.file('case-1'), 'utf8'), stored);
  assert.deepEqual([r.wraps.length, r.calls.length], [0, 0]);
});

test('a case cleaning leaves alone is sent as without a names list', async () => {
  const plain = await screen(fixture({ cases: [{ check: 'pass' }] }));
  const fx = fixture({ cases: [{ check: 'pass' }] });
  listNames(fx);
  assert.equal((await screen(fx)).calls[0].input, plain.calls[0].input);
});

test('a names list that cannot be read stops the screen before any check or model', async () => {
  const fx = fixture();
  mkdirSync(join(fx.evals, 'review', 'names.txt'), { recursive: true });
  const r = await screen(fx);
  assert.equal(r.code, 1);
  assert.match(r.err, /triqual eval matrix screen: renders: the names list cannot be read/);
  assert.deepEqual([r.wraps.length, r.calls.length], [0, 0]);
});

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const screenLog = (fx) => join(fx.evals, 'matrix', 'screen.jsonl');
const logRows = (fx) => readFileSync(screenLog(fx), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('a fair answer is logged once, with the question hash, the entry name and no text of the case', async () => {
  const fx = fixture();
  const at = '2026-12-28T10:00:00.000Z';
  const r = await screen(fx, { replies: [answer('fair', [], 'WHY-SENTINEL')], now: () => new Date(at) });
  const text = readFileSync(screenLog(fx), 'utf8');
  assert.equal(text.trim().split('\n').length, 1);
  const [row] = logRows(fx);
  assert.deepEqual(Object.keys(row), ['v', 'at', 'role', 'case', 'model', 'verdict', 'question', 'compare', 'usage', 'usd', 'auth']);
  assert.deepEqual(row, {
    v: 1, at, role: 'tdd-implementer', case: 'case-1', model: SCREEN_MODEL, verdict: 'fair', question: sha256(r.calls[0].input),
    compare: false, usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, usd: null, auth: 'pro',
  });
  assert.equal(statSync(screenLog(fx)).mode & 0o777, 0o600);
  assert.doesNotMatch(text, /TRACKED-BRIEF-LINE|A_AT_BASE|WHY-SENTINEL/);
});

test('an unknown answer is not asked again while the case and the question stay the same', async () => {
  const fx = fixture();
  assert.equal((await screen(fx, { replies: [answer('unknown')] })).calls.length, 1);
  const again = await screen(fx);
  assert.equal(again.calls.length, 0);
  assert.equal(again.out, 'checked 0\nfailed 0\nfair 0\nunfair 0\nunknown 0\nskipped 0\n');
  write(fx.file('case-1'), JSON.stringify({ ...fx.read(), prompt: 'Add mul(a, b) in src/b.mjs. Keep it short.' }));
  assert.equal((await screen(fx)).calls.length, 1);
});

test('an unknown logged for another model does not stop the question', async () => {
  const fx = fixture();
  await screen(fx, { replies: [answer('unknown')] });
  const [row] = logRows(fx);
  write(screenLog(fx), `${JSON.stringify({ ...row, model: 'claude-other-model' })}\n`);
  const r = await screen(fx);
  assert.equal(r.calls.length, 1);
  assert.equal(fx.read().fair, true);
});

test('a logged fair line does not stand in for the label: a case without fair in case.json is asked', async () => {
  const fx = fixture();
  await screen(fx);
  assert.equal(fx.read().fair, true);
  const rest = { ...fx.read() };
  delete rest.fair;
  delete rest.fairWhy;
  write(fx.file('case-1'), JSON.stringify(rest));
  const r = await screen(fx);
  assert.equal(r.calls.length, 1);
  assert.equal(fx.read().fair, true);
});

test('an unfair answer whose quote is not in the material is logged as unknown', async () => {
  const fx = fixture();
  const r = await screen(fx, { replies: [answer('unfair', ['this text is nowhere'])] });
  assert.equal('fair' in fx.read(), false);
  assert.match(r.out, /^unknown 1: case-1$/m);
  assert.deepEqual(logRows(fx).map((row) => row.verdict), ['unknown']);
});

// A commit on a branch from `base` that adds `lines` lines to src/big.mjs, `excluded` lines to the excluded candidates.md and,
// when `binary`, a binary file. Returns the commit; the repository is back on main.
function commitOf({ name, lines, excluded = 0, binary = false }) {
  const text = (n) => `${Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n')}\n`;
  git('checkout', '-q', '-b', name, base);
  const files = { 'src/big.mjs': text(lines) };
  if (excluded > 0) files['candidates.md'] = text(excluded);
  if (binary) files['src/blob.bin'] = '\0binary\0';
  const sha = commit(files);
  git('checkout', '-q', 'main');
  return sha;
}

test('a case of 800 changed lines is asked and one of 801 is skipped; excluded lines and binary files do not count', async () => {
  const at801 = commitOf({ name: 'size-801', lines: 801 });
  const at800 = commitOf({ name: 'size-800', lines: 800, excluded: 50, binary: true });
  const fx = fixture({ cases: [{ check: 'pass', original: at801 }, { check: 'pass', original: at800 }] });
  const r = await screen(fx);
  assert.equal(r.calls.length, 1);
  assert.match(r.out, /^skipped 1: case-1$/m);
  assert.match(r.out, /^fair 1: case-2$/m);
  assert.equal('fair' in fx.read('case-1'), false);
  assert.deepEqual(logRows(fx).map((row) => row.case), ['case-2']);
});

test('the CLI path logs the usage and the dollars of its answer, so non-zero counts reach screen.jsonl', async () => {
  const fx = fixture();
  const reply = {
    type: 'result',
    structured_output: { verdict: 'fair', quotes: [], why: 'because' },
    usage: { input_tokens: 11, cache_creation_input_tokens: 22, cache_read_input_tokens: 33, output_tokens: 44 },
    total_cost_usd: 0.25,
  };
  await screen(fx, { replies: [reply] });
  const [row] = logRows(fx);
  assert.deepEqual(row.usage, { input: 11, cacheWrite: 22, cacheRead: 33, output: 44 });
  assert.equal(row.usd, 0.25);
});

test('--model sends the named model, logs it, and only a priced id is accepted', async () => {
  const fx = fixture();
  const r = await screen(fx, { argv: ['--role', 'tdd-implementer', '--model', 'claude-fable-5-1'] });
  assert.equal(r.code, 0);
  assert.equal(r.calls[0].args[r.calls[0].args.indexOf('--model') + 1], 'claude-fable-5-1');
  assert.equal(logRows(fx)[0].model, 'claude-fable-5-1');
  for (const argv of [
    ['--role', 'tdd-implementer', '--model', 'claude-unlisted-model'],
    ['--role', 'tdd-implementer', '--model', 'claude-fable-5-1', '--model', 'claude-fable-5-2'],
    ['--role', 'tdd-implementer', '--bogus'],
  ]) {
    const bad = await screen(fixture(), { argv });
    assert.equal(bad.code, 2, JSON.stringify(argv));
    assert.deepEqual([bad.wraps.length, bad.calls.length], [0, 0], JSON.stringify(argv));
  }
});

test('the usage names --model, --compare and --paid, and each flag at most once', async () => {
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  assert.equal(await main(['--help'], { stdout, stderr: stdout }), 0);
  assert.match(stdout.text, /--model <id>/);
  assert.match(stdout.text, /--compare <file>/);
  assert.match(stdout.text, /--paid/);
  for (const argv of [['--role', 'x', '--paid', '--paid'], ['--role', 'x', '--paid=yes'], ['--role', 'x', '--compare']]) {
    const bad = await screen(fixture(), { argv });
    assert.equal(bad.code, 2, JSON.stringify(argv));
    assert.deepEqual([bad.wraps.length, bad.calls.length], [0, 0], JSON.stringify(argv));
  }
});

// ---- --paid (one batch) and --compare ----

const BATCH_ID = 'msgbatch_1';
const API = { name: 'api', env: { ANTHROPIC_API_KEY: 'paid-key' }, paid: true };
const PAID = ['--role', 'tdd-implementer', '--paid'];
const QUOTE = 'Add mul(a, b) in src/b.mjs.';
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'quotes', 'why'],
  properties: {
    verdict: { type: 'string', enum: ['fair', 'unfair', 'unknown'] },
    quotes: { type: 'array', items: { type: 'string' } },
    why: { type: 'string' },
  },
};
const USAGE = { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const USD = priceUsage(USAGE, SCREEN_MODEL, PRICES, { batch: true });
const amount = (x) => String(Number(x.toFixed(4)));
const message = (text, stop = 'end_turn') => ({ stop_reason: stop, content: [{ type: 'text', text }], usage: USAGE });
const verdictMessage = (verdict, quotes = [], why = 'because') => message(JSON.stringify({ verdict, quotes, why }));

// A clock that the batch's waits move: a poll that sleeps 60 seconds moves the clock 60 seconds, with no real wait.
function clockAt(start = '2026-12-29T10:00:00Z') {
  let t = Date.parse(start);
  return { now: () => new Date(t), sleep: async (ms) => { t += ms; } };
}

// A reply of EXPIRED or ERRORED in a list of replies is a request with that result, not a message.
const EXPIRED = { type: 'expired' };
const ERRORED = { type: 'errored', error: { error: { type: 'invalid_request_error' } } };

// The Message Batches endpoints as a fake fetch. The POST records its requests and takes the next list of `batches` as its
// replies, message by message in request order (a request past the list gets a fair answer). A GET of the batch answers
// `api.status`; a GET of its results answers one line per request of the last POST.
function batchApi(batches = []) {
  const api = { status: 'ended', posts: [], replies: [] };
  const json = (doc) => new Response(JSON.stringify(doc), { status: 200 });
  api.fetch = async (url, init = {}) => {
    if (init.method === 'POST') {
      api.posts.push(JSON.parse(init.body).requests);
      api.replies = batches.shift() ?? [];
      return json({ id: BATCH_ID });
    }
    if (url.endsWith('/results')) {
      const lines = api.posts.at(-1).map((req, i) => JSON.stringify({
        custom_id: req.custom_id,
        result: [EXPIRED, ERRORED].includes(api.replies[i]) ? api.replies[i] : { type: 'succeeded', message: api.replies[i] ?? verdictMessage('fair') },
      }));
      return new Response(lines.join('\n'), { status: 200 });
    }
    return json({ processing_status: api.status, request_counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 } });
  };
  return api;
}

test('--paid answers as one batch request: its params, the label, one log line with the batch id, and the totals', async () => {
  const cli = await screen(fixture());
  const fx = fixture({ chain: [API], cap: 5 });
  const api = batchApi();
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.equal(api.posts.length, 1);
  assert.deepEqual(api.posts[0].map((req) => req.params), [{
    model: SCREEN_MODEL, max_tokens: 8000, output_config: { format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: cli.calls[0].input }],
  }]);
  assert.equal(fx.read().fair, true);
  const [{ at, ...row }] = logRows(fx);
  assert.equal(typeof at, 'string');
  assert.deepEqual(row, {
    v: 1, role: 'tdd-implementer', case: 'case-1', model: SCREEN_MODEL, verdict: 'fair', question: sha256(cli.calls[0].input),
    compare: false, usage: { input: 1000, cacheWrite: 0, cacheRead: 0, output: 100 }, usd: USD, auth: 'api', batch: BATCH_ID,
  });
  assert.equal(r.out, `checked 1: case-1\nfailed 0\nfair 1: case-1\nunfair 0\nunknown 0\nskipped 0\npending 0\nusd ${amount(USD)} of 5\n`);
  assert.equal(r.err, '');
});

test('a job moved to batch/done and collected again writes no label and no second log line', async () => {
  const fx = fixture({ chain: [API], cap: 5 });
  const api = batchApi();
  await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  const stored = readFileSync(fx.file('case-1'), 'utf8');
  const done = join(fx.evals, 'batch', 'done');
  const [file] = readdirSync(done);
  renameSync(join(done, file), join(fx.evals, 'batch', `screen-tdd-implementer-${SCREEN_MODEL}.json`));
  const again = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(again.code, 0, again.err);
  assert.equal(api.posts.length, 1);
  assert.equal(readFileSync(fx.file('case-1'), 'utf8'), stored);
  assert.equal(logRows(fx).length, 1);
  assert.match(again.out, /^fair 1: case-1$/m);
});

test('a batch answer that stopped at max_tokens or is not the schema is not labeled: failed, exit 1, the other case stored', async () => {
  const fx = fixture({ cases: [{}, {}, {}], chain: [API], cap: 5 });
  const api = batchApi([[
    message('{"verdict":', 'max_tokens'),
    verdictMessage('maybe'),
    verdictMessage('fair'),
  ]]);
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /^failed 2: case-1, case-2$/m);
  assert.match(r.out, /^fair 1: case-3$/m);
  assert.equal('fair' in fx.read('case-1'), false);
  assert.equal('fair' in fx.read('case-2'), false);
  assert.deepEqual(logRows(fx).map((row) => row.case), ['case-3']);
});

test('a batch still in progress is pending: exit 1 with the note, nothing new is submitted, and the next run collects it', async () => {
  const fx = fixture({ chain: [API], cap: 5 });
  const api = batchApi();
  api.status = 'in_progress';
  const first = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(first.code, 1);
  assert.match(first.out, /^pending 1$/m);
  assert.match(first.err, /batch msgbatch_1 pending: run the same command again to collect/);
  assert.equal(api.posts.length, 1);
  api.status = 'ended';
  const next = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(api.posts.length, 1);
  assert.equal(next.code, 0, next.err);
  assert.match(next.out, /^fair 1: case-1$/m);
  assert.match(next.out, /^pending 0$/m);
  assert.equal(fx.read().fair, true);
});

test('a case whose prompt changed or whose directory was deleted after the submit gets no label; the re-ask is its own batch', async () => {
  const fx = fixture({ cases: [{}, {}, {}], chain: [API], cap: 5 });
  const api = batchApi([[verdictMessage('fair'), verdictMessage('fair'), verdictMessage('fair')], [verdictMessage('unknown')]]);
  api.status = 'in_progress';
  const first = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.match(first.out, /^pending 3$/m);
  write(fx.file('case-1'), JSON.stringify({ ...fx.read('case-1'), prompt: 'Add mul(a, b) in src/b.mjs. Keep it short.' }));
  rmSync(dirname(fx.file('case-2')), { recursive: true, force: true });
  api.status = 'ended';
  const second = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(api.posts.length, 2);
  assert.match(second.out, /^failed 1: case-2$/m);
  assert.match(second.out, /^fair 1: case-3$/m);
  assert.match(second.out, /^unknown 1: case-1$/m);
  assert.equal(second.code, 1);
  assert.equal('fair' in fx.read('case-1'), false);
  assert.deepEqual(logRows(fx).map((row) => [row.case, row.verdict]), [['case-3', 'fair'], ['case-1', 'unknown']]);
});

test('a case edited or deleted while the batch is still running, in the same command, is read from disk: failed, never labelled from the old prompt', async () => {
  const fx = fixture({ cases: [{}, {}, {}], chain: [API], cap: 5 });
  const api = batchApi([[verdictMessage('fair'), verdictMessage('fair'), verdictMessage('fair')]]);
  api.status = 'in_progress';
  const clock = clockAt();
  const edited = 'Add mul(a, b) in src/b.mjs. Keep it short.';
  let polled = false;
  const sleep = async (ms) => {
    await clock.sleep(ms);
    if (polled) return;
    polled = true;
    write(fx.file('case-1'), JSON.stringify({ ...fx.read('case-1'), prompt: edited }));
    rmSync(dirname(fx.file('case-2')), { recursive: true, force: true });
    api.status = 'ended';
  };
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, now: clock.now, sleep });
  // case-1 (its prompt changed) and case-2 (deleted) are failed, not labelled; case-3 keeps its answer. The batch was sent
  // before the edit, so this command asks nothing more: the next run asks case-1 with the prompt it has then.
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /^failed 2: case-1, case-2$/m);
  assert.match(r.out, /^fair 1: case-3$/m);
  assert.match(r.out, /^pending 0$/m);
  assert.equal(api.posts.length, 1);
  assert.equal(fx.read('case-1').prompt, edited);
  assert.equal('fair' in fx.read('case-1'), false);
  assert.equal(existsSync(dirname(fx.file('case-2'))), false);
  assert.deepEqual(logRows(fx).map((row) => row.case), ['case-3']);
});

test('a unit that expired in an earlier run is asked again by the next run, and counted once: pending 0, exit 0', async () => {
  const fx = fixture({ cases: [{}, {}], chain: [API], cap: 5 });
  const api = batchApi([[EXPIRED, verdictMessage('fair')], [verdictMessage('fair')]]);
  api.status = 'in_progress';
  const first = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(first.code, 1);
  assert.match(first.out, /^pending 2$/m);
  api.status = 'ended';
  const second = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(api.posts.length, 2);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^fair 2: case-2, case-1$/m);
  assert.match(second.out, /^pending 0$/m);
  assert.equal(fx.read('case-1').fair, true);
  assert.equal(fx.read('case-2').fair, true);
});

test('--paid without a weekly cap sends nothing and says so; with a cap and no cases it prints the spend and sends nothing', async () => {
  const api = batchApi();
  const nocap = fixture({ chain: [API] });
  const refused = await screen(nocap, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(refused.code, 1);
  assert.equal(refused.err, `triqual eval matrix screen: no spend cap: set "paidWeeklyCapUsd" in ${nocap.env.TRIQUAL_EVAL_AUTH_FILE}\n`);
  const none = fixture({ cases: [], chain: [API], cap: 5 });
  const empty = await screen(none, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(empty.code, 0, empty.err);
  assert.equal(empty.out, 'checked 0\nfailed 0\nfair 0\nunfair 0\nunknown 0\nskipped 0\npending 0\nusd 0 of 5\n');
  assert.equal(api.posts.length, 0);
});

test('--paid needs a paid entry with an Anthropic API key, refused before any check', async () => {
  const api = batchApi();
  const fx = fixture({ chain: [PRO], cap: 5 });
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(r.code, 1);
  assert.match(r.err, /no paid entry with an Anthropic API key/);
  assert.deepEqual([r.wraps.length, r.calls.length, api.posts.length], [0, 0, 0]);
});

test('a case failed by its check is not an error (exit 0); an answer with no usable output is one (exit 1)', async () => {
  const failed = await screen(fixture({ cases: [{ testCommand: 'true' }] }));
  assert.equal(failed.code, 0);
  const bad = await screen(fixture(), { replies: [{ type: 'result' }] });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /no usable output/);
});

const compareArgs = (list) => ['--role', 'tdd-implementer', '--compare', list];

test('--compare counts the model against the stored labels (fair 0.80, unfair 0.95), logs each with compare and stored, and asks nothing twice', async () => {
  const cases = [...Array.from({ length: 20 }, () => ({ check: 'pass', fair: true })), ...Array.from({ length: 20 }, () => ({ check: 'pass', fair: false }))];
  const fx = fixture({ cases });
  const ids = cases.map((_, i) => `case-${i + 1}`);
  const list = join(fx.dir, 'ids.txt');
  write(list, `${ids.join('\n')}\n`);
  const before = ids.map((id) => readFileSync(fx.file(id), 'utf8'));
  // Stored fair: 17 answered fair. Stored unfair: 19 answered unfair with a quote, the 21st answered fair.
  const replies = ids.map((_, i) => {
    if (i < 20) return i < 17 ? answer('fair') : answer('unfair', [QUOTE]);
    return i === 20 ? answer('fair') : answer('unfair', [QUOTE]);
  });
  const r = await screen(fx, { replies, argv: compareArgs(list) });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'compare claude-fable-5-2: fair 17/20; unfair 19/20; unknown 0; left 0; not eligible 0\npasses\n');
  assert.deepEqual(ids.map((id) => readFileSync(fx.file(id), 'utf8')), before);
  const rows = logRows(fx);
  assert.deepEqual(rows.map((row) => row.compare), ids.map(() => true));
  assert.deepEqual(rows.map((row) => row.stored), ids.map((_, i) => i < 20));
  const again = await screen(fx, { replies, argv: compareArgs(list) });
  assert.equal(again.calls.length, 0);
  assert.equal(again.out, r.out);
});

test('--compare does not pass when only 16 of the 20 stored-unfair cases are answered unfair', async () => {
  const cases = [...Array.from({ length: 20 }, () => ({ check: 'pass', fair: true })), ...Array.from({ length: 20 }, () => ({ check: 'pass', fair: false }))];
  const fx = fixture({ cases });
  const ids = cases.map((_, i) => `case-${i + 1}`);
  const list = join(fx.dir, 'ids.txt');
  write(list, `${ids.join('\n')}\n`);
  const replies = ids.map((_, i) => {
    if (i < 20) return i < 17 ? answer('fair') : answer('unfair', [QUOTE]);
    return i < 24 ? answer('fair') : answer('unfair', [QUOTE]);
  });
  const r = await screen(fx, { replies, argv: compareArgs(list) });
  assert.match(r.out, /^compare claude-fable-5-2: fair 17\/20; unfair 16\/20; unknown 0; left 0; not eligible 0$/m);
  assert.match(r.out, /^does not pass$/m);
});

test('--compare lists what it cannot ask as not eligible, skips blank and CRLF lines, and asks a repeated id once', async () => {
  const at801 = commitOf({ name: 'compare-801', lines: 801 });
  const fx = fixture({ cases: [{ check: 'pass', fair: true }, { check: 'pass', fair: true, original: at801 }, { check: 'pass' }, { check: 'pass', fair: true }] });
  const list = join(fx.dir, 'ids.txt');
  write(list, 'case-1\n\ncase-2\ncase-3\ncase-9\ncase-1\ncase-4\r\n');
  const r = await screen(fx, { argv: compareArgs(list) });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 2);
  assert.match(r.out, /^compare claude-fable-5-2: fair 2\/2; unfair 0\/0; unknown 0; left 0; not eligible 3$/m);
  assert.match(r.out, /^does not pass$/m);
});

test('--compare --paid asks the listed cases as one batch named for the comparison, and counts the same way', async () => {
  const cases = [{ check: 'pass', fair: true }, { check: 'pass', fair: false }];
  const fx = fixture({ cases, chain: [API], cap: 5 });
  const list = join(fx.dir, 'ids.txt');
  write(list, 'case-1\ncase-2\n');
  const api = batchApi([[verdictMessage('fair'), verdictMessage('unfair', [QUOTE])]]);
  const r = await screen(fx, { argv: [...compareArgs(list), '--paid'], fetch: api.fetch, ...clockAt() });
  assert.equal(r.code, 0, r.err);
  assert.equal(api.posts.length, 1);
  assert.match(r.out, /^compare claude-fable-5-2: fair 1\/1; unfair 1\/1; unknown 0; left 0; not eligible 0$/m);
  assert.match(r.out, /^passes$/m);
  assert.deepEqual(logRows(fx).map((row) => [row.case, row.compare, row.stored, row.batch]), [
    ['case-1', true, true, BATCH_ID], ['case-2', true, false, BATCH_ID],
  ]);
  assert.equal(fx.read('case-1').fair, true);
  assert.deepEqual(readdirSync(join(fx.evals, 'batch', 'done')), [`compare-tdd-implementer-${SCREEN_MODEL}-${BATCH_ID}.json`]);
});

test('--compare does not pass when only 15 of the 20 stored-fair cases are answered fair, though 19 of 20 unfair are', async () => {
  const cases = [...Array.from({ length: 20 }, () => ({ check: 'pass', fair: true })), ...Array.from({ length: 20 }, () => ({ check: 'pass', fair: false }))];
  const fx = fixture({ cases });
  const ids = cases.map((_, i) => `case-${i + 1}`);
  const list = join(fx.dir, 'ids.txt');
  write(list, `${ids.join('\n')}\n`);
  const replies = ids.map((_, i) => {
    if (i < 20) return i < 15 ? answer('fair') : answer('unfair', [QUOTE]);
    return i === 20 ? answer('fair') : answer('unfair', [QUOTE]);
  });
  const r = await screen(fx, { replies, argv: compareArgs(list) });
  assert.match(r.out, /^compare claude-fable-5-2: fair 15\/20; unfair 19\/20; unknown 0; left 0; not eligible 0$/m);
  assert.match(r.out, /^does not pass$/m);
});

test('a label set while the batch waited stays with its why: the answer is only logged, with its verdict', async () => {
  const fx = fixture({ chain: [API], cap: 5 });
  const api = batchApi();
  api.status = 'in_progress';
  await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  write(fx.file('case-1'), JSON.stringify({ ...fx.read(), fair: false, fairWhy: 'by hand' }));
  api.status = 'ended';
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(r.code, 0, r.err);
  assert.equal(fx.read().fair, false);
  assert.equal(fx.read().fairWhy, 'by hand');
  assert.deepEqual(logRows(fx).map((row) => [row.case, row.verdict, row.batch]), [['case-1', 'fair', BATCH_ID]]);
});

// Submits a --paid run that stays pending, then ends its batch: the next command with `argv` collects it.
async function pendingBatch(fx, api, argv = PAID) {
  api.status = 'in_progress';
  const r = await screen(fx, { argv, fetch: api.fetch, ...clockAt() });
  api.status = 'ended';
  return r;
}

test('a failed answer of the collected job whose case is asked again is counted by the new batch alone', async () => {
  const fx = fixture({ cases: [{}, {}], chain: [API], cap: 5 });
  const api = batchApi([[ERRORED, message('{"verdict":', 'max_tokens')]]);
  await pendingBatch(fx, api);
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(api.posts.length, 2);
  assert.match(r.out, /^failed 0$/m);
  assert.match(r.out, /^fair 2: case-1, case-2$/m);
  assert.equal(r.err, '');
  assert.equal(r.code, 0);
});

test('a failed answer whose case is not asked again stays reported; one that fails again is counted once', async () => {
  const fx = fixture({ cases: [{}, {}], chain: [API], cap: 5 });
  const api = batchApi([[message('{"verdict":', 'max_tokens'), ERRORED], [verdictMessage('maybe')]]);
  await pendingBatch(fx, api);
  write(fx.file('case-2'), JSON.stringify({ ...fx.read('case-2'), fair: true, fairWhy: 'by hand' }));
  const r = await screen(fx, { argv: PAID, fetch: api.fetch, ...clockAt() });
  assert.equal(api.posts.length, 2);
  assert.equal(api.posts[1].length, 1);
  assert.match(r.out, /^failed 1: case-1$/m);
  assert.match(r.err, /: 2 answer\(s\) with no usable output/);
  assert.equal(r.code, 1);
});

test('--compare counts a failed answer it asks again by the new batch alone, and keeps one it cannot ask again', async () => {
  const labelled = [{ check: 'pass', fair: true }, { check: 'pass', fair: true }];
  for (const [deleted, code, said] of [[false, 0, /^$/], [true, 1, /: 1 answer\(s\) with no usable output/]]) {
    const fx = fixture({ cases: labelled, chain: [API], cap: 5 });
    const list = join(fx.dir, 'ids.txt');
    write(list, 'case-1\ncase-2\n');
    const argv = [...compareArgs(list), '--paid'];
    const api = batchApi([[ERRORED, message('{"verdict":', 'max_tokens')]]);
    await pendingBatch(fx, api, argv);
    if (deleted) rmSync(dirname(fx.file('case-1')), { recursive: true, force: true });
    const r = await screen(fx, { argv, fetch: api.fetch, ...clockAt() });
    assert.equal(api.posts.length, 2);
    assert.match(r.err, said);
    assert.equal(r.code, code, r.err);
  }
});

test('--paid reads a ~/ key file from HOME, not from the home the sandbox denies', async () => {
  const fromFile = { file: '~/key-file' };
  // case-2 is already labelled: the comparison's own case, since the fake API gives every batch the same id.
  const fx = fixture({ cases: [{}, { check: 'pass', fair: true }], chain: [{ name: 'api', env: { ANTHROPIC_API_KEY: fromFile }, paid: true }], cap: 5 });
  const account = join(fx.dir, 'account-home');
  write(join(fx.home, 'key-file'), 'from-env-home\n');
  write(join(account, 'key-file'), 'from-account-home\n');
  const api = batchApi();
  const sent = [];
  const fetch = (url, init = {}) => {
    sent.push(init.headers['x-api-key']);
    return api.fetch(url, init);
  };
  const list = join(fx.dir, 'ids.txt');
  write(list, 'case-2\n');
  // Each command submits, stays pending and is collected by the next one, so both the collect and the submit are covered.
  for (const argv of [PAID, [...compareArgs(list), '--paid']]) {
    api.status = 'in_progress';
    await screen(fx, { argv, fetch, home: account, ...clockAt() });
    api.status = 'ended';
    const r = await screen(fx, { argv, fetch, home: account, ...clockAt() });
    assert.equal(r.code, 0, r.err);
  }
  assert.equal(api.posts.length, 2);
  assert.deepEqual([...new Set(sent)], ['from-env-home']);
});

test('the two role names of the same cases share one job, for the screen and the comparison', async () => {
  // case-2 is already labelled: the comparison's own case, since the fake API gives every batch the same id.
  const fx = fixture({ cases: [{}, { check: 'pass', fair: true }], chain: [API], cap: 5 });
  const api = batchApi();
  const asRole = (role, ...rest) => ['--role', role, ...rest, '--paid'];
  const list = join(fx.dir, 'ids.txt');
  write(list, 'case-2\n');
  for (const [posts, command, rest] of [[1, 'screen', []], [2, 'compare', ['--compare', list]]]) {
    await pendingBatch(fx, api, asRole('tdd-implementer', ...rest));
    api.status = 'in_progress';
    const waiting = await screen(fx, { argv: asRole('complex-implementer', ...rest), fetch: api.fetch, ...clockAt() });
    assert.equal(api.posts.length, posts, command);
    assert.match(waiting.err, /batch msgbatch_1 pending/);
    api.status = 'ended';
    const r = await screen(fx, { argv: asRole('complex-implementer', ...rest), fetch: api.fetch, ...clockAt() });
    assert.equal(api.posts.length, posts, command);
    assert.equal(r.code, 0, r.err);
    assert.ok(existsSync(join(fx.evals, 'batch', 'done', `${command}-tdd-implementer-${SCREEN_MODEL}-${BATCH_ID}.json`)), command);
  }
  assert.deepEqual(logRows(fx).map((row) => [row.case, row.role]), [['case-1', 'complex-implementer'], ['case-2', 'complex-implementer']]);
});

test('--model is accepted by its exact listed name only', async () => {
  for (const model of ['constructor', 'claude-fable-5-2[1m]', 'claude-fable-5-2-20261001']) {
    const bad = await screen(fixture(), { argv: ['--role', 'tdd-implementer', '--model', model] });
    assert.equal(bad.code, 2, model);
    assert.deepEqual([bad.wraps.length, bad.calls.length], [0, 0], model);
  }
});
