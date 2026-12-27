import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { main as evalMain } from '../cli/eval.mjs';
import { main } from '../cli/eval-matrix-screen.mjs';
import { casesDir } from '../cli/lib/eval-matrix-cases.mjs';
import { cleanerOf } from '../cli/lib/eval-matrix-clean.mjs';
import { gitEnv, replayReposPath } from '../cli/lib/eval-matrix-repos.mjs';
import { SCREEN_MODEL } from '../cli/lib/eval-matrix-screen.mjs';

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
function fixture({ cases = [{}], chain = [PRO], repos } = {}) {
  const dir = mkdtempSync(join(scratch, 'fx-'));
  const home = join(dir, 'home');
  const evals = join(dir, 'evals');
  mkdirSync(home);
  const env = {
    HOME: home, PATH: `${join(home, 'screen-home-bin')}:${process.env.PATH}`, TRIQUAL_EVALS_DIR: evals,
    TRIQUAL_EVAL_AUTH_FILE: join(dir, 'auth.json'), ANTHROPIC_API_KEY: 'paid-key', GIT_CONFIG_NOSYSTEM: '1',
  };
  write(env.TRIQUAL_EVAL_AUTH_FILE, JSON.stringify({ chain }));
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
async function screen(fx, { replies = [answer('fair')], sandbox } = {}) {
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
  const code = await main(['--role', 'tdd-implementer'], {
    env: fx.env, home: fx.home, stdout: out, stderr: err, spawn, sandbox: sandbox ?? recorder,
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
  assert.equal(r.out, 'checked 1: case-1\nfailed 0\nfair 0\nunfair 0\nunknown 0\n');
});

test('the check keeps nothing of what its test runs printed: the store holds the case file alone', async () => {
  const fx = fixture({ cases: [{ testCommand: 'echo ORACLE-OUTPUT; node --test test/b.test.mjs' }] });
  const r = await screen(fx);
  assert.equal(fx.read().check, 'pass');
  assert.equal(r.calls.length, 1);
  const files = readdirSync(fx.evals, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  assert.deepEqual(files, [fx.file('case-1')]);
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
  assert.match(r.err, /subscription/);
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
  assert.equal(r.out, 'checked 0\nfailed 1: case-1\nfair 0\nunfair 0\nunknown 0\n');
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
  assert.equal(r.out, 'checked 0\nfailed 1: case-1\nfair 0\nunfair 0\nunknown 0\n');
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
