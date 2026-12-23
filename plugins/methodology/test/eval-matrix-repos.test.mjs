import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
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
