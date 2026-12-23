// Git facts for one replay case: which commit is the original and which tests it hid. A git failure is an empty answer
// (null, false, or an empty list), never a throw: a missing sha is a case with nothing to grade.
// Every call is spawnSync('git', ['-C', repo, ...]) — an args array, no shell — with a 60s timeout.
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import posix from 'node:path/posix';
import { gitEnv } from './eval-matrix-repos.mjs';

const GIT_TIMEOUT_MS = 60_000;
// spawnSync's default maxBuffer is 1 MiB; a larger file would fail with ENOBUFS and read as absent.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

// Paths a diff treats as tests. A helper that sits under test/ is a hidden test, not support.
export const TEST_FILE = /(^|\/)(test|tests|spec|__tests__)\/|\.(test|spec)\.|_test\./;

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts']);

// spawnSync does not throw on a non-zero status. A timeout or a missing git sets error. The GIT_* variables of the process are
// dropped (gitEnv): an inherited GIT_DIR would make git read another repository whatever -C says.
function gitResult(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
}

function gitText(repo, args) {
  const r = gitResult(repo, args);
  if (!r || r.error || r.status !== 0) return null;
  return r.stdout;
}

function gitOk(repo, args) {
  return gitText(repo, args) !== null;
}

function verify(repo, rev) {
  const text = gitText(repo, ['rev-parse', '--verify', rev]);
  const sha = text?.trim();
  return sha || null;
}

// dirname of the absolute common git dir: a linked worktree resolves to the main checkout.
export function mainCheckout(cwd) {
  const text = gitText(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!text) return null;
  const parent = dirname(text.trim());
  try { return realpathSync(parent); } catch { return parent; }
}

// Last ref first. A sha must be a commit; a subject is the newest fixed-string match on any ref.
export function resolveOriginal(repo, refs) {
  return resolveRef(repo, refs)?.sha ?? null;
}

// Like resolveOriginal, with what it knows about the match: { sha, bySubject, ambiguous }, null when no ref resolves. A sha is
// never ambiguous. A subject is ambiguous unless exactly one commit that has it was committed inside `window` ({ from, to }
// in ms; null counts every commit). When none was, the commits authored inside it whose subject is exactly the wanted one count
// instead: a task squashed after its dispatch is committed again later and keeps its first author time and its subject, which a
// commit that only mentions the subject does not have. The sha of an ambiguous match is the newest one.
export function resolveRef(repo, refs, window = null) {
  const list = Array.isArray(refs) ? refs : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const ref = list[i] || {};
    if (ref.sha != null) {
      const sha = verify(repo, `${ref.sha}^{commit}`);
      if (sha) return { sha, bySubject: false, ambiguous: false };
    } else if (ref.subject != null) {
      const found = subjectMatches(repo, ref.subject);
      if (found.length === 0) continue;
      const within = (key) => found.filter((c) => c[key] >= window.from && c[key] <= window.to);
      const committed = window === null ? found : within('at');
      const inWindow = committed.length > 0 ? committed : within('authored').filter((c) => c.exact);
      const pick = inWindow.length === 1 ? inWindow[0] : null;
      return { sha: (pick ?? found[0]).sha, bySubject: true, ambiguous: pick === null };
    }
  }
  return null;
}

// The commits on any ref whose message holds the subject, newest first, with their committer (`at`) and author (`authored`)
// times in ms. Those whose subject is exactly the wanted one win when there are any: a longer subject that merely contains it
// (a squash suffix, a sibling) is no match.
function subjectMatches(repo, subject) {
  const text = gitText(repo, ['log', '--all', '-F', `--grep=${subject}`, '--format=%H %ct %at %s']);
  if (text == null) return [];
  const found = text.split('\n').map((line) => line.trim().split(' ')).filter(([sha, at, authored]) => sha && at && authored)
    .map(([sha, at, authored, ...words]) => ({ sha, at: Number(at) * 1000, authored: Number(authored) * 1000, exact: words.join(' ') === subject.trim() }));
  return found.some((c) => c.exact) ? found.filter((c) => c.exact) : found;
}

// True when `path` (relative to the repo root) is a file of the commit `sha`.
export function existsAt(repo, sha, path) {
  return gitOk(repo, ['cat-file', '-e', `${sha}:${path}`]);
}

