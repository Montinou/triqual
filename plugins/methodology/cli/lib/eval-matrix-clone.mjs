// A throwaway clone of a repo at one sha, for replaying a session with bypassPermissions.
// The clone holds one parentless commit (`base`) and nothing else: no refs, no remote, no alternates, no later history, so a
// replayed agent cannot read the original change, its message or the hidden tests from git. `base` has the sha's tree without
// the excluded paths (files or directories), built in a throwaway repository, so an excluded path is in no object of the clone.
// It has no hooks either: a replay cannot reach the real checkout's refs, remotes or hooks. node: built-ins only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitEnv } from './eval-matrix-repos.mjs';

const GIT_TIMEOUT_MS = 60_000;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TMP_PREFIX = 'triqual-replay-';
const BASE_MESSAGE = 'replay base';
const BASE_REF = 'refs/replay/base';
// The throwaway repository: excluded names are literal paths, and the base commit takes its identity from here, not the machine.
const WORK_ENV = {
  GIT_LITERAL_PATHSPECS: '1',
  GIT_AUTHOR_NAME: 'replay',
  GIT_AUTHOR_EMAIL: 'replay@localhost',
  GIT_COMMITTER_NAME: 'replay',
  GIT_COMMITTER_EMAIL: 'replay@localhost',
};

// Runs git with an args array (no shell) in `cwd` with gitEnv() plus `env`; its trimmed stdout when it exits 0 within the timeout, else null.
function git(args, { cwd, env = {} } = {}) {
  const r = spawnSync('git', args, { cwd, env: gitEnv(env), encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  return r.status === 0 && !r.error ? r.stdout.trim() : null;
}

// The parentless base commit of `sha` without the `exclude` paths, built in the empty throwaway repository `work`, and pinned there
// as BASE_REF. A depth-1 fetch brings in only the sha's commit and tree. Returns the base sha, or null on any failure.
function buildBase(repo, sha, exclude, work) {
  if (!FULL_SHA.test(sha)) return null;
  const src = pathToFileURL(resolve(repo)).href;
  const run = (args) => git(args, { cwd: work, env: WORK_ENV });
  if (run(['init', '-q']) === null) return null;
  if (run(['fetch', '-q', '--depth', '1', '--no-tags', '--', src, sha]) === null) return null;
  if (run(['read-tree', sha]) === null) return null;
  if (exclude.length > 0 && run(['rm', '-q', '--cached', '-r', '--ignore-unmatch', '--', ...exclude]) === null) return null;
  const tree = run(['write-tree']);
  const base = tree && run(['commit-tree', tree, '-m', BASE_MESSAGE]);
  if (!base) return null;
  return run(['update-ref', BASE_REF, base]) === null ? null : base;
}

// Fetches only BASE_REF of the throwaway repository `work` into `target` (a new repository), checked out detached at `base`.
function cloneBase(target, work, base) {
  const src = pathToFileURL(resolve(work)).href;
  return git(['init', '-q', '--', target]) !== null
    && git(['-C', target, 'fetch', '-q', '--depth', '1', '--no-tags', '--', src, BASE_REF]) !== null
    && git(['-C', target, 'checkout', '-q', '--detach', base]) !== null;
}

// The clone of `repo` at `sha`: { dir, base }, where `base` is the one parentless commit it holds and HEAD is detached at it.
// `exclude` lists paths (relative, from the repository root) that the clone must not hold. `dir` is the destination directory
// (created when it is missing); by default a new temp dir. The throwaway repository is made beside a given `dir`, else in the
// system temp directory, which every sandboxed unit can read. Any failure throws Error('clone failed') with no git output, and
// leaves no directory the call created.
export function cloneAt(repo, sha, { exclude = [], dir } = {}) {
  const created = dir === undefined || !existsSync(dir);
  const target = dir ?? mkdtempSync(join(tmpdir(), TMP_PREFIX));
  let parents;
  let work;
  try {
    const beside = dir === undefined ? tmpdir() : dirname(dir);
    parents = mkdirSync(beside, { recursive: true });
    work = mkdtempSync(join(beside, TMP_PREFIX));
    const base = buildBase(repo, sha, exclude, work);
    if (base === null || !cloneBase(target, work, base)) throw new Error('clone failed');
    return { dir: target, base };
  } catch {
    if (created) removeClone(target);
    if (parents) removeClone(parents);
    throw new Error('clone failed');
  } finally {
    if (work) removeClone(work);
  }
}

// Deletes a clone; a missing dir is fine.
export function removeClone(dir) {
  rmSync(dir, { recursive: true, force: true });
}
