// The objective grader of a replay case and the oracle and null check that keeps a case. Every git command on the model's clone and
// the test command run as wrap(argv, { profileFile }), with the unit's HOME and TMPDIR and no credential; the hidden and support
// files are read from the source repository, outside the sandbox. node: built-ins only.
import { spawnSync } from 'node:child_process';
import { CREDENTIAL_VARS } from './eval-auth.mjs';
import { cloneAt, removeClone } from './eval-matrix-clone.mjs';
import { restoreFiles } from './eval-matrix-git.mjs';
import { runSetup, runShell } from './eval-matrix-repos.mjs';

const GIT_TIMEOUT_MS = 60_000;
// spawnSync's default maxBuffer is 1 MiB: a long change listing would fail with ENOBUFS and read as a setup failure.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD/i;

// Whether a variable is a credential variable or its name looks like a secret.
export const secretName = (key) => CREDENTIAL_VARS.includes(key) || SECRET_NAME.test(key);

// The environment of grading: `env` without a credential, without a name that looks like a secret, without GIT_* (a GIT_DIR
// would point git at another repository) and without XDG_* (git would read a config under the home, which the sandbox denies).
export function gradingEnv(env = {}) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (secretName(key) || (/^(GIT|XDG)_/.test(key) && key !== 'GIT_CONFIG_NOSYSTEM')) continue;
    out[key] = value;
  }
  return out;
}

// What a sandboxed command runs with: the grading environment with the unit's HOME and TMPDIR.
function sandboxed({ env, unit, profileFile, wrap }) {
  return { env: { ...gradingEnv(env), HOME: unit.home, TMPDIR: unit.tmp }, profileFile, wrap };
}

// git on the clone as wrap(argv): its stdout when it exits 0 within the timeout, else null.
function gitIn(clone, args, box) {
  const [file, ...rest] = box.wrap(['git', '-C', clone, ...args], { profileFile: box.profileFile });
  const r = spawnSync(file, rest, { cwd: clone, env: box.env, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
  return r.status === 0 && !r.error ? r.stdout : null;
}

// The case's test command in the clone, as wrap(['/bin/sh', '-c', command]). A nested `node --test` under NODE_TEST_CONTEXT skips
// its test files and exits 0, so that variable is not passed on. With `outputFile`, what the command printed is kept there, with
// every occurrence of `mask` replaced.
function runTests(clone, kase, box, timeoutSeconds, outputFile, mask) {
  const command = kase.testCommand.replaceAll('{{WORK}}', clone);
  const { NODE_TEST_CONTEXT: _, ...env } = box.env;
  return runShell(clone, command, { timeoutSeconds, env, wrap: box.wrap, profileFile: box.profileFile, outputFile, mask });
}

// Grades a replay clone against its case: the model's changes (outside setup, hidden tests and support files) must exist, the
// hidden and support files come back from `kase.original`, then the test command decides. `cloneBase` is the clone's own commit
// (cloneAt returns it), so the diff is against the clone's history, not the case's. Returns { outcome }, one of 'pass',
// 'tests-failed', 'no-change', 'timeout' or 'setup-failed'. With `outputFile`, the end of what the test command printed is kept
// there (runShell's rule, `mask` included), so a failed grade can be read; a grade that never ran the tests writes no file.
export function gradeRun({
  repo, clone, cloneBase, kase, env, unit, profileFile, wrap, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS, outputFile, mask,
}) {
  const box = sandboxed({ env, unit, profileFile, wrap });
  if (gitIn(clone, ['add', '-A'], box) === null) return { outcome: 'setup-failed' };
  const names = gitIn(clone, ['diff', '--cached', '--name-only', '--no-renames', '-z', cloneBase], box);
  if (names === null) return { outcome: 'setup-failed' };
  const hiddenTests = kase.hiddenTests ?? [];
  const supportFiles = kase.supportFiles ?? [];
  const setupPaths = (kase.setupPaths ?? []).map((p) => p.replace(/\/+$/, '')).filter(Boolean);
  const ignored = new Set([...setupPaths, ...hiddenTests, ...supportFiles]);
  const changed = names.split('\0').filter(Boolean)
    .filter((path) => !ignored.has(path) && !setupPaths.some((p) => path.startsWith(`${p}/`)));
  if (changed.length === 0) return { outcome: 'no-change' };
  if (!restoreFiles(repo, kase.original, [...hiddenTests, ...supportFiles], clone)) return { outcome: 'setup-failed' };
  const r = runTests(clone, kase, box, timeoutSeconds, outputFile, mask);
  if (r.timedOut) return { outcome: 'timeout' };
  return { outcome: r.ok ? 'pass' : 'tests-failed' };
}

// A fresh clone of `sha` at unit.clone (any previous one removed) with its setup run there, outside the sandbox and with the grading
// environment. `clean` is cloneAt's. Returns { base } or { reason } ('clone-failed' or 'setup-failed').
function prepare(repo, sha, entry, unit, env, clean) {
  removeClone(unit.clone);
  try {
    cloneAt(repo, sha, { exclude: entry.exclude ?? [], dir: unit.clone, clean });
  } catch {
    return { reason: 'clone-failed' };
  }
  return runSetup(unit.clone, entry, { repo, env: gradingEnv(env) }).ok ? {} : { reason: 'setup-failed' };
}

// The two checks that keep a case, each in its own fresh clone. Null check: base, with the original's hidden tests and support files
// restored, must fail the test command. Oracle check: original must pass it. Returns 'pass', 'passes-at-base', 'fails-at-original',
// 'clone-failed' or 'setup-failed', and 'timeout' or 'launch-failed' (no exit code) when a test run decided nothing about the case.
// With `clean` (cloneAt's), both clones are cleaned and both run the source repository's hidden tests and support files.
// The clone is removed when the check returns.
export function validateCase({ repo, kase, entry, env, unit, profileFile, wrap, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS, clean }) {
  const box = sandboxed({ env, unit, profileFile, wrap });
  const tests = [...(kase.hiddenTests ?? []), ...(kase.supportFiles ?? [])];
  const undecided = (r) => (r.timedOut ? 'timeout' : r.code === null ? 'launch-failed' : null);
  try {
    const atBase = prepare(repo, kase.base, entry, unit, env, clean);
    if (atBase.reason) return atBase.reason;
    if (!restoreFiles(repo, kase.original, tests, unit.clone)) return 'clone-failed';
    const nullRun = runTests(unit.clone, kase, box, timeoutSeconds);
    if (undecided(nullRun)) return undecided(nullRun);
    if (nullRun.ok) return 'passes-at-base';
    const atOriginal = prepare(repo, kase.original, entry, unit, env, clean);
    if (atOriginal.reason) return atOriginal.reason;
    // A cleaned clone holds cleaned hidden tests and support files: the oracle runs the source repository's, as the null check does.
    if (clean && !restoreFiles(repo, kase.original, tests, unit.clone)) return 'clone-failed';
    const oracle = runTests(unit.clone, kase, box, timeoutSeconds);
    return undecided(oracle) ?? (oracle.ok ? 'pass' : 'fails-at-original');
  } finally {
    removeClone(unit.clone);
  }
}
