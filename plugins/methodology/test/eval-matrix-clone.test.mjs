import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { cloneAt, removeClone } from '../cli/lib/eval-matrix-clone.mjs';

// A private temp root: the triqual-replay-* counts below must see only this file's dirs,
// not the clones of test files running concurrently (os.tmpdir() reads TMPDIR on each call).
const privateTmp = mkdtempSync(join(tmpdir(), 'clone-tmp-'));
process.env.TMPDIR = privateTmp;
// Every git call runs with a temporary HOME and XDG config and no system config: no machine config is read.
process.env.HOME = join(privateTmp, 'home');
process.env.XDG_CONFIG_HOME = join(privateTmp, 'xdg');
process.env.GIT_CONFIG_NOSYSTEM = '1';

// Invented repo, commits and author only. Runs git with an args array and a timeout; `{ allowFail: true }` returns the raw result.
function git(cwd, ...args) {
  const last = args.at(-1);
  const opts = last && typeof last === 'object' && !Array.isArray(last) ? args.pop() : {};
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (opts.allowFail) return r;
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

const commitFiles = (cwd, names, message) => {
  for (const name of names) {
    mkdirSync(join(cwd, name, '..'), { recursive: true });
    writeFileSync(join(cwd, name), `${name}\n`);
    git(cwd, 'add', name);
  }
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
};

const replayDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith('triqual-replay-')).length;

let repo;
let firstSha;
let originalSha;
let secretBlob;

before(() => {
  repo = join(privateTmp, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  commitFiles(repo, ['a.txt'], 'feat: a');
  firstSha = git(repo, 'rev-parse', 'HEAD').trim();
  commitFiles(repo, ['b.txt', 'secret/key.txt'], 'feat: the hidden change');
  originalSha = git(repo, 'rev-parse', 'HEAD').trim();
  secretBlob = git(repo, 'rev-parse', `${originalSha}:secret/key.txt`).trim();
});

after(() => {
  rmSync(privateTmp, { recursive: true, force: true });
});

test('a clone has no remote; its HEAD is the one base commit, detached', () => {
  const { dir, base } = cloneAt(repo, firstSha);
  try {
    assert.equal(git(dir, 'remote').trim(), '');
    assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), base);
    assert.equal(git(dir, 'symbolic-ref', '-q', 'HEAD', { allowFail: true }).status, 1); // detached
    assert.equal(git(dir, 'rev-list', '--count', '--all').trim(), '1');
  } finally { removeClone(dir); }
});

test('the base commit has neither the message nor the parent of the sha', () => {
  const { dir, base } = cloneAt(repo, originalSha);
  try {
    assert.equal(git(dir, 'show', '-s', '--format=%s', base).trim(), 'replay base');
    assert.equal(git(dir, 'rev-parse', '--verify', '-q', `${base}^`, { allowFail: true }).status, 1);
  } finally { removeClone(dir); }
});

test('a commit inside the clone leaves the main checkout unchanged', () => {
  const before = git(repo, 'for-each-ref').trim();
  const { dir } = cloneAt(repo, firstSha);
  try {
    commitFiles(dir, ['x.txt'], 'x');
  } finally { removeClone(dir); }
  assert.equal(git(repo, 'for-each-ref').trim(), before);
  assert.equal(existsSync(dir), false);
});

test('the clone has no hooks', () => {
  writeFileSync(join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { dir } = cloneAt(repo, firstSha);
  try {
    assert.equal(existsSync(join(dir, '.git/hooks/pre-commit')), false);
    assert.equal(git(dir, 'config', '--get', 'core.hooksPath', { allowFail: true }).stdout.trim(), '');
  } finally { removeClone(dir); }
});

test('an unknown sha throws "clone failed" and leaves no directory', () => {
  const before = replayDirs();
  assert.throws(() => cloneAt(repo, 'f'.repeat(40)), /^Error: clone failed$/);
  assert.equal(replayDirs(), before);
});

test('the clone holds no history beyond the base: no refs, no alternates, the later commit is unreachable', () => {
  const { dir, base } = cloneAt(repo, firstSha);
  try {
    assert.equal(git(dir, 'for-each-ref').trim(), '');
    assert.equal(git(dir, 'rev-list', '--all').trim(), base);
    assert.equal(git(dir, 'cat-file', '-e', originalSha, { allowFail: true }).status === 0, false);
    assert.equal(git(dir, 'show', 'main:b.txt', { allowFail: true }).status === 0, false);
    assert.equal(existsSync(join(dir, '.git/objects/info/alternates')), false);
    assert.equal(git(dir, 'remote').trim(), '');
  } finally { removeClone(dir); }
});

test('a sha that is not a full hex object name throws "clone failed"', () => {
  assert.throws(() => cloneAt(repo, '--upload-pack=true'), /^Error: clone failed$/);
  assert.throws(() => cloneAt(repo, 'main'), /^Error: clone failed$/);
});

test('an excluded path is in no object of the clone', () => {
  const { dir, base } = cloneAt(repo, originalSha, { exclude: ['secret'] });
  try {
    const objects = git(dir, 'cat-file', '--batch-all-objects', '--batch-check');
    for (const sha of [secretBlob, firstSha, originalSha]) assert.ok(!objects.includes(sha));
    assert.equal(git(dir, 'rev-list', '--count', '--all').trim(), '1');
    assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), base);
    assert.equal(existsSync(join(dir, 'secret')), false);
    assert.equal(existsSync(join(dir, 'b.txt')), true);
  } finally { removeClone(dir); }
});

