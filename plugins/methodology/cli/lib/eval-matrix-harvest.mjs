// Harvests past role dispatches into replay cases: one directory per dispatch with case.json and the recovered briefs. Every task
// with tests and source is kept; checking a case is the screen's job. Transcripts are untrusted: which listed repository a
// dispatch belongs to is decided from its paths alone, git runs only in that repository's `path`, and nothing a transcript holds
// is run. No test command, no setup, no model. node: built-ins and the eval libraries only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { casesDir, loadCases, writeCaseJson } from './eval-matrix-cases.mjs';
import { TEST_FILE, caseFiles, existsAt, firstParent, resolveRef, textAt } from './eval-matrix-git.mjs';
import { gitEnv, isExcluded } from './eval-matrix-repos.mjs';
import {
  briefPaths, catReadsOf, commitDirsOf, commitRefsOf, dirsOf, mdPathsOf, rewritePrompt, rewriteWorkPaths, testCommandOf,
} from './eval-matrix-text.mjs';
import { ensureDir } from './eval-paths.mjs';
import { findDispatches, subagentActivity } from './eval-role-transcripts.mjs';

export const REASONS = [
  'no-subagent-transcript', 'brief-lost', 'no-commit', 'unreachable', 'no-tests', 'no-source', 'no-test-command', 'no-setup',
  'duplicate',
];

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
// A commit made by the agent is dated inside its transcript; the slack covers the clock of the committer date (whole seconds).
const WINDOW_SLACK_MS = 60_000;
// A worktree path names its root: <anything>/.claude/worktrees/<name> or <anything>/.worktrees/<name>.
const WORKTREE_ROOT = /^(.*\/\.(?:claude\/)?worktrees\/[^/]+)(?:\/.*)?$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const trimSlash = (dir) => posix.normalize(dir).replace(/(.)\/$/, '$1');

// The id of a dispatch's case: the first 16 hex characters of sha256(`<role>\n<tool_use id>`).
export function caseId(role, toolUseId) {
  return createHash('sha256').update(`${role}\n${toolUseId}`).digest('hex').slice(0, 16);
}

// The listed repositories a dispatch belongs to: those that hold one of its directories, marked `committed` when a commit ran
// in such a directory. The one named deepest comes first, then the longest path, and two entries of one path are one
// candidate. No git call is made.
function entriesOf(entries, dirs, commitDirs) {
  const ranked = entries
    .filter((entry) => dirs.some(entry.holds))
    .map((entry) => ({
      ...entry,
      committed: commitDirs.some(entry.holds),
      depth: Math.max(...dirs.map((dir) => dir.split('/').lastIndexOf(entry.name))),
    }))
    .sort((a, b) => b.depth - a.depth || b.path.length - a.path.length);
  return ranked.filter((entry, i) => ranked.findIndex((other) => other.path === entry.path) === i);
}

// The root of the checkout a directory belongs to, found without git, since the directory may be in a repository the file does not
// list: the nearest directory with a `.git` while it exists. For a deleted directory: the worktree its path names, else the
// shallowest other directory of the transcript (`known`) above it that is a checkout top (a deleted one counts), else itself.
function checkoutRoot(dir, known) {
  const isTop = (d) => existsSync(join(d, '.git'));
  if (existsSync(dir)) {
    for (let d = dir; d !== dirname(d); d = dirname(d)) if (isTop(d)) return d;
    return dir;
  }
  const named = WORKTREE_ROOT.exec(dir)?.[1];
  if (named) return named;
  const above = known.filter((k) => k !== dir && dir.startsWith(`${k}/`)).sort((a, b) => a.length - b.length);
  return above.find((k) => !existsSync(k) || isTop(k)) ?? dir;
}

