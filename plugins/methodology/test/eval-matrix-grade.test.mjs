import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cloneAt, removeClone } from '../cli/lib/eval-matrix-clone.mjs';
import { gradeRun, gradingEnv, validateCase } from '../cli/lib/eval-matrix-grade.mjs';
import { gitEnv } from '../cli/lib/eval-matrix-repos.mjs';

// Invented repo only, in a temporary directory that is removed at the end. The test process runs git with a temporary HOME and
// XDG_CONFIG_HOME and no system config, so no machine config reaches a fixture commit or a clone.
const scratch = mkdtempSync(join(tmpdir(), 'eval-matrix-grade-'));
const home = join(scratch, 'home');
const xdg = join(scratch, 'xdg');
const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
const direct = (argv) => argv;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000, env: gitEnv({ HOME: home, XDG_CONFIG_HOME: xdg, GIT_CONFIG_NOSYSTEM: '1' }) });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

const commitAll = (cwd, message) => {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD').trim();
};

const write = (cwd, path, body) => {
  const full = join(cwd, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
};

const writeOriginalSource = (dir) => {
  write(dir, 'src/b.mjs', 'export function mul(a, b) { return a * b; }\n');
};

const HIDDEN_TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { mul } from '../src/b.mjs';",
  '',
  "test('mul', () => {",
  '  assert.equal(mul(2, 3), 6);',
  '});',
  '',
].join('\n');

let repo;
let base;
let original;
let supportOriginal;
let brokenOriginal;
let kase;
let kaseWithSupport;
let unit;
let clone;
let cloneBase;
let cloneWithSetupLink;
let cloneWithSetupLinkBase;

before(() => {
  mkdirSync(home);
  mkdirSync(xdg);
  for (const [key, value] of [['HOME', home], ['XDG_CONFIG_HOME', xdg], ['GIT_CONFIG_NOSYSTEM', '1']]) process.env[key] = value;
  repo = join(scratch, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'src/a.mjs', 'export function add(a, b) { return a + b; }\n');
  write(repo, 'test/a.test.mjs', "import test from 'node:test'; test('a', () => {});\n");
  base = commitAll(repo, 'feat: a');

  writeOriginalSource(repo);
  write(repo, 'test/b.test.mjs', HIDDEN_TEST);
  original = commitAll(repo, 'feat: b');

  git(repo, 'checkout', '-q', '-b', 'support', base);
  writeOriginalSource(repo);
  write(repo, 'fixtures/h.json', '{ "a": 2, "b": 3, "product": 6 }\n');
  write(repo, 'test/b.test.mjs', [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "import { mul } from '../src/b.mjs';",
    '',
    "test('mul with support', () => {",
    "  const { a, b, product } = JSON.parse(readFileSync(new URL('../fixtures/h.json', import.meta.url), 'utf8'));",
    '  assert.equal(mul(a, b), product);',
    '});',
    '',
  ].join('\n'));
  supportOriginal = commitAll(repo, 'feat: b with support');

  git(repo, 'checkout', '-q', '-b', 'broken', base);
  write(repo, 'src/b.mjs', 'export function mul() { return 0; }\n');
  write(repo, 'test/b.test.mjs', HIDDEN_TEST);
  brokenOriginal = commitAll(repo, 'feat: b, wrong');
  git(repo, 'checkout', '-q', 'main');

  kase = { base, original, hiddenTests: ['test/b.test.mjs'], supportFiles: [], testCommand: 'node --test test/b.test.mjs' };
  kaseWithSupport = { base, original: supportOriginal, hiddenTests: ['test/b.test.mjs'], supportFiles: ['fixtures/h.json'], testCommand: 'node --test test/b.test.mjs' };
  unit = { home: join(scratch, 'unit-home'), tmp: join(scratch, 'unit-tmp') };
  mkdirSync(unit.home);
  mkdirSync(unit.tmp);
});

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  ({ dir: clone, base: cloneBase } = cloneAt(repo, base));
  ({ dir: cloneWithSetupLink, base: cloneWithSetupLinkBase } = cloneAt(repo, base));
  symlinkSync(repo, join(cloneWithSetupLink, 'node_modules'));
});

