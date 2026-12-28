// A throwaway clone of a repo at one sha, for replaying a session with bypassPermissions.
// The clone holds one parentless commit (`base`) and nothing else: no refs, no remote, no alternates, no later history, so a
// replayed agent cannot read the original change, its message or the hidden tests from git. `base` has the sha's tree without
// the excluded paths (files or directories), built in a throwaway repository, so an excluded path is in no object of the clone.
// It has no hooks either: a replay cannot reach the real checkout's refs, remotes or hooks. With `clean`, `base` holds the cleaned
// text of the tree, and the original blobs stay in the throwaway repository. node: built-ins only.
import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitEnv } from './eval-matrix-repos.mjs';

const GIT_TIMEOUT_MS = 60_000;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TMP_PREFIX = 'triqual-replay-';
const BASE_MESSAGE = 'replay base';
const BASE_REF = 'refs/replay/base';
const SYMLINK_MODE = '120000';
const SUBMODULE_MODE = '160000';
// The texts of a whole tree come through one pipe.
const TREE_MAX_BUFFER = 1024 * 1024 * 1024;
const CLEANED_DIR = 'cleaned';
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

// git in the throwaway repository `work` with `input` on stdin: its stdout as a Buffer when it exits 0 within the timeout, else null.
function gitBytes(args, work, input) {
  const r = spawnSync('git', args, { cwd: work, env: gitEnv(WORK_ENV), input, timeout: GIT_TIMEOUT_MS, maxBuffer: TREE_MAX_BUFFER });
  return r.status === 0 && !r.error ? r.stdout : null;
}

// Cleans the index of `work`: each regular file that is UTF-8 and has no NUL byte becomes clean.text(text, path). False on a git
// failure, and when a tracked path or a link target holds a name (clean.hasName), which no replacement can take out of a tree.
function cleanIndex(work, clean) {
  const listed = gitBytes(['ls-files', '-s', '-z'], work);
  if (listed === null) return false;
  // latin1 keeps every byte of a path, so it goes back to git as it came.
  const entries = listed.toString('latin1').split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, sha] = line.slice(0, tab).split(' ');
    const raw = line.slice(tab + 1);
    return { mode, sha, raw, path: Buffer.from(raw, 'latin1').toString('utf8') };
  });
  if (entries.some((e) => clean.hasName(e.path))) return false;
  // A submodule entry names a commit that is not in this repository.
  const blobs = entries.filter((e) => e.mode !== SUBMODULE_MODE);
  const batch = gitBytes(['cat-file', '--batch'], work, blobs.map((e) => `${e.sha}\n`).join(''));
  if (batch === null) return false;
  mkdirSync(join(work, CLEANED_DIR));
  const changed = [];
  let at = 0;
  for (const entry of blobs) {
    // Each record is "<sha> blob <size>\n<content>\n".
    const eol = batch.indexOf('\n', at);
    const [, type, size] = batch.toString('latin1', at, eol).split(' ');
    if (type !== 'blob') return false;
    const body = batch.subarray(eol + 1, eol + 1 + Number(size));
    at = eol + Number(size) + 2;
    if (entry.mode === SYMLINK_MODE) {
      if (clean.hasName(body.toString('utf8'))) return false;
    } else if (!body.includes(0) && isUtf8(body)) {
      const text = body.toString('utf8');
      const cleaned = clean.text(text, entry.path);
      if (cleaned === text) continue;
      const file = `${CLEANED_DIR}/${changed.length}`;
      writeFileSync(join(work, file), cleaned);
      changed.push({ ...entry, file });
    }
  }
  const hashed = gitBytes(['hash-object', '-w', '--no-filters', '--stdin-paths'], work, changed.map((e) => `${e.file}\n`).join(''));
  if (hashed === null) return false;
  const shas = hashed.toString('latin1').split('\n');
  const info = changed.map((e, i) => `${e.mode} ${shas[i]}\t${e.raw}\0`).join('');
  return gitBytes(['update-index', '-z', '--index-info'], work, Buffer.from(info, 'latin1')) !== null;
}

// The parentless base commit of `sha` without the `exclude` paths, built in the empty throwaway repository `work`, and pinned there
// as BASE_REF. A depth-1 fetch brings in only the sha's commit and tree. Returns the base sha, or null on any failure.
function buildBase(repo, sha, exclude, work, clean) {
  if (!FULL_SHA.test(sha)) return null;
  const src = pathToFileURL(resolve(repo)).href;
  const run = (args) => git(args, { cwd: work, env: WORK_ENV });
  if (run(['init', '-q']) === null) return null;
  if (run(['fetch', '-q', '--depth', '1', '--no-tags', '--', src, sha]) === null) return null;
  if (run(['read-tree', sha]) === null) return null;
  if (exclude.length > 0 && run(['rm', '-q', '--cached', '-r', '--ignore-unmatch', '--', ...exclude]) === null) return null;
  if (clean && !cleanIndex(work, clean)) return null;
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
// `exclude` lists paths (relative, from the repository root) that the clone must not hold. `clean` ({ text(text, path),
// hasName(text) }) cleans the tree before the base commit (cleanIndex). `dir` is the destination directory
// (created when it is missing); by default a new temp dir. The throwaway repository is made beside a given `dir`, else in the
// system temp directory, which every sandboxed unit can read. Any failure throws Error('clone failed') with no git output, and
// leaves no directory the call created.
export function cloneAt(repo, sha, { exclude = [], dir, clean } = {}) {
  const created = dir === undefined || !existsSync(dir);
  const target = dir ?? mkdtempSync(join(tmpdir(), TMP_PREFIX));
  let parents;
  let work;
  try {
    const beside = dir === undefined ? tmpdir() : dirname(dir);
    parents = mkdirSync(beside, { recursive: true });
    work = mkdtempSync(join(beside, TMP_PREFIX));
    const base = buildBase(repo, sha, exclude, work, clean);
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