// The entry whose repository holds the dispatch's commit, and that commit (null when none does). The repositories of the commit's
// directories are asked first. A repository that holds the commit by sha is the one; a subject is taken only when exactly one
// repository of the group has exactly one such commit in the window.
function findOriginal(candidates, refs, window) {
  if (refs.length > 0) {
    for (const group of [candidates.filter((c) => c.committed), candidates.filter((c) => !c.committed)]) {
      const hits = group.map((entry) => ({ entry, found: resolveRef(entry.path, refs, window) })).filter((hit) => hit.found !== null);
      if (hits.length === 0) continue;
      const chosen = hits.find((hit) => !hit.found.bySubject) ?? (hits.length === 1 && !hits[0].found.ambiguous ? hits[0] : null);
      if (chosen !== null) return { entry: chosen.entry, original: chosen.found.sha };
      break;
    }
  }
  return { entry: candidates[0], original: null };
}

// Whether base..original changes a file the replayed role has to write: the grader counts neither tests nor support files, and
// an excluded path is in no clone.
function hasSource(repo, base, original, supportFiles, exclude) {
  const r = spawnSync('git', ['-C', repo, 'diff', '--name-only', '--no-renames', '-z', base, original], {
    encoding: 'utf8', env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER,
  });
  return r.status === 0 && r.stdout.split('\0')
    .some((p) => p !== '' && !TEST_FILE.test(p) && !supportFiles.includes(p) && !isExcluded(p, exclude));
}

// Whether one of the exclude paths (normalized, relative to a repository) is a run of whole segments of `p`, ignoring case. Any
// position counts, so a worktree or a link the transcript never entered cannot hide it; a false match only costs a brief-lost.
const holdsExcluded = (p, exclude) => {
  const text = `${p}/`.toLowerCase();
  return exclude.some((ex) => text.includes(`/${ex}/`.toLowerCase()));
};

// The real path of p, also when p is missing: the real path of its nearest existing ancestor, with the missing segments appended, so
// a deleted brief under a live link still resolves through the link. Null when no ancestor exists.
const realOf = (p) => {
  const rest = [];
  for (let at = p; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest);
    } catch {
      if (dirname(at) === at) return null;
      rest.unshift(basename(at));
    }
  }
};

// Whether p lies in a git checkout, found without git: a directory above it holds a `.git`, or its path names a worktree.
function inCheckout(p) {
  if (WORKTREE_ROOT.test(p)) return true;
  for (let d = dirname(p); d !== dirname(d); d = dirname(d)) if (existsSync(join(d, '.git'))) return true;
  return false;
}

// The roots of the linked worktrees the repository registers, read without git: `.git/worktrees/<name>/gitdir` holds the path of
// each one's `.git` file. A deleted worktree stays registered until it is pruned or removed.
function worktreesOf(repo) {
  const registry = join(repo, '.git', 'worktrees');
  let names;
  try {
    names = readdirSync(registry);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      return [dirname(resolve(registry, name, readFileSync(join(registry, name, 'gitdir'), 'utf8').trim()))];
    } catch {
      return [];
    }
  });
}

// Whether a directory is the entry's own checkout: its path, a directory under it, or one of its registered worktrees. A
// directory that only shares the entry's name is another repository's.
function holdsOf(path) {
  const roots = [path, realOf(path), ...worktreesOf(path)].filter(Boolean);
  return (dir) => [dir, realOf(dir)].some((d) => d !== null && roots.some((root) => d === root || d.startsWith(`${root}/`)));
}

// The files among `paths` that were last modified at or before `time` (ms), as { path, content }: each still holds the text it
// had then. A path that is no file, cannot be read or was modified later gives nothing, and so does a time that is not known.
function unchangedSince(paths, time) {
  if (!Number.isFinite(time)) return [];
  const out = [];
  for (const path of new Set(paths)) {
    try {
      const stat = statSync(path);
      if (stat.isFile() && stat.mtimeMs <= time) out.push({ path, content: readFileSync(path, 'utf8') });
    } catch { /* gone or unreadable: no source */ }
  }
  return out;
}