// The content of `path` at the commit `sha`, or null.
export function textAt(repo, sha, path) {
  return gitText(repo, ['show', `${sha}:${path}`]);
}

export function firstParent(repo, sha) {
  return verify(repo, `${sha}^`);
}

export function isJsTest(path) {
  return JS_EXT.has(posix.extname(path));
}

export function caseFiles(repo, base, original, named) {
  const none = { hiddenTests: [], supportFiles: [] };
  const text = gitText(repo, ['diff', '--name-status', base, original]);
  if (text == null) return none;
  const rows = parseNameStatus(text);
  const hiddenTests = rows.filter((row) => row.status !== 'D' && TEST_FILE.test(row.path)).map((row) => row.path);
  const brief = named ?? '';
  const contents = new Map();
  for (const path of hiddenTests) contents.set(path, gitText(repo, ['show', `${original}:${path}`]));
  const supportFiles = [];
  for (const row of rows) {
    if (row.status !== 'A' || TEST_FILE.test(row.path)) continue;
    if (brief.includes(row.path) || brief.includes(posix.basename(row.path))) continue;
    if (hiddenTests.some((testPath) => namesSupport(contents.get(testPath), testPath, row.path))) {
      supportFiles.push(row.path);
    }
  }
  return { hiddenTests, supportFiles };
}

function parseNameStatus(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    const path = parts[parts.length - 1];
    if (!path || !parts[0]) continue;
    rows.push({ status: parts[0][0], path });
  }
  return rows;
}

// A hidden test names a support file by its repo path, or by the path from the test's directory,
// with or without a leading ./ and with or without the extension. Path characters stay attached,
// so `../src/b` does not match `../src/b.mjs`.
function namesSupport(content, testPath, supportPath) {
  if (!content) return false;
  const rel = posix.relative(posix.dirname(testPath), supportPath);
  for (const path of [rel, supportPath]) {
    for (const form of pathForms(path)) {
      if (mentions(content, form)) return true;
    }
  }
  return false;
}

function pathForms(path) {
  const forms = [];
  const add = (p) => {
    if (!p || p === '.' || p === '..') return;
    forms.push(p);
    if (!p.startsWith('.')) forms.push(`./${p}`);
  };
  add(path);
  const noExt = path.replace(/\.[^./]+$/, '');
  if (noExt !== path) add(noExt);
  return forms;
}

function mentions(content, form) {
  const boundary = /[^A-Za-z0-9_./$~-]/;
  let from = 0;
  for (;;) {
    const i = content.indexOf(form, from);
    if (i < 0) return false;
    const before = i === 0 ? '' : content[i - 1];
    const after = i + form.length >= content.length ? '' : content[i + form.length];
    const edge = (ch) => ch === '' || boundary.test(ch);
    if (edge(before) && edge(after)) return true;
    from = i + 1;
  }
}

// Whether dest may be written under dir: the real path of its nearest existing ancestor, or of dest itself when something is there
// (a link counts), stays inside the real path of dir. A dangling link has no real path, so it is refused. The directories that
// are missing below that ancestor are created as plain directories, so nothing between them can be a link.
function writableWithin(dir, dest) {
  let root;
  try {
    root = realpathSync(dir);
  } catch {
    return false;
  }
  let at = dest;
  for (;;) {
    try {
      lstatSync(at);
      break;
    } catch {
      const up = dirname(at);
      if (up === at) return false;
      at = up;
    }
  }
  let real;
  try {
    real = realpathSync(at);
  } catch {
    return false;
  }
  return real === root || real.startsWith(root + sep);
}

// Writes each `sha:path` under dir, creating parents. False when any path cannot be written, or when a destination is a link
// (or sits below one) that leaves dir: nothing is written outside dir.
// The blob is read as a Buffer: a utf8 decode would rewrite invalid byte sequences.
export function restoreFiles(repo, sha, paths, dir) {
  try {
    for (const path of paths ?? []) {
      const r = spawnSync('git', ['-C', repo, 'show', `${sha}:${path}`], { env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
      if (!r || r.error || r.status !== 0) return false;
      const dest = join(dir, path);
      if (!writableWithin(dir, dest)) return false;
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, r.stdout);
    }
    return true;
  } catch {
    return false;
  }
}