afterEach(() => {
  if (clone) removeClone(clone);
  if (cloneWithSetupLink) removeClone(cloneWithSetupLink);
});

const grade = (over = {}) => gradeRun({ repo, clone, cloneBase, kase, env: process.env, unit, wrap: direct, ...over });

test('the original change passes', () => {
  writeOriginalSource(clone);
  assert.equal(grade().outcome, 'pass');
});
test('the test command output is kept in outputFile: a failing run shows which test failed', () => {
  const outputFile = join(scratch, 'grade-output.txt');
  write(clone, 'src/b.mjs', 'export function mul() { return 0; }\n');
  assert.equal(grade({ outputFile }).outcome, 'tests-failed');
  const text = readFileSync(outputFile, 'utf8');
  assert.match(text, /mul/);
  assert.match(text, /0 !== 6/);
});
test('the mask text is replaced in the kept test output', () => {
  const outputFile = join(scratch, 'grade-masked.txt');
  write(clone, 'src/b.mjs', 'console.log("printed not-a-real-credential");\nexport function mul() { return 0; }\n');
  assert.equal(grade({ outputFile, mask: 'not-a-real-credential' }).outcome, 'tests-failed');
  const text = readFileSync(outputFile, 'utf8');
  assert.match(text, /printed \[credential removed\]/);
  assert.doesNotMatch(text, /not-a-real-credential/);
});
test('a run with no change leaves no outputFile: its tests never ran', () => {
  const outputFile = join(scratch, 'grade-no-change.txt');
  assert.equal(grade({ outputFile }).outcome, 'no-change');
  assert.equal(existsSync(outputFile), false);
});
test('setup output listed in setupPaths is not a change', () => {
  // a node_modules symlink created by setup, recorded right after setup
  const r = grade({ clone: cloneWithSetupLink, cloneBase: cloneWithSetupLinkBase, kase: { ...kase, setupPaths: ['node_modules'] } });
  assert.equal(r.outcome, 'no-change');
});
test('no change is no-change', () => {
  assert.equal(grade().outcome, 'no-change');
});
test('the diff is taken against the clone commit', () => {
  // the clone's base commit is not kase.base: a diff against kase.base would list every file of the clone
  assert.notEqual(cloneBase, base);
  assert.equal(grade({ kase: { ...kase, base: 'f'.repeat(40) } }).outcome, 'no-change');
});
test('editing only the hidden test is no-change', () => {
  writeFileSync(join(clone, 'test/b.test.mjs'), "import test from 'node:test'; test('ok', () => {});\n");
  assert.equal(grade().outcome, 'no-change');
});
test('a trivially passing test plus a wrong source change still fails after the overwrite', () => {
  writeFileSync(join(clone, 'test/b.test.mjs'), "import test from 'node:test'; test('ok', () => {});\n");
  writeFileSync(join(clone, 'src/b.mjs'), 'export const mul = () => 0;\n');
  assert.equal(grade().outcome, 'tests-failed');
});
test('a missing support file is restored before the tests run', () => {
  writeOriginalSource(clone); // the support fixture file is not written by the "model"
  assert.equal(grade({ kase: kaseWithSupport }).outcome, 'pass');
});
test('{{WORK}} in the test command is the clone', () => {
  writeOriginalSource(clone);
  assert.equal(grade({ kase: { ...kase, testCommand: 'node --test {{WORK}}/test/b.test.mjs' } }).outcome, 'pass');
});
test('a hanging test command is timeout', () => {
  writeOriginalSource(clone);
  assert.equal(grade({ kase: { ...kase, testCommand: 'sleep 5' }, timeoutSeconds: 1 }).outcome, 'timeout');
});
test('editing only a support file is no-change, a failed restore is setup-failed, and a committed source change passes', () => {
  write(clone, 'fixtures/h.json', '{ "a": 0 }\n');
  assert.equal(grade({ kase: kaseWithSupport }).outcome, 'no-change');
  writeOriginalSource(clone);
  commitAll(clone, 'feat: committed by model');
  assert.equal(grade({ kase: { ...kase, original: 'f'.repeat(40) } }).outcome, 'setup-failed');
  assert.equal(grade().outcome, 'pass');
});
test('every git command on the clone and the test command go through wrap, with the unit HOME and TMPDIR', () => {
  writeOriginalSource(clone);
  const logFile = join(scratch, 'wrap-env.log');
  const profileFile = join(scratch, 'profile.sb');
  const wrapped = [];
  // The recorder runs the argv unchanged after it logs the HOME and TMPDIR the wrapped process sees.
  const wrap = (argv, opts) => {
    assert.equal(opts.profileFile, profileFile);
    wrapped.push(argv);
    return ['/bin/sh', '-c', 'printf "%s\\t%s\\n" "$HOME" "$TMPDIR" >> "$1" && shift && exec "$@"', 'wrap', logFile, ...argv];
  };
  assert.equal(grade({ wrap, profileFile }).outcome, 'pass');
  assert.ok(wrapped.some((a) => a.includes('add')), 'git add goes through wrap');
  assert.ok(wrapped.some((a) => a.includes('diff')), 'git diff goes through wrap');
  assert.ok(wrapped.some((a) => a.at(-1) === kase.testCommand), 'the test command goes through wrap');
  const lines = readFileSync(logFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, wrapped.length);
  for (const line of lines) assert.equal(line, `${unit.home}\t${unit.tmp}`);
});
test('a hidden test is not restored through a link that leaves the clone', () => {
  writeOriginalSource(clone);
  const outside = join(scratch, 'outside-grade');
  mkdirSync(outside);
  rmSync(join(clone, 'test'), { recursive: true, force: true });
  symlinkSync(outside, join(clone, 'test'));
  assert.equal(grade().outcome, 'setup-failed');
  assert.equal(existsSync(join(outside, 'b.test.mjs')), false);
});