test('an excluded path the sha does not hold is not an error', () => {
  const { dir } = cloneAt(repo, originalSha, { exclude: ['no/such/file.txt'] });
  try {
    assert.equal(existsSync(join(dir, 'b.txt')), true);
  } finally { removeClone(dir); }
});

test('an inherited GIT_DIR cannot point git at another repository', () => {
  // A throwaway repository that GIT_DIR names: the clone of `repo` must leave its index and refs alone.
  const scratch = join(privateTmp, 'scratch');
  mkdirSync(scratch);
  git(scratch, 'init', '-q', '-b', 'main');
  commitFiles(scratch, ['s.env'], 'scratch');
  writeFileSync(join(scratch, 'staged.txt'), 'staged\n');
  git(scratch, 'add', 'staged.txt');
  const index = readFileSync(join(scratch, '.git/index'));
  const refs = git(scratch, 'for-each-ref');
  const status = git(scratch, 'status', '--porcelain');
  const hadGitDir = Object.hasOwn(process.env, 'GIT_DIR');
  const previousGitDir = process.env.GIT_DIR;
  let dir;
  process.env.GIT_DIR = join(scratch, '.git');
  try {
    ({ dir } = cloneAt(repo, originalSha, { exclude: ['secret'] }));
  } finally {
    if (hadGitDir) process.env.GIT_DIR = previousGitDir;
    else delete process.env.GIT_DIR;
  }
  try {
    assert.equal(existsSync(join(dir, 'b.txt')), true);
    assert.equal(existsSync(join(dir, 'secret')), false);
  } finally { removeClone(dir); }
  assert.deepEqual(readFileSync(join(scratch, '.git/index')), index);
  assert.equal(git(scratch, 'for-each-ref'), refs);
  assert.equal(git(scratch, 'status', '--porcelain'), status);
});

test('the dir option clones into the given directory', () => {
  const target = join(privateTmp, 'target');
  const { dir, base } = cloneAt(repo, firstSha, { dir: target });
  try {
    assert.equal(dir, target);
    assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), base);
  } finally { removeClone(dir); }
});

// A `git` on PATH that records where each call runs, then runs the real one: it shows where the throwaway repository is.
test('with dir, the throwaway repository is built beside it, not in the system temp directory', () => {
  const at = join(privateTmp, 'unit', 'nested');
  const log = join(privateTmp, 'git-cwds');
  const shim = join(privateTmp, 'shim');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  mkdirSync(shim);
  writeFileSync(join(shim, 'git'), `#!/bin/sh\npwd -P >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${shim}${delimiter}${path}`;
  try {
    cloneAt(repo, originalSha, { dir: join(at, 'clone') });
  } finally {
    process.env.PATH = path;
  }
  const works = readFileSync(log, 'utf8').split('\n').filter((cwd) => basename(cwd).startsWith('triqual-replay-'));
  assert.ok(works.length > 0);
  for (const work of works) assert.equal(dirname(work), realpathSync(at));
  assert.deepEqual(readdirSync(at), ['clone']);
  // A failed clone takes the parents it made with it.
  assert.throws(() => cloneAt(repo, 'f'.repeat(40), { dir: join(privateTmp, 'gone', 'nested', 'clone') }), /^Error: clone failed$/);
  assert.equal(existsSync(join(privateTmp, 'gone')), false);
});

// A stand-in for the cleaner: it replaces one marker word, knows one made-up name and records the paths it is given.
const MARKER = 'plumbago';
const NAME = 'Zelmira Quintanar';
const cleaner = (paths = []) => ({
  text: (text, path) => {
    paths.push(path);
    return text.replaceAll(MARKER, 'redacted');
  },
  hasName: (text) => text.includes(NAME),
});

// A repository of one commit in the private temp root: `files` maps a path to its content, `links` a path to its target.
function fixture(label, files, { links = {}, executable = [] } = {}) {
  const dir = join(privateTmp, label);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body, { mode: executable.includes(name) ? 0o755 : 0o644 });
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(dir, name));
  git(dir, 'add', '-A');
  return { dir, sha: commitStaged(dir) };
}