// The case of one dispatch, or the reason it is excluded. No git call comes before the entry is known. `plugins` is the home's
// .claude/plugins directory. The replay sandbox opens only the installed methodology plugin directory under it, so the plugin
// check below is broader than the sandbox: a file of another plugin there is kept too (a gap for a code change to close).
function deriveCase(d, { role, id, entries, plugins }) {
  if (d.subagentFile === null) return { reason: 'no-subagent-transcript' };
  const act = subagentActivity(d.subagentFile);
  // The directories the work happened in: the cwds and every directory a command cd'd, git -C'd or committed in.
  const committedIn = commitDirsOf(act.bashes);
  const commitDirs = committedIn.filter((dir) => dir !== null);
  const known = [...new Set([d.cwd, ...act.cwds, ...dirsOf(act.bashes), ...commitDirs]
    .filter((dir) => typeof dir === 'string' && posix.isAbsolute(dir)).map(trimSlash))];
  const candidates = entriesOf(entries, known, commitDirs);
  if (candidates.length === 0) return { reason: 'no-setup' };

  const refs = commitRefsOf(act.bashes);
  const times = [Date.parse(d.dispatchedAt ?? ''), act.span?.from, act.span?.to].filter(Number.isFinite);
  const window = times.length === 0 ? null : { from: Math.min(...times) - WINDOW_SLACK_MS, to: Math.max(...times) + WINDOW_SLACK_MS };
  // A commit made in a directory no listed entry holds may belong to any repository: only its sha then ties it to a listed one.
  // A directory the command does not give in full is one no entry holds.
  const elsewhere = committedIn.length > commitDirs.length
    || commitDirs.some((dir) => !entries.some((e) => e.holds(trimSlash(dir))));
  const { entry, original } = findOriginal(candidates, elsewhere ? refs.filter((ref) => ref.sha !== undefined) : refs, window);
  if (elsewhere && refs.length > 0 && original === null) return { reason: 'no-setup' };
  const repo = entry.path;
  const base = original === null ? null : firstParent(repo, original);
  // Only what the entry holds: a path of another checkout never becomes a {{WORK}} path.
  const roots = [...new Set(known.map((dir) => checkoutRoot(dir, known)))].filter(entry.holds);
  // The repository itself is a work directory too: a replay cannot read it, so no path into it may stay in a prompt.
  const workDirs = [...new Set([...roots, repo])];
  // Resolved before the prompt is rewritten: a brief under a work dir exists in a clone only when it is tracked at base.
  const tracked = (p) => {
    if (base === null) return existsSync(p);
    return workDirs.some((dir) => p.startsWith(`${dir}/`) && existsAt(repo, base, p.slice(dir.length + 1)));
  };
  const readable = (p) => p.startsWith(`${plugins}/`);
  // A brief whose path, or whose real path, holds an exclude path of the repository is never kept: the clone lacks it, and a
  // recovered copy would hand the excluded file to the model.
  const excluded = (p) => [p, realOf(p)].some((q) => q !== null && holdsExcluded(q, entry.exclude));
  const foreign = (p) => !readable(p) && [p, realOf(p)].some((q) => q !== null && inCheckout(q));
  // A brief is recovered from a whole Read, a whole `cat` or a Write of the dispatching transcript, in that order, and last
  // from its own file when that has not changed since the dispatch. A plugin file stays a path (a replay opens it as it is),
  // and neither an excluded file nor a file of another checkout is ever opened (the two a rewrite reports lost).
  const underWork = (p) => workDirs.some((dir) => p.startsWith(`${dir}/`));
  const onDisk = mdPathsOf(d.prompt ?? '').filter((p) => !readable(p) && !excluded(p) && (underWork(p) || !foreign(p)));
  const reads = [...act.reads, ...catReadsOf(act.bashes), ...d.writes, ...unchangedSince(onDisk, Date.parse(d.dispatchedAt ?? ''))];
  const rewritten = rewritePrompt(d.prompt ?? '', {
    workDirs, reads, exists: (p) => existsSync(p), tracked, excluded, readable, foreign,
  });
  if (rewritten.lost) return { reason: 'brief-lost' };
  if (refs.length === 0) return { reason: 'no-commit' };
  if (base === null) return { reason: 'unreachable' };
  const briefs = briefPaths(rewritten.prompt).map((p) => textAt(repo, base, p) ?? '');
  const named = [rewritten.prompt, ...rewritten.files.map((f) => f.content), ...briefs].join('\n');
  const derived = caseFiles(repo, base, original, named);
  const kept = (p) => !isExcluded(p, entry.exclude);
  const hiddenTests = derived.hiddenTests.filter(kept);
  const supportFiles = derived.supportFiles.filter(kept);
  if (hiddenTests.length === 0) return { reason: 'no-tests' };
  if (!hasSource(repo, base, original, supportFiles, entry.exclude)) return { reason: 'no-source' };
  const command = testCommandOf(act.bashes, roots);
  if (command === null) return { reason: 'no-test-command' };
  const doc = {
    v: 1,
    id,
    role,
    dispatchedAt: d.dispatchedAt ?? null,
    repo,
    repoName: entry.name,
    base,
    original,
    prompt: rewritten.prompt,
    hiddenTests,
    supportFiles,
    testCommand: rewriteWorkPaths(command, workDirs),
    originalUsd: act.usd,
    goldModel: act.model,
  };
  return { doc, files: rewritten.files };
}