test('grading gets no credential and no GIT_* variable but GIT_CONFIG_NOSYSTEM', () => {
  assert.deepEqual(Object.keys(gradingEnv({ PATH: 'p', GH_TOKEN: 'x', ANTHROPIC_API_KEY: 'y', CLAUDE_CODE_OAUTH_TOKEN: 'z' })), ['PATH']);
  assert.deepEqual(Object.keys(gradingEnv({ PATH: 'p', GIT_DIR: 'g', GIT_CONFIG_NOSYSTEM: '1', DB_PASSWORD: 'p', MY_SECRET: 's' })), ['PATH', 'GIT_CONFIG_NOSYSTEM']);
});

test('grading keeps no XDG_* variable, so git reads no configuration from the home', () => {
  assert.deepEqual(Object.keys(gradingEnv({ PATH: 'p', XDG_CONFIG_HOME: '/x', XDG_CACHE_HOME: '/c' })), ['PATH']);
  // A git/config that git cannot read stands for one under the home that the sandbox denies.
  const config = join(scratch, 'bad-xdg');
  write(config, 'git/config', '[broken\n');
  writeOriginalSource(clone);
  assert.equal(grade({ env: { ...process.env, XDG_CONFIG_HOME: config } }).outcome, 'pass');
});

test('validateCase: a case whose base passes is passes-at-base', () => {
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const args = { repo, kase: { ...kase, testCommand: 'node --test test/a.test.mjs' }, entry, env: process.env, unit: { clone: join(scratch, 'v1'), ...unit }, wrap: direct };
  assert.equal(validateCase(args), 'passes-at-base');
  assert.equal(existsSync(join(scratch, 'v1')), false);
});
test('validateCase: the original solution must pass', () => {
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const broken = { repo, kase: { ...kase, original: brokenOriginal }, entry, env: process.env, unit: { clone: join(scratch, 'v2'), ...unit }, wrap: direct };
  assert.equal(validateCase(broken), 'fails-at-original');
});
test('validateCase: a case that fails at base and passes at original is pass', () => {
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const args = { repo, kase, entry, env: process.env, unit: { clone: join(scratch, 'v3'), ...unit }, wrap: direct };
  assert.equal(validateCase(args), 'pass');
  assert.equal(existsSync(join(scratch, 'v3')), false);
});
test('validateCase: a missing original is clone-failed and a failing setup is setup-failed', () => {
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const missing = { repo, kase: { ...kase, original: 'f'.repeat(40) }, entry, env: process.env, unit: { clone: join(scratch, 'v4'), ...unit }, wrap: direct };
  assert.equal(validateCase(missing), 'clone-failed');
  const setupFails = { repo, kase, entry: { setup: 'exit 3', timeoutSeconds: 60 }, env: process.env, unit: { clone: join(scratch, 'v5'), ...unit }, wrap: direct };
  assert.equal(validateCase(setupFails), 'setup-failed');
});
test('validateCase: a test run that times out or never launches is its own reason, not a verdict on the case', () => {
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const check = (testCommand, over = {}) => validateCase({
    repo, kase: { ...kase, testCommand }, entry, env: process.env, unit: { clone: join(scratch, 'v6'), ...unit }, wrap: direct, timeoutSeconds: 1, ...over,
  });
  assert.equal(check('sleep 5'), 'timeout'); // at base
  assert.equal(check('test -f src/b.mjs && sleep 5'), 'timeout'); // at original
  assert.equal(check('true', { wrap: () => [join(scratch, 'no-such-program')] }), 'launch-failed');
  assert.equal(check('test -f src/b.mjs && kill -9 $$'), 'launch-failed'); // killed by a signal: no exit code
});

