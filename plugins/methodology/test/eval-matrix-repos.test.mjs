import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LAUNCHER,
  OUTPUT_TAIL_BYTES,
  replayReposPath,
  loadReplayRepos,
  runShell,
  runSetup,
  sourceRepo,
} from '../cli/lib/eval-matrix-repos.mjs';

// Every git call runs with a temporary HOME and XDG config and no system config: no machine config is read.
const tmp = mkdtempSync(join(tmpdir(), 'eval-matrix-repos-'));
process.env.HOME = join(tmp, 'home');
process.env.XDG_CONFIG_HOME = join(tmp, 'xdg');
process.env.GIT_CONFIG_NOSYSTEM = '1';

const readdirSyncNames = (directory) => readdirSync(directory).sort();

// Invented repositories and commits only.
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const commitFile = (cwd, name) => {
  writeFileSync(join(cwd, name), `${name}\n`);
  git(cwd, 'add', name);
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `add ${name}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

let f;
let dir;
let repo;
let other;
let base;
let original;
let otherBase;
const load = () => loadReplayRepos(f);

before(() => {
  f = join(tmp, 'replay-repos.json');
  dir = join(tmp, 'dir');
  mkdirSync(dir, { recursive: true });
  repo = join(tmp, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  base = commitFile(repo, 'a.txt');
  original = commitFile(repo, 'b.txt');
  other = join(tmp, 'other');
  mkdirSync(other);
  git(other, 'init', '-q', '-b', 'main');
  otherBase = commitFile(other, 'c.txt');
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test('replayReposPath follows XDG_CONFIG_HOME', () => {
  assert.equal(replayReposPath({ XDG_CONFIG_HOME: '/x' }, '/h'), '/x/triqual/replay-repos.json');
  assert.equal(replayReposPath({}, join(tmp, 'home')), join(tmp, 'home', '.config', 'triqual', 'replay-repos.json'));
});

test('a missing file is no entries; timeoutSeconds defaults to 600', () => {
  assert.deepEqual(loadReplayRepos(join(tmp, 'none.json')), {});
  writeFileSync(f, JSON.stringify({ app: { setup: 'true' } }));
  assert.deepEqual(loadReplayRepos(f), { app: { setup: 'true', timeoutSeconds: 600 } });
});

test('an entry without setup is refused, naming the repository', () => {
  writeFileSync(f, JSON.stringify({ app: { timeoutSeconds: 5 } }));
  assert.throws(load, /invalid app/);
});

test('runSetup passes REPLAY_REPO and reports ok', () => {
  const r = runSetup(dir, { setup: 'test "$REPLAY_REPO" = /main && touch done', timeoutSeconds: 10 }, { repo: '/main', env: process.env });
  assert.equal(r.ok, true);
  assert.ok(existsSync(join(dir, 'done')));
});

test('a failing setup returns ok false', () => {
  assert.equal(runSetup(dir, { setup: 'exit 3', timeoutSeconds: 10 }, { repo: '/main', env: process.env }).ok, false);
});

test('runShell times out', () => {
  const r = runShell(dir, 'sleep 5', { timeoutSeconds: 1, env: process.env });
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
});

test('runShell timeout kills the whole process group, not only the shell', () => {
  const marker = `sleep 5.${process.pid}`;
  const r = runShell(dir, `${marker}; true`, { timeoutSeconds: 1, env: process.env });
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
  assert.equal(r.code, null);
  const left = spawnSync('pgrep', ['-f', marker], { encoding: 'utf8' });
  assert.equal(left.stdout.trim(), '', `orphaned process left: ${left.stdout}`);
});

test('runShell passes the command as an argument and reports its exit code', () => {
  assert.deepEqual(
    (({ ok, code, timedOut }) => ({ ok, code, timedOut }))(runShell(dir, 'exit 3', { timeoutSeconds: 5, env: process.env })),
    { ok: false, code: 3, timedOut: false },
  );
  const r = runShell(dir, `test "$X" = 'a b"; touch injected' && true`, { timeoutSeconds: 5, env: { ...process.env, X: 'a b"; touch injected' } });
  assert.equal(r.ok, true);
  assert.equal(existsSync(join(dir, 'injected')), false);
});

test('runShell keeps what the command printed, stdout and stderr, in a private outputFile', () => {
  const outputFile = join(tmp, 'kept.txt');
  const r = runShell(dir, 'echo to-stdout; echo to-stderr >&2; exit 3', { timeoutSeconds: 5, env: process.env, outputFile });
  assert.deepEqual([r.ok, r.code, r.timedOut], [false, 3, false]);
  const text = readFileSync(outputFile, 'utf8');
  assert.match(text, /^to-stdout$/m);
  assert.match(text, /^to-stderr$/m);
  assert.equal(statSync(outputFile).mode & 0o777, 0o600);
});

test('runShell keeps the output of a command it killed on timeout', () => {
  const outputFile = join(tmp, 'kept-timeout.txt');
  const r = runShell(dir, 'echo before-the-hang; sleep 5', { timeoutSeconds: 1, env: process.env, outputFile });
  assert.equal(r.timedOut, true);
  assert.match(readFileSync(outputFile, 'utf8'), /^before-the-hang$/m);
});

test('runShell keeps only the end of a long output, from a whole line, and says how much it dropped', () => {
  const outputFile = join(tmp, 'kept-tail.txt');
  const line = '0123456789\n';
  const lines = Math.ceil((OUTPUT_TAIL_BYTES + 4096) / line.length);
  const flood = `awk 'BEGIN { for (i = 0; i < ${lines}; i++) print "0123456789" }'; echo LAST-LINE`;
  const r = runShell(dir, flood, { timeoutSeconds: 20, env: process.env, outputFile });
  assert.equal(r.ok, true);
  const text = readFileSync(outputFile, 'utf8');
  const [note] = text.split('\n', 1);
  assert.match(note, /^\[\d+ bytes of earlier output dropped\]$/);
  const body = text.slice(note.length + 1);
  assert.equal(Number(/\d+/.exec(note)[0]) + body.length, lines * line.length + 'LAST-LINE\n'.length);
  assert.ok(body.length <= OUTPUT_TAIL_BYTES && body.length > OUTPUT_TAIL_BYTES - line.length, `kept ${body.length} bytes`);
  assert.ok(body.startsWith(line), `the kept output starts with ${JSON.stringify(body.slice(0, 15))}`);
  assert.ok(body.endsWith(`${line}LAST-LINE\n`));
});

test('runShell keeps none of a single line longer than the limit', () => {
  const outputFile = join(tmp, 'kept-one-line.txt');
  const size = OUTPUT_TAIL_BYTES + 4096;
  const r = runShell(dir, `head -c ${size} /dev/zero | tr '\\0' x`, { timeoutSeconds: 20, env: process.env, outputFile });
  assert.equal(r.ok, true);
  const text = readFileSync(outputFile, 'utf8');
  assert.ok(text === `[${size} bytes of earlier output dropped]\n`, `${text.length} bytes kept, starting ${JSON.stringify(text.slice(0, 60))}`);
});

test('runShell replaces the mask text in the kept output before the file is written, and the command never has it', () => {
  const outputFile = join(tmp, 'kept-masked.txt');
  const mask = 'not-a-real-credential';
  // The command reads the text from a file, so its own words do not hold it.
  const printed = join(tmp, 'printed.txt');
  writeFileSync(printed, `${mask}\n`);
  const command = [
    `echo "printed $(cat '${printed}') and again $(cat '${printed}')"`,
    'echo "stdin=[$(cat)]"',
    `echo "in-environment=$(env | grep -c -F -f '${printed}')"`,
    `echo "in-parent-arguments=$(ps -ww -o args= -p $PPID | grep -c -F -f '${printed}')"`,
  ].join('; ');
  const r = runShell(dir, command, { timeoutSeconds: 10, env: process.env, outputFile, mask });
  assert.equal(r.ok, true);
  assert.equal(
    readFileSync(outputFile, 'utf8'),
    'printed [credential removed] and again [credential removed]\nstdin=[]\nin-environment=0\nin-parent-arguments=0\n',
  );
});

test('a launcher whose caller ended before it said what to replace runs the command and keeps nothing', () => {
  const outputFile = join(tmp, 'kept-untold.txt');
  const ran = join(tmp, 'untold-ran');
  const argv = JSON.stringify(['/bin/sh', '-c', `echo printed not-a-real-credential; touch '${ran}'`]);
  // A caller killed between starting the launcher and writing to it leaves the launcher's stdin closed and empty.
  const r = spawnSync(process.execPath, ['-e', LAUNCHER, argv, '10000', outputFile, String(OUTPUT_TAIL_BYTES), '500'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30_000,
  });
  assert.deepEqual(JSON.parse(r.stdout), { code: 0, timedOut: false });
  assert.equal(existsSync(ran), true);
  assert.equal(existsSync(outputFile), false);
});

test('runShell leaves no end of the mask text when the cut falls inside it', () => {
  const outputFile = join(tmp, 'kept-split.txt');
  const mask = 'not-a-real-credential';
  const printed = join(tmp, 'printed-split.txt');
  writeFileSync(printed, `${mask}\n`);
  // The first line is the text; what follows it leaves room for the last 11 bytes of that line only.
  const rest = OUTPUT_TAIL_BYTES - 'credential\n'.length;
  const flood = `cat '${printed}'; head -c ${rest - 1} /dev/zero | tr '\\0' x; echo`;
  const r = runShell(dir, flood, { timeoutSeconds: 20, env: process.env, outputFile, mask });
  assert.equal(r.ok, true);
  const text = readFileSync(outputFile, 'utf8');
  const expected = `[${mask.length + 1} bytes of earlier output dropped]\n${'x'.repeat(rest - 1)}\n`;
  assert.ok(text === expected, `${text.length} bytes kept, starting ${JSON.stringify(text.slice(0, 80))}`);
});

test('runShell with outputFile does not wait for a background process that keeps the output open', () => {
  const outputFile = join(tmp, 'kept-background.txt');
  const r = runShell(dir, 'sleep 4 & echo foreground-done', { timeoutSeconds: 20, env: process.env, outputFile });
  assert.deepEqual([r.ok, r.code, r.timedOut], [true, 0, false]);
  assert.ok(r.seconds < 3, `took ${r.seconds} s`);
  assert.match(readFileSync(outputFile, 'utf8'), /^foreground-done$/m);
});

test('runShell reports the command result when outputFile cannot be written', () => {
  const outputFile = join(tmp, 'no-such-directory', 'kept.txt');
  const passed = runShell(dir, 'echo unkept', { timeoutSeconds: 5, env: process.env, outputFile });
  assert.deepEqual([passed.ok, passed.code, passed.timedOut], [true, 0, false]);
  const failed = runShell(dir, 'exit 3', { timeoutSeconds: 5, env: process.env, outputFile });
  assert.deepEqual([failed.ok, failed.code, failed.timedOut], [false, 3, false]);
  assert.equal(existsSync(outputFile), false);
});

test('runShell writes no file without outputFile', () => {
  const before = new Set(readdirSyncNames(tmp));
  assert.equal(runShell(dir, 'echo unkept', { timeoutSeconds: 5, env: process.env }).ok, true);
  assert.deepEqual(readdirSyncNames(tmp).filter((name) => !before.has(name)), []);
});

test('a case with a removed worktree clones from path', () => {
  const kase = { repoName: 'app', repo: join(tmp, 'removed-worktree'), base, original };
  const entry = { setup: 'true', timeoutSeconds: 600, path: repo };
  assert.equal(sourceRepo(kase, entry), entry.path);
});

test('a case whose repo still exists clones from that repo', () => {
  const kase = { repoName: 'app', repo, base, original };
  assert.equal(sourceRepo(kase, { setup: 'true', timeoutSeconds: 600, path: other }), repo);
});

test('an inherited GIT_DIR cannot make sourceRepo check another repository', () => {
  const scratch = join(tmp, 'scratch');
  mkdirSync(scratch);
  git(scratch, 'init', '-q', '-b', 'main');
  commitFile(scratch, 'z.txt');
  const hadGitDir = Object.hasOwn(process.env, 'GIT_DIR');
  const previousGitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = join(scratch, '.git');
  let found;
  try {
    found = sourceRepo({ repoName: 'app', repo, base, original }, { setup: 'true', timeoutSeconds: 600 });
  } finally {
    if (hadGitDir) process.env.GIT_DIR = previousGitDir;
    else delete process.env.GIT_DIR;
  }
  assert.equal(found, repo);
});

test('a source without both base and original is null', () => {
  const kase = { repoName: 'app', repo: join(tmp, 'removed-worktree'), base: otherBase, original };
  const otherEntry = { setup: 'true', timeoutSeconds: 600, path: other };
  assert.equal(sourceRepo(kase, otherEntry), null);
  assert.equal(sourceRepo({ repoName: 'app', base, original }, { setup: 'true', timeoutSeconds: 600 }), null);
});

test('an exclude entry that is not a literal path below the root is refused', () => {
  for (const entry of ['data/*.csv', 'data/p?.csv', 'data/[p].csv', 'data\\p.csv', '.']) {
    writeFileSync(f, JSON.stringify({ app: { setup: 'true', exclude: ['secret.env', entry] } }));
    assert.throws(load, /replay-repos file: invalid app/, entry);
  }
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', exclude: ['data/', './data', '.env'] } }));
  assert.deepEqual(load().app.exclude, ['data/', './data', '.env']);
});

test('path must be absolute and exclude relative without ..', () => {
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', path: 'relative/repo' } }));
  assert.throws(load, /replay-repos file: invalid/);
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', path: repo, exclude: ['../secret.env'] } }));
  assert.throws(load, /replay-repos file: invalid/);
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', path: repo, exclude: ['/abs/secret.env'] } }));
  assert.throws(load, /replay-repos file: invalid/);
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', path: repo, exclude: 'secret.env' } }));
  assert.throws(load, /replay-repos file: invalid/);
  writeFileSync(f, JSON.stringify({ app: { setup: 'true', path: repo, exclude: ['secret.env', 'private/keys'] } }));
  assert.deepEqual(load(), {
    app: { setup: 'true', timeoutSeconds: 600, path: repo, exclude: ['secret.env', 'private/keys'] },
  });
});