// Gives a stored case the goldModel it lacks; every other key stays. True when the case was written.
function fillGoldModel(dir, d) {
  if (d.subagentFile === null) return false;
  let kase;
  try {
    kase = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
  } catch {
    return false;
  }
  if (!isObject(kase) || kase.goldModel) return false;
  const { model } = subagentActivity(d.subagentFile);
  if (model === null) return false;
  writeCaseJson(dir, { ...kase, goldModel: model });
  return true;
}

// Builds the case beside the store, where no listing sees it (a leftover of the same id removed first), and moves it into place
// with one rename.
function writeCase(dir, doc, files) {
  const tmp = join(dirname(dirname(dir)), `.tmp-${doc.id}`);
  rmSync(tmp, { recursive: true, force: true });
  ensureDir(tmp);
  if (files.length > 0) {
    ensureDir(join(tmp, 'files'));
    for (const f of files) writeFileSync(join(tmp, 'files', f.name), f.content, { mode: 0o600 });
  }
  writeCaseJson(tmp, doc);
  renameSync(tmp, dir);
}

// Harvests the role's dispatches under the transcripts `root` into the case store of `evals`. `repos` is the loaded replay-repos
// file; only its entries with a `path` are read, and only `repoName`'s when it is given. A stored case is kept as it is, but for
// a missing goldModel (`filled`). Of the dispatches of one repository and commit, the earliest is kept. Returns the dispatch
// count, the kept and filled counts and a count per exclusion reason. `env` gives the home whose plugins the replay can read.
export function harvest({ role, repoName, root, evals, repos = {}, env = process.env }) {
  const plugins = join(env.HOME || homedir(), '.claude', 'plugins');
  const entries = Object.entries(repos)
    .filter(([name, entry]) => entry.path !== undefined && (repoName === undefined || name === repoName))
    .map(([name, entry]) => ({
      name,
      path: trimSlash(entry.path),
      holds: holdsOf(trimSlash(entry.path)),
      exclude: (entry.exclude ?? []).map(trimSlash),
    }));
  const excluded = Object.fromEntries(REASONS.map((reason) => [reason, 0]));
  const dispatches = findDispatches(root, role).sort((a, b) => Date.parse(a.dispatchedAt) - Date.parse(b.dispatchedAt));
  const cases = casesDir(evals);
  ensureDir(cases);
  const commits = new Set(loadCases(evals, { role }).map((c) => `${c.repoName}\n${c.original}`));
  let kept = 0;
  let filled = 0;
  for (const d of dispatches) {
    const id = caseId(role, d.toolUseId);
    const dir = join(cases, id);
    if (existsSync(dir)) {
      kept += 1;
      if (fillGoldModel(dir, d)) filled += 1;
      continue;
    }
    const got = deriveCase(d, { role, id, entries, plugins });
    const commit = got.reason ? null : `${got.doc.repoName}\n${got.doc.original}`;
    const reason = got.reason ?? (commits.has(commit) ? 'duplicate' : null);
    if (reason !== null) {
      excluded[reason] += 1;
      continue;
    }
    commits.add(commit);
    writeCase(dir, got.doc, got.files);
    kept += 1;
  }
  return { found: dispatches.length, kept, filled, excluded };
}