// A stand-in for the cleaner: `change` rewrites a file's text, and the paths it was given are recorded.
const cleanerOf = (change, paths = []) => ({
  text: (text, path) => {
    paths.push(path);
    return change(text, path);
  },
  hasName: () => false,
});

test('validateCase: with clean, the hidden test and the support files come from the source repository in both clones', () => {
  const paths = [];
  // Either change alone would make the oracle run fail.
  const clean = cleanerOf((text) => text.replace('mul(a, b), product', 'mul(a, b), 0').replace('"product": 6', '"product": 7'), paths);
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const args = { repo, kase: kaseWithSupport, entry, env: process.env, unit: { clone: join(scratch, 'v7'), ...unit }, wrap: direct, clean };
  assert.equal(validateCase(args), 'pass');
  assert.ok(paths.includes('test/b.test.mjs') && paths.includes('fixtures/h.json'), 'the clone was cleaned');
});
test('validateCase: with a clean that breaks the source of the original, the case is fails-at-original', () => {
  const clean = cleanerOf((text, path) => (path === 'src/b.mjs' ? text.replace('a * b', 'a + b') : text));
  const entry = { setup: 'true', timeoutSeconds: 60 };
  const args = { repo, kase, entry, env: process.env, unit: { clone: join(scratch, 'v8'), ...unit }, wrap: direct, clean };
  assert.equal(validateCase(args), 'fails-at-original');
});
test('validateCase: with clean, a restore that fails on the second clone is clone-failed', () => {
  const outside = join(scratch, 'outside-validate');
  mkdirSync(outside);
  // Only the original has src/b.mjs: there, setup makes `test` a link that leaves the clone.
  const entry = { setup: `if test -f src/b.mjs; then rm -rf test && ln -s '${outside}' test; fi`, timeoutSeconds: 60 };
  const args = { repo, kase, entry, env: process.env, unit: { clone: join(scratch, 'v9'), ...unit }, wrap: direct, clean: cleanerOf((text) => text) };
  assert.equal(validateCase(args), 'clone-failed');
  assert.equal(existsSync(join(outside, 'b.test.mjs')), false);
});