function commitStaged(dir) {
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'feat: fixture');
  return git(dir, 'rev-parse', 'HEAD').trim();
}

const everyObject = (dir) => git(dir, 'cat-file', '--batch-all-objects', '--batch');

test('with clean, a text file holds the cleaned text, no object holds the original, and modes are kept', () => {
  const source = fixture('clean-text', {
    'a.txt': `${MARKER} one\n`, 'run.sh': `#!/bin/sh\n# ${MARKER}\n`, 'keep.txt': 'kept\n',
  }, { executable: ['run.sh'] });
  const { dir, base } = cloneAt(source.dir, source.sha, { clean: cleaner() });
  try {
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'redacted one\n');
    assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'kept\n');
    assert.ok(!everyObject(dir).includes(MARKER));
    assert.equal(git(dir, 'rev-list', '--count', '--all').trim(), '1');
    assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), base);
    assert.equal(statSync(join(dir, 'run.sh')).mode & 0o100, 0o100);
    assert.match(git(dir, 'ls-files', '-s', 'run.sh'), /^100755 /);
    assert.equal(git(dir, 'status', '--porcelain'), '');
  } finally { removeClone(dir); }
});

test('with clean, a binary file, a file that is not UTF-8 and a symbolic link are unchanged', () => {
  const binary = Buffer.from(`${MARKER}\0tail\n`);
  const latin = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${MARKER}\n`)]);
  const target = `${MARKER}-target`;
  const source = fixture('clean-unchanged', { 'nul.bin': binary, 'latin.txt': latin, 'text.txt': `${MARKER}\n` }, { links: { link: target } });
  const paths = [];
  const { dir } = cloneAt(source.dir, source.sha, { clean: cleaner(paths) });
  try {
    assert.equal(readFileSync(join(dir, 'text.txt'), 'utf8'), 'redacted\n');
    assert.deepEqual(readFileSync(join(dir, 'nul.bin')), binary);
    assert.deepEqual(readFileSync(join(dir, 'latin.txt')), latin);
    assert.equal(readlinkSync(join(dir, 'link')), target);
    assert.deepEqual(paths, ['text.txt']);
  } finally { removeClone(dir); }
});

test('clean.text gets the path from the repository root, spaces and non-ASCII letters included', () => {
  const nested = 'deep/dir with space/se\u00f1al.txt';
  const source = fixture('clean-paths', { 'a.txt': 'a\n', [nested]: `${MARKER}\n` });
  const paths = [];
  const { dir } = cloneAt(source.dir, source.sha, { clean: cleaner(paths) });
  try {
    assert.deepEqual(paths.toSorted(), ['a.txt', nested]);
    assert.equal(readFileSync(join(dir, nested), 'utf8'), 'redacted\n');
    assert.equal(git(dir, 'status', '--porcelain'), '');
  } finally { removeClone(dir); }
});

test('with clean, a name in a tracked path or a link target is "clone failed", unless the path is excluded', () => {
  const byPath = fixture('name-path', { 'a.txt': 'a\n', [`notes/${NAME}.txt`]: 'n\n' });
  const byTarget = fixture('name-target', { 'a.txt': 'a\n' }, { links: { link: `notes/${NAME}` } });
  for (const [source, excluded] of [[byPath, 'notes'], [byTarget, 'link']]) {
    const count = replayDirs();
    assert.throws(() => cloneAt(source.dir, source.sha, { clean: cleaner() }), /^Error: clone failed$/);
    assert.equal(replayDirs(), count);
    const { dir } = cloneAt(source.dir, source.sha, { exclude: [excluded], clean: cleaner() });
    try {
      assert.equal(existsSync(join(dir, 'a.txt')), true);
    } finally { removeClone(dir); }
  }
});

test('with clean, a tracked submodule entry does not fail the clone', () => {
  const source = fixture('clean-submodule', { 'a.txt': `${MARKER}\n` });
  git(source.dir, 'update-index', '--add', '--cacheinfo', `160000,${source.sha},sub`);
  const sha = commitStaged(source.dir);
  const { dir } = cloneAt(source.dir, sha, { clean: cleaner() });
  try {
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'redacted\n');
    assert.equal(git(dir, 'ls-files', '-s', 'sub').trim(), `160000 ${source.sha} 0\tsub`);
  } finally { removeClone(dir); }
});

test('with clean, a file of 2 MB is cleaned', () => {
  const rest = `${'x'.repeat(2 * 1024 * 1024)}\n`;
  const source = fixture('clean-big', { 'big.txt': `${MARKER}\n${rest}` });
  const { dir } = cloneAt(source.dir, source.sha, { clean: cleaner() });
  try {
    assert.equal(readFileSync(join(dir, 'big.txt'), 'utf8'), `redacted\n${rest}`);
  } finally { removeClone(dir); }
});
