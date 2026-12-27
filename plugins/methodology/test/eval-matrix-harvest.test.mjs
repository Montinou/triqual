import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs, {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { casesDir } from '../cli/lib/eval-matrix-cases.mjs';
import { REASONS, caseId, harvest } from '../cli/lib/eval-matrix-harvest.mjs';
import { briefOf, constraintsOf, promptOf } from '../cli/lib/eval-matrix-plan-tasks.mjs';
import { main } from '../cli/eval.mjs';
import { readTasks } from '../skills/executing-plans/scripts/lib/plan.mjs';

// Invented repositories only, under one temporary directory. No git config or variable of the machine reaches git.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'matrix-harvest-')));
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.HOME = join(root, 'home');
delete process.env.XDG_CONFIG_HOME;

const ROLE = 'tdd-implementer';
const MODEL = 'claude-haiku-5-5';
const AT = '2026-11-20T10:00:00Z';
const LATER = '2026-11-20T10:00:30Z';
const OLD = '2026-11-01T10:00:00Z';
const SQUASHED_AT = '2026-11-20T10:30:00Z';
const GHOST = '0123456789abcdef0123456789abcdef01234567';

function git(cwd, args, env = {}) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

const write = (cwd, path, body) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), body);
};

function commit(cwd, subject, at = AT, committedAt = at) {
  git(cwd, ['add', '-A']);
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', subject],
    { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: committedAt });
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

function init(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, 'src/a.mjs', 'export const a = 1;\n');
  commit(dir, 'feat: base');
}

const fn = (name) => `export function ${name}() { return 1; }\n`;
// One commit with a source file and its test.
function feature(dir, name, subject, { at = AT, committedAt = at, pkg = '' } = {}) {
  write(dir, `${pkg}src/${name}.mjs`, fn(name));
  write(dir, `${pkg}test/${name}.test.mjs`, `import { ${name} } from '../src/${name}.mjs';\n`);
  return commit(dir, subject, at, committedAt);
}

const listed = join(root, 'work', 'listed-repo');
const unlisted = join(root, 'work', 'unlisted-repo');
const sha = {};
const repos = () => ({ 'listed-repo': { setup: `touch ${join(root, 'setup-ran')}`, timeoutSeconds: 30, path: listed } });
const emptyLedger = () => ({ plansDir: join(root, 'no-plans'), plans: [] });
const planned = join(root, 'work', 'planned-repo');
const inPlanned = () => ({ 'planned-repo': { setup: 'true', path: planned } });

before(() => {
  init(listed);
  sha.bee = feature(listed, 'bee', 'feat: bee');
  sha.quiet = feature(listed, 'quiet', 'feat: quiet change');
  git(listed, ['checkout', '-q', '-b', 'side']);
  sha.side = feature(listed, 'side', 'feat: side');
  git(listed, ['checkout', '-q', 'main']);
  write(listed, 'src/a.mjs', 'export const a = 2;\n');
  sha.tidy = commit(listed, 'chore: tidy');
  write(listed, 'test/p.test.mjs', "import 'node:test';\n");
  sha.testsOnly = commit(listed, 'test: only');
  write(listed, 'docs/guide.md', '# Guide\n');
  commit(listed, 'docs: guide');
  sha.gamma = feature(listed, 'gamma', 'feat: gamma');
  sha.kappa = feature(listed, 'kappa', 'feat: kappa', { pkg: 'pkg/' });
  sha.twinOld = feature(listed, 'twinone', 'fix: twin', { at: OLD });
  sha.twin = feature(listed, 'twintwo', 'fix: twin');
  feature(listed, 'dupone', 'fix: dup');
  feature(listed, 'duptwo', 'fix: dup');
  sha.omega = feature(listed, 'omega', 'feat: omega', { at: OLD });
  write(listed, 'docs/added.md', '# Added by the task\n');
  sha.chi = feature(listed, 'chi', 'feat: chi');
  write(listed, 'docs/psi-task.md', 'Write src/psi.mjs.\n');
  commit(listed, 'docs: psi task');
  sha.psi = feature(listed, 'psi', 'feat: psi');
  sha.squashed = feature(listed, 'squashed', 'feat: squashed task', { committedAt: SQUASHED_AT });
  init(unlisted);
  sha.hidden = feature(unlisted, 'hidden', 'feat: hidden');
  init(planned);
  sha.one = feature(planned, 'one', 'feat: one');
  sha.two = feature(planned, 'two', 'feat: two');
  write(planned, 'test/only.test.mjs', "import test from 'node:test';\ntest('only', () => {});\n");
  sha.only = commit(planned, 'test: only');
});

after(() => rmSync(root, { recursive: true, force: true }));

const printed = (s, subject = 'x') => `[main ${s.slice(0, 7)}] ${subject}`;
const agentIdOf = (toolUseId) => createHash('sha256').update(toolUseId).digest('hex').slice(0, 8);
const ran = (bash, out = '') => ({ bash, out });
// The steps of a dispatch that ran its test and made a printing commit.
const steps = (name, s) => [ran(`node --test test/${name}.test.mjs`), ran('git commit -m x', printed(s))];
const dispatch = (id, name, s, extra = {}) => ({ id, prompt: `Implement ${name}() in src/${name}.mjs.`, steps: steps(name, s), ...extra });

function stepRecords(step, i, cwd) {
  const id = `s${i}`;
  const rec = (role, content) => ({ type: role, timestamp: AT, cwd, message: { role, content, ...(role === 'assistant' ? { model: MODEL } : {}) } });
  const use = (name, input) => rec('assistant', [{ type: 'tool_use', id, name, input }]);
  const result = (content, isError) => rec('user', [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]);
  if (step.read !== undefined) return [use('Read', { file_path: step.read }), result(step.text)];
  if (step.write !== undefined) return [use('Write', { file_path: step.write, content: step.text }), result('ok')];
  return [use('Bash', { command: step.bash }), result(step.out ?? '', step.err === true)];
}

// One main session with the dispatches in the given order, and one subagent transcript per dispatch that has steps.
function writeTranscripts(dir, dispatches) {
  const subagents = join(dir, 'proj', 'sess', 'subagents');
  mkdirSync(subagents, { recursive: true });
  const lines = [];
  for (const d of dispatches) {
    const at = d.at ?? AT;
    const cwd = d.cwd ?? listed;
    const call = (id, name, input) => ({ type: 'assistant', timestamp: at, cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
    const result = (id, extra) => ({ type: 'user', timestamp: at, cwd, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult: extra });
    for (const [i, w] of (d.writes ?? []).entries()) lines.push(call(`${d.id}_w${i}`, 'Write', w), result(`${d.id}_w${i}`, {}));
    lines.push(call(d.id, 'Agent', { subagent_type: `roles:${d.role ?? ROLE}`, description: 'T1', prompt: d.prompt }));
    const agentId = d.steps ? agentIdOf(d.id) : undefined;
    lines.push(result(d.id, agentId ? { agentId } : {}));
    if (agentId) {
      const sub = d.steps.flatMap((step, i) => stepRecords(step, i, cwd));
      writeFileSync(join(subagents, `agent-${agentId}.jsonl`), `${sub.map((r) => JSON.stringify(r)).join('\n')}\n`);
    }
  }
  writeFileSync(join(dir, 'proj', 'sess.jsonl'), `${lines.map((r) => JSON.stringify(r)).join('\n')}\n`);
}

const fresh = (prefix) => mkdtempSync(join(root, prefix));
function transcripts(dispatches) {
  const dir = fresh('transcripts-');
  writeTranscripts(dir, dispatches);
  return dir;
}

// Runs fn with a `git` on PATH that logs its arguments, and returns { result, log }.
function logged(fn_) {
  const bin = fresh('bin-');
  const log = join(bin, 'git.log');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    const result = fn_();
    return { result, log: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] };
  } finally {
    process.env.PATH = path;
  }
}

// Harvests the dispatches into a fresh store (or `evals`).
function run(dispatches, { evals = fresh('evals-'), repos: listedRepos = repos(), repoName, readLedger = emptyLedger } = {}) {
  const opts = { role: ROLE, repoName, root: transcripts(dispatches), evals, repos: listedRepos, env: process.env, readLedger };
  const { result, log } = logged(() => harvest(opts));
  const { plan, noLedger, ...r } = result;
  const dirOf = (id) => join(casesDir(evals), caseId(ROLE, id));
  return {
    r, plan, noLedger, log, evals, dirOf,
    has: (id) => existsSync(dirOf(id)),
    read: (id) => JSON.parse(readFileSync(join(dirOf(id), 'case.json'), 'utf8')),
    file: (id, name) => readFileSync(join(dirOf(id), 'files', name), 'utf8'),
  };
}

const none = () => Object.fromEntries(REASONS.map((reason) => [reason, 0]));

// The files a harvest reads while `fn` runs: every path given to readFileSync, by any module.
function readsDuring(fn) {
  const real = fs.readFileSync;
  const paths = [];
  fs.readFileSync = (path, ...rest) => { paths.push(String(path)); return real(path, ...rest); };
  syncBuiltinESMExports();
  try { return { ...fn(), paths }; } finally { fs.readFileSync = real; syncBuiltinESMExports(); }
}

test('caseId is the first 16 hex of sha256 over role and tool use id', () => {
  assert.equal(caseId(ROLE, 't1'), createHash('sha256').update(`${ROLE}\nt1`).digest('hex').slice(0, 16));
});

test('a repository not in the file is never read', () => {
  const dispatches = [
    dispatch('u1', 'hidden', sha.hidden, { cwd: unlisted }),
    dispatch('u2', 'hidden', sha.hidden, {
      cwd: join(root, 'work'), steps: [ran(`cd ${unlisted} && node --test test/hidden.test.mjs`), ran(`git -C ${unlisted} commit -m x`, printed(sha.hidden))],
    }),
  ];
  const { r, log: gitLog } = run(dispatches);
  assert.equal(r.kept, 0);
  assert.equal(r.excluded['no-setup'], 2);
  assert.ok(!gitLog.some((line) => line.includes(unlisted)));
  assert.deepEqual(gitLog, []);
  // Listed without a path, or left out by --repo, it is not read either.
  for (const opts of [{ repos: { 'unlisted-repo': { setup: 'true' } } }, { repoName: 'another' }]) {
    const other = run([dispatches[0], dispatch('l1', 'bee', sha.bee)], opts);
    assert.equal(other.r.kept, 0);
    assert.equal(other.r.excluded['no-setup'], 2);
    assert.deepEqual(other.log, []);
  }
});

test('an inherited GIT_DIR does not make git read a repository the file does not list', () => {
  // The commit exists only in the unlisted repository: the listed one does not hold it, so it is unreachable there.
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = join(unlisted, '.git');
  try {
    const { r, log } = run([dispatch('e1', 'hidden', sha.hidden, { cwd: listed })]);
    assert.deepEqual([r.kept, r.excluded.unreachable], [0, 1]);
    assert.ok(log.length > 0 && log.every((line) => line.startsWith(`-C ${listed} `)));
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});

// The excluded name is one no temporary path holds (a macOS temp root is /private/var/...), so a match means the exclusion applied.
const EXCLUDED = 'guardeddocs';

// A dispatch of `name` in `cwd` whose prompt names the brief at `path`, which the transcript read whole.
const briefed = (id, name, s, cwd, path) => dispatch(id, name, s, {
  cwd, prompt: `Implement ${name}() in src/${name}.mjs from ${path}.`, steps: [{ read: path, text: '# Brief\n' }, ...steps(name, s)],
});

test('a brief under an excluded path of its repository is brief-lost, tracked or not', () => {
  const guarded = join(root, 'work', 'guarded-repo');
  init(guarded);
  write(guarded, `${EXCLUDED}/tracked.md`, '# Tracked\n');
  commit(guarded, 'docs: tracked brief');
  const [eel, fox, ok] = ['eel', 'fox', 'ok'].map((name) => feature(guarded, name, `feat: ${name}`));
  write(guarded, `${EXCLUDED}/brief.md`, '# Untracked\n');
  write(guarded, 'docs/brief.md', '# Ordinary\n');
  const guard = { 'guarded-repo': { setup: 'true', path: guarded, exclude: [EXCLUDED] } };
  const inTree = join(guarded, EXCLUDED, 'tracked.md');
  const onDisk = join(guarded, EXCLUDED, 'brief.md');
  const tracked = run([dispatch('t1', 'eel', eel, { cwd: guarded, prompt: `Implement eel() in src/eel.mjs from ${inTree}.` }), briefed('t2', 'ok', ok, guarded, join(guarded, 'docs', 'brief.md'))], { repos: guard });
  assert.deepEqual(tracked.r, { found: 2, kept: 1, filled: 0, excluded: { ...none(), 'brief-lost': 1 } });
  assert.ok(!tracked.has('t1') && tracked.has('t2'));
  const untracked = run([briefed('u1', 'fox', fox, guarded, onDisk), briefed('u2', 'ok', ok, guarded, join(guarded, 'docs', 'brief.md'))], { repos: guard });
  assert.deepEqual(untracked.r, { found: 2, kept: 1, filled: 0, excluded: { ...none(), 'brief-lost': 1 } });
  assert.ok(!untracked.has('u1') && untracked.has('u2'));
});

test('an excluded segment is matched wherever it sits in the path, ignoring case', () => {
  const segment = join(root, 'work', 'segment-repo');
  init(segment);
  // One commit per dispatch, so a dispatch that leaks is not hidden as a duplicate of an earlier one.
  const [eel, elk, emu, ok] = ['eel', 'elk', 'emu', 'ok'].map((name) => feature(segment, name, `feat: ${name}`));
  write(segment, `${EXCLUDED}/brief.md`, '# Excluded\n');
  write(segment, `.claude/worktrees/other/${EXCLUDED}/brief.md`, '# Sibling\n');
  write(segment, 'docs/brief.md', '# Ordinary\n');
  const guard = { 'segment-repo': { setup: 'true', path: segment, exclude: [`./${EXCLUDED}/`] } };
  const { r, has } = run([
    briefed('c1', 'eel', eel, segment, join(segment, '.claude', 'worktrees', 'other', EXCLUDED, 'brief.md')),
    briefed('c2', 'elk', elk, segment, join(segment, 'Guardeddocs', 'brief.md')),
    briefed('c3', 'emu', emu, segment, join(segment.toUpperCase(), EXCLUDED, 'brief.md')),
    briefed('c4', 'ok', ok, segment, join(segment, 'docs', 'brief.md')),
  ], { repos: guard });
  assert.deepEqual(r, { found: 4, kept: 1, filled: 0, excluded: { ...none(), 'brief-lost': 3 } });
  assert.ok(has('c4'));
});

test('an excluded path reached through a symlink, of the repository or of a link to it, is brief-lost', () => {
  const linked = join(root, 'work', 'link-repo');
  init(linked);
  // One commit per dispatch, so a dispatch that leaks is not hidden as a duplicate of an earlier one.
  const [fern, fox, fig, ok] = ['fern', 'fox', 'fig', 'ok'].map((name) => feature(linked, name, `feat: ${name}`));
  write(linked, `${EXCLUDED}/brief.md`, '# Linked\n');
  write(linked, 'docs/brief.md', '# Ordinary\n');
  symlinkSync(EXCLUDED, join(linked, 'notes'));
  const alias = join(root, 'work', 'alias-repo');
  symlinkSync(linked, alias);
  const guard = { 'link-repo': { setup: 'true', path: linked, exclude: [EXCLUDED] } };
  const { r, has } = run([
    briefed('y1', 'fern', fern, linked, join(linked, 'notes', 'brief.md')),
    briefed('y2', 'fox', fox, linked, join(alias, 'notes', 'brief.md')),
    briefed('y3', 'fig', fig, linked, join(alias, EXCLUDED, 'brief.md')),
    briefed('y4', 'ok', ok, linked, join(linked, 'docs', 'brief.md')),
  ], { repos: guard });
  assert.deepEqual(r, { found: 4, kept: 1, filled: 0, excluded: { ...none(), 'brief-lost': 3 } });
  assert.ok(has('y4'));
});

test('a brief behind a live link to an excluded directory is brief-lost even when the brief is deleted', () => {
  const gone = join(root, 'work', 'gone-repo');
  init(gone);
  const [hen, ok] = ['hen', 'ok'].map((name) => feature(gone, name, `feat: ${name}`));
  write(gone, `${EXCLUDED}/other.md`, '# Other\n');
  write(gone, `${EXCLUDED}/brief.md`, '# Deleted\n');
  rmSync(join(gone, EXCLUDED, 'brief.md'));
  write(gone, 'docs/brief.md', '# Ordinary\n');
  symlinkSync(EXCLUDED, join(gone, 'notes'));
  const guard = { 'gone-repo': { setup: 'true', path: gone, exclude: [EXCLUDED] } };
  const { r, has } = run([
    briefed('g1', 'hen', hen, gone, join(gone, 'notes', 'brief.md')),
    briefed('g2', 'ok', ok, gone, join(gone, 'docs', 'brief.md')),
  ], { repos: guard });
  assert.deepEqual(r, { found: 2, kept: 1, filled: 0, excluded: { ...none(), 'brief-lost': 1 } });
  assert.ok(has('g2') && !has('g1'));
});

test('every git command runs in the entry path, never in a directory of the transcript', () => {
  const wt = join(listed, '.claude', 'worktrees', 'live');
  git(listed, ['worktree', 'add', '-q', '--detach', wt]);
  try {
    const { r, log, read } = run([dispatch('w1', 'gamma', sha.gamma, {
      cwd: wt,
      prompt: `Implement gamma() in ${join(wt, 'src', 'gamma.mjs')}. Guide: ${join(listed, 'docs', 'guide.md')}.`,
      steps: [ran(`cd ${unlisted} && ls`), ran(`cd ${wt} && node --test test/gamma.test.mjs`), ran('git commit -m x', printed(sha.gamma))],
    })]);
    assert.equal(r.kept, 1);
    assert.ok(log.length > 0);
    assert.deepEqual(log.filter((line) => !line.startsWith(`-C ${listed} `)), []);
    // A path of the main checkout is inside the source repository, which a replay cannot read.
    assert.equal(read('w1').prompt, 'Implement gamma() in {{WORK}}/src/gamma.mjs. Guide: {{WORK}}/docs/guide.md.');
  } finally {
    git(listed, ['worktree', 'remove', '--force', wt]);
  }
});

test('every task with tests and source is kept, whatever its review outcome', () => {
  // Merged, never merged, and a task a review later found an escape in: difficulty never decides.
  const { r, read } = run([
    dispatch('k1', 'bee', sha.bee),
    dispatch('k2', 'side', sha.side),
    dispatch('k3', 'quiet', sha.quiet, { prompt: 'T13 of plan 2026-11-20-role-replay: quiet.mjs.' }),
  ]);
  assert.deepEqual(r, { found: 3, kept: 3, filled: 0, excluded: none() });
  assert.equal(read('k2').original, sha.side);
  assert.equal(existsSync(join(root, 'setup-ran')), false);
});

test('each case records goldModel and the fields a replay needs, in private files', () => {
  const { read, dirOf } = run([dispatch('g1', 'bee', sha.bee)]);
  const kase = read('g1');
  assert.equal(kase.goldModel, 'claude-haiku-5-5');
  const { originalUsd, ...rest } = kase;
  assert.equal(typeof originalUsd, 'number');
  assert.deepEqual(rest, {
    v: 1,
    id: caseId(ROLE, 'g1'),
    role: ROLE,
    dispatchedAt: AT,
    repo: listed,
    repoName: 'listed-repo',
    base: git(listed, ['rev-parse', `${sha.bee}^`]).trim(),
    original: sha.bee,
    prompt: 'Implement bee() in src/bee.mjs.',
    hiddenTests: ['test/bee.test.mjs'],
    supportFiles: [],
    testCommand: 'node --test test/bee.test.mjs',
    goldModel: MODEL,
  });
  assert.equal(statSync(join(dirOf('g1'), 'case.json')).mode & 0o777, 0o600);
  assert.equal(statSync(dirOf('g1')).mode & 0o777, 0o700);
});

test('a stored case only gains a missing goldModel', () => {
  const evals = fresh('evals-');
  const stored = (id, doc) => {
    const dir = join(casesDir(evals), caseId(ROLE, id));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'case.json'), JSON.stringify(doc));
    return doc;
  };
  const audited = { v: 1, id: caseId(ROLE, 's1'), role: ROLE, fair: true, check: 'pass', prompt: 'Audited.', validated: true };
  const before_ = stored('s1', audited);
  const other = stored('s2', { ...audited, id: caseId(ROLE, 's2'), goldModel: 'claude-opus-5-5' });
  const dispatches = [dispatch('s1', 'bee', sha.bee), dispatch('s2', 'quiet', sha.quiet)];
  const first = run(dispatches, { evals });
  assert.equal(first.r.kept, 2);
  assert.equal(first.r.filled, 1);
  assert.deepEqual(first.read('s1'), { ...before_, goldModel: 'claude-haiku-5-5' });
  assert.deepEqual(first.read('s2'), other);
  assert.equal(run(dispatches, { evals }).r.filled, 0);
  assert.deepEqual(first.log, []);
});

test('a removed worktree is read from the entry path', () => {
  const gone = join(root, 'elsewhere', 'old-wt');
  const nested = join(listed, '.worktrees', 'gone');
  const inside = join(listed, '.claude', 'worktrees', 'old-wt');
  git(listed, ['worktree', 'add', '-q', '--detach', gone]);
  rmSync(gone, { recursive: true });
  const { r, read } = run([
    dispatch('r1', 'bee', sha.bee, { cwd: gone, prompt: `Implement bee() in ${join(gone, 'src', 'bee.mjs')}.` }),
    dispatch('r2', 'kappa', sha.kappa, {
      prompt: `Implement kappa() in ${join(nested, 'pkg', 'src', 'kappa.mjs')}.`,
      steps: [ran(`cd ${join(nested, 'pkg')} && node --test test/kappa.test.mjs`), ran('git commit -m x', printed(sha.kappa))],
    }),
    dispatch('r3', 'quiet', sha.quiet, { cwd: inside }),
  ], { repos: { 'listed-repo': { setup: 'true', path: listed }, 'old-wt': { setup: 'true', path: `${listed}/` } } });
  assert.equal(r.kept, 3);
  // Two names of one repository: the one named deepest in a directory wins.
  assert.equal(read('r3').repoName, 'old-wt');
  assert.deepEqual([read('r1').repo, read('r1').repoName], [listed, 'old-wt']);
  assert.equal(read('r1').prompt, 'Implement bee() in {{WORK}}/src/bee.mjs.');
  assert.equal(read('r2').repoName, 'listed-repo');
  assert.equal(read('r2').prompt, 'Implement kappa() in {{WORK}}/pkg/src/kappa.mjs.');
  assert.equal(read('r2').testCommand, 'cd {{WORK}}/pkg && node --test test/kappa.test.mjs');
  git(listed, ['worktree', 'prune']);
});

test('a second dispatch of the same commit is a duplicate', () => {
  // The later dispatch comes first in the transcript: the earliest wins.
  const dispatches = [dispatch('d2', 'bee', sha.bee, { at: LATER }), dispatch('d1', 'bee', sha.bee)];
  const first = run(dispatches);
  assert.deepEqual([first.r.kept, first.r.excluded.duplicate], [1, 1]);
  assert.ok(first.has('d1') && !first.has('d2'));
  // A stored case of the commit wins over every new dispatch.
  const again = run([dispatch('d0', 'bee', sha.bee, { at: OLD })], { evals: first.evals });
  assert.deepEqual([again.r.kept, again.r.excluded.duplicate], [0, 1]);
});

test('a new file that only a hidden test names is restored by the grader, so it is no source to write', () => {
  const { r } = run([dispatch('n1', 'bee', sha.bee, { prompt: 'Make the test pass.' })]);
  assert.deepEqual([r.kept, r.excluded['no-source']], [0, 1]);
});

test('each excluded dispatch counts once, under its reason', () => {
  const lost = join(root, 'briefs', 'lost.md');
  const test_ = ran('node --test test/bee.test.mjs');
  const made = (s) => ran('git commit -m x', printed(s));
  const { r, evals } = run([
    { id: 'x1', prompt: 'Implement bee().', steps: null },
    dispatch('x2', 'bee', sha.bee, { prompt: `Read ${lost}.` }),
    dispatch('x3', 'bee', sha.bee, { steps: [test_] }),
    dispatch('x4', 'bee', sha.bee, { steps: [test_, made(GHOST)] }),
    dispatch('x5', 'bee', sha.bee, { steps: [test_, made(sha.tidy)] }),
    dispatch('x6', 'bee', sha.bee, { steps: [test_, made(sha.testsOnly)] }),
    dispatch('x7', 'bee', sha.bee, { steps: [ran('npm run lint'), made(sha.bee)] }),
    dispatch('x8', 'hidden', sha.hidden, { cwd: unlisted }),
    dispatch('x9', 'quiet', sha.quiet),
    dispatch('x10', 'quiet', sha.quiet, { at: LATER }),
  ]);
  assert.deepEqual(REASONS, ['no-subagent-transcript', 'brief-lost', 'no-commit', 'unreachable', 'no-tests', 'no-source', 'no-test-command', 'no-setup', 'duplicate', 'no-plan', 'plan-changed']);
  const each = Object.fromEntries(REASONS.map((reason) => [reason, 1]));
  assert.deepEqual(r, { found: 10, kept: 1, filled: 0, excluded: { ...each, 'no-plan': 0, 'plan-changed': 0 } });
  assert.deepEqual(readdirSync(casesDir(evals)), [caseId(ROLE, 'x9')]);
});

test('a brief read whole, printed with cat or written by the dispatcher is stored with the case', () => {
  const brief = (name) => join(root, 'briefs', name);
  const inRepo = join(listed, '.methodology', 'sdd', 'task.md');
  const text = `Add it in ${join(listed, 'src', 'x.mjs')}.\n`;
  const stored = 'Add it in {{WORK}}/src/x.mjs.\n';
  const { r, read, file, dirOf } = run([
    dispatch('b1', 'bee', sha.bee, { prompt: `Read ${brief('one.md')} about bee.mjs.`, steps: [{ read: brief('one.md'), text }, ...steps('bee', sha.bee)] }),
    dispatch('b2', 'quiet', sha.quiet, { prompt: `Read ${brief('two.md')} about quiet.mjs.`, steps: [ran(`cat ${brief('two.md')}`, text), ...steps('quiet', sha.quiet)] }),
    dispatch('b3', 'gamma', sha.gamma, { prompt: `Read ${brief('three.md')} about gamma.mjs.`, writes: [{ file_path: brief('three.md'), content: text }] }),
    dispatch('b4', 'side', sha.side, { prompt: `Read ${inRepo} about side.mjs.`, steps: [{ read: inRepo, text }, ...steps('side', sha.side)] }),
  ]);
  assert.equal(r.kept, 4);
  for (const [id, name, source] of [['b1', 'one.md', 'bee'], ['b2', 'two.md', 'quiet'], ['b3', 'three.md', 'gamma'], ['b4', 'task.md', 'side']]) {
    assert.equal(read(id).prompt, `Read {{CASE}}/files/${name} about ${source}.mjs.`);
    assert.equal(file(id, name), stored);
    assert.equal(statSync(join(dirOf(id), 'files', name)).mode & 0o777, 0o600);
  }
});

test('a brief printed in one command with another file, an echoed line between them, is stored with the case', () => {
  const brief = (name) => join(root, 'briefs', name);
  const common = 'Rules for every task.\n';
  const { r, read, file } = run([
    dispatch('m1', 'bee', sha.bee, {
      prompt: `Read ${brief('four.md')} and ${brief('common.md')} about bee.mjs.`,
      steps: [
        ran(`cat ${brief('four.md')}; echo ----; cat ${brief('common.md')}`, `Add it in ${join(listed, 'src', 'x.mjs')}.\n----\n${common}`),
        ...steps('bee', sha.bee),
      ],
    }),
  ]);
  assert.equal(r.kept, 1);
  assert.equal(read('m1').prompt, 'Read {{CASE}}/files/four.md and {{CASE}}/files/common.md about bee.mjs.');
  assert.equal(file('m1', 'four.md'), 'Add it in {{WORK}}/src/x.mjs.\n');
  assert.equal(file('m1', 'common.md'), common);
});

test('a brief no read gives is its file, when the file has not changed since the dispatch', () => {
  const text = `Add it in ${join(listed, 'src', 'x.mjs')}.\n`;
  const stored = 'Add it in {{WORK}}/src/x.mjs.\n';
  const workspace = join(listed, '.methodology', 'sdd');
  const [old, printed_, changed] = ['old-brief.md', 'printed-brief.md', 'changed-brief.md'].map((name) => join(workspace, name));
  const plugin = join(process.env.HOME, '.claude', 'plugins', 'cache', 'old-plugin.md');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(dirname(plugin), { recursive: true });
  for (const file of [old, printed_, changed, plugin]) writeFileSync(file, text);
  const dispatched = new Date(AT);
  const earlier = new Date(dispatched.getTime() - 1000);
  for (const file of [old, plugin]) utimesSync(file, earlier, earlier);
  utimesSync(printed_, dispatched, dispatched);
  utimesSync(changed, new Date(dispatched.getTime() + 1000), new Date(dispatched.getTime() + 1000));
  try {
    const { r, read, file, has } = run([
      dispatch('u1', 'bee', sha.bee, { prompt: `Read ${old} about bee.mjs.` }),
      // What the agent printed with other output is not split, and what its whole read gave wins over the file.
      dispatch('u2', 'quiet', sha.quiet, {
        prompt: `Read ${printed_} and ${old} about quiet.mjs.`,
        steps: [ran(`cat ${printed_}; git status --short`, `${text} M src/a.mjs\n`), { read: old, text: 'As it was read.\n' }, ...steps('quiet', sha.quiet)],
      }),
      dispatch('u3', 'gamma', sha.gamma, { prompt: `Read ${changed} about gamma.mjs.` }),
      dispatch('u4', 'side', sha.side, { prompt: `Read ${plugin} about side.mjs.` }),
    ]);
    assert.deepEqual([r.kept, r.excluded['brief-lost']], [3, 1]);
    assert.equal(read('u1').prompt, 'Read {{CASE}}/files/old-brief.md about bee.mjs.');
    assert.equal(file('u1', 'old-brief.md'), stored);
    assert.equal(read('u2').prompt, 'Read {{CASE}}/files/printed-brief.md and {{CASE}}/files/old-brief.md about quiet.mjs.');
    assert.equal(file('u2', 'printed-brief.md'), stored);
    assert.equal(file('u2', 'old-brief.md'), 'As it was read.\n');
    assert.ok(!has('u3'));
    assert.equal(read('u4').prompt, `Read ${plugin} about side.mjs.`);
  } finally {
    rmSync(join(listed, '.methodology'), { recursive: true, force: true });
  }
});

test('an unchanged brief under an excluded path of its repository, or of another checkout, is never opened and is still brief-lost', () => {
  const guarded = join(root, 'work', 'guarded-unchanged-repo');
  init(guarded);
  const ok = feature(guarded, 'ok', 'feat: ok');
  write(guarded, `${EXCLUDED}/brief.md`, '# Untracked\n');
  const earlier = new Date(Date.parse(AT) - 1000);
  utimesSync(join(guarded, EXCLUDED, 'brief.md'), earlier, earlier);
  const guard = { 'guarded-unchanged-repo': { setup: 'true', path: guarded, exclude: [EXCLUDED] } };
  const mine = join(guarded, EXCLUDED, 'brief.md');
  const { r, paths } = readsDuring(() => run([dispatch('x1', 'ok', ok, { cwd: guarded, prompt: `Implement ok() in src/ok.mjs from ${mine}.` })], { repos: guard }));
  assert.deepEqual(r, { found: 1, kept: 0, filled: 0, excluded: { ...none(), 'brief-lost': 1 } });
  assert.ok(paths.length > 0 && !paths.includes(mine), 'the excluded brief was opened');
  write(unlisted, 'old-notes.md', 'Other notes.\n');
  utimesSync(join(unlisted, 'old-notes.md'), earlier, earlier);
  const theirs = join(unlisted, 'old-notes.md');
  const other = readsDuring(() => run([dispatch('x2', 'bee', sha.bee, { prompt: `Implement bee() in src/bee.mjs from ${theirs}.` })]));
  assert.deepEqual([other.r.kept, other.r.excluded['brief-lost']], [0, 1]);
  assert.ok(other.paths.length > 0 && !other.paths.includes(theirs), 'the brief of another checkout was opened');
});

test('a quiet commit is found by subject, which counts only when one commit of it is in the dispatch window', () => {
  const quiet = (name, subject) => [ran(`node --test test/${name}.test.mjs`), ran(`git commit -q -m "${subject}"`)];
  const { r, read } = run([
    dispatch('q1', 'twintwo', sha.twin, { steps: quiet('twintwo', 'fix: twin') }),
    dispatch('q2', 'duptwo', sha.twin, { steps: quiet('duptwo', 'fix: dup') }),
  ]);
  assert.deepEqual([r.kept, r.excluded.unreachable], [1, 1]);
  assert.equal(read('q1').original, sha.twin);
});

test('a quiet commit of a task squashed after its dispatch is found by the author time the squash kept', () => {
  const quiet = [ran('node --test test/squashed.test.mjs'), ran('git commit -q -m "feat: squashed task"')];
  const { r, read } = run([dispatch('q5', 'squashed', sha.squashed, { steps: quiet })]);
  assert.deepEqual([r.kept, r.excluded.unreachable], [1, 0]);
  assert.equal(read('q5').original, sha.squashed);
});

test('a quiet commit made in an unlisted repository is never matched to a listed one by its subject', () => {
  const there = `cd ${unlisted} && `;
  const quiet = [ran(`${there}node --test test/quiet.test.mjs`), ran(`${there}git commit -q -m "feat: quiet change"`)];
  const got = run([dispatch('f1', 'quiet', sha.quiet, { steps: quiet })]);
  assert.deepEqual(got.r, { found: 1, kept: 0, filled: 0, excluded: { ...none(), 'no-setup': 1 } });
  assert.deepEqual(readdirSync(casesDir(got.evals)), []);
});

test('a printed sha still ties such a dispatch, and no path of the unlisted checkout becomes a work path', () => {
  const other = join(unlisted, 'src', 'hidden.mjs');
  const { r, read } = run([dispatch('f2', 'quiet', sha.quiet, {
    prompt: `Implement quiet() in src/quiet.mjs like ${other}.`,
    steps: [...steps('quiet', sha.quiet), ran(`cd ${unlisted} && git commit -q -m "chore: note"`)],
  })]);
  assert.equal(r.kept, 1);
  assert.equal(read('f2').original, sha.quiet);
  assert.equal(read('f2').prompt, `Implement quiet() in src/quiet.mjs like ${other}.`);
});

test('a single subject match outside the dispatch window is not taken', () => {
  const { r } = run([dispatch('f3', 'omega', sha.omega, {
    steps: [ran('node --test test/omega.test.mjs'), ran('git commit -q -m "feat: omega"')],
  })]);
  assert.deepEqual([r.kept, r.excluded.unreachable], [0, 1]);
});

test('a brief the task commit adds is not tracked: it comes from its read, or is lost', () => {
  const brief = join(listed, 'docs', 'added.md');
  const { read, file } = run([briefed('h1', 'chi', sha.chi, listed, brief)]);
  assert.equal(read('h1').prompt, 'Implement chi() in src/chi.mjs from {{CASE}}/files/added.md.');
  assert.equal(file('h1', 'added.md'), '# Brief\n');
  const unread = run([dispatch('h2', 'chi', sha.chi, { prompt: `Implement chi() from ${brief}.` })]);
  assert.deepEqual([unread.r.kept, unread.r.excluded['brief-lost']], [0, 1]);
});

test('a new file that only a tracked brief names is source, not a support file', () => {
  const { r, read } = run([dispatch('h3', 'psi', sha.psi, { prompt: `Do ${join(listed, 'docs', 'psi-task.md')}.` })]);
  assert.deepEqual([r.kept, r.excluded['no-source']], [1, 0]);
  assert.deepEqual([read('h3').supportFiles, read('h3').prompt], [[], 'Do {{WORK}}/docs/psi-task.md.']);
});

test('a test command with a credential in its env prefix is not stored', () => {
  const { r, evals } = run([dispatch('s3', 'bee', sha.bee, {
    steps: [ran('DB_PASSWORD=x node --test test/bee.test.mjs'), ran('git commit -m x', printed(sha.bee))],
  })]);
  assert.deepEqual([r.kept, r.excluded['no-test-command']], [0, 1]);
  assert.deepEqual(readdirSync(casesDir(evals)), []);
});

test('an excluded path is neither a hidden test, a support file nor source', () => {
  const dir = join(root, 'work', 'private-repo');
  init(dir);
  write(dir, `${EXCLUDED}/help.mjs`, fn('help'));
  write(dir, 'test/private/rows.json', '[]\n');
  write(dir, 'src/eel.mjs', fn('eel'));
  write(dir, 'test/eel.test.mjs', `import '../src/eel.mjs';\nimport '../${EXCLUDED}/help.mjs';\n`);
  const eel = commit(dir, 'feat: eel');
  write(dir, `${EXCLUDED}/elk.mjs`, fn('elk'));
  write(dir, 'test/elk.test.mjs', "import 'node:test';\n");
  const elk = commit(dir, 'feat: elk');
  const { r, read } = run([
    dispatch('p5', 'eel', eel, { cwd: dir }),
    dispatch('p6', 'elk', elk, { cwd: dir, prompt: 'Implement elk().' }),
  ], { repos: { 'private-repo': { setup: 'true', path: dir, exclude: [`./${EXCLUDED}/`, 'test/private'] } } });
  assert.deepEqual(r, { found: 2, kept: 1, filled: 0, excluded: { ...none(), 'no-source': 1 } });
  assert.deepEqual([read('p5').hiddenTests, read('p5').supportFiles], [['test/eel.test.mjs'], []]);
});

test('a brief of another checkout is brief-lost, a plugin file is still copied', () => {
  write(unlisted, 'notes.md', 'Other notes.\n');
  const gone = join(root, 'elsewhere', '.worktrees', 'x', 'notes.md');
  for (const brief of [join(unlisted, 'notes.md'), join(unlisted, 'deleted', 'notes.md'), gone]) {
    const { r } = run([briefed('m1', 'bee', sha.bee, listed, brief)]);
    assert.deepEqual([r.kept, r.excluded['brief-lost']], [0, 1], brief);
  }
  write(process.env.HOME, '.claude/plugins/marketplaces/m/.git/HEAD', 'ref\n');
  const plugin = join(process.env.HOME, '.claude', 'plugins', 'marketplaces', 'm', 'guide.md');
  const { file } = run([briefed('m2', 'quiet', sha.quiet, listed, plugin)]);
  assert.equal(file('m2', 'guide.md'), '# Brief\n');
});

test('the commit is looked up first in the repository where it was made', () => {
  const second = join(root, 'work', 'second-repo');
  init(second);
  const inSecond = feature(second, 'other', 'feat: bee');
  const { read } = run([dispatch('p1', 'other', inSecond, {
    cwd: join(root, 'work'),
    steps: [ran(`cd ${listed} && ls`), ran(`cd ${second} && node --test test/other.test.mjs`), ran(`cd ${second} && git commit -q -m "feat: bee"`)],
  })], { repos: { 'listed-repo': { setup: 'true', path: listed }, 'second-repo': { setup: 'true', path: second } } });
  assert.deepEqual([read('p1').repo, read('p1').original], [second, inSecond]);
});

test('what an interrupted harvest left behind is neither a case nor in the way', () => {
  const evals = fresh('evals-');
  const leftover = join(evals, 'replay', `.tmp-${caseId(ROLE, 'i1')}`);
  mkdirSync(leftover, { recursive: true });
  writeFileSync(join(leftover, 'case.json'), JSON.stringify({ role: ROLE, repoName: 'listed-repo', original: sha.bee }));
  const { r, read } = run([dispatch('i1', 'bee', sha.bee)], { evals });
  assert.equal(r.kept, 1);
  assert.equal(read('i1').original, sha.bee);
  assert.equal(existsSync(leftover), false);
});

test('an existing brief outside the work directories is its transcript copy, a plugin file, or brief-lost', () => {
  // The HOME of the file (a temporary directory of this run) holds the plugin file.
  const outside = join(root, 'briefs', 'outside.md');
  mkdirSync(dirname(outside), { recursive: true });
  writeFileSync(outside, 'Outside brief.\n');
  const plugin = join(process.env.HOME, '.claude', 'plugins', 'cache', 'plugin.md');
  write(process.env.HOME, '.claude/plugins/cache/plugin.md', 'Plugin brief.\n');
  const { r, read, file, has } = run([
    dispatch('o1', 'bee', sha.bee, { prompt: `Read ${outside} about bee.mjs.`, steps: [{ read: outside, text: 'Outside brief.\n' }, ...steps('bee', sha.bee)] }),
    dispatch('o2', 'quiet', sha.quiet, { prompt: `Read ${outside} about quiet.mjs.` }),
    dispatch('o3', 'gamma', sha.gamma, { prompt: `Read ${plugin} about gamma.mjs.` }),
  ]);
  assert.deepEqual([r.kept, r.excluded['brief-lost']], [2, 1]);
  assert.equal(read('o1').prompt, 'Read {{CASE}}/files/outside.md about bee.mjs.');
  assert.equal(file('o1', 'outside.md'), 'Outside brief.\n');
  assert.equal(read('o3').prompt, `Read ${plugin} about gamma.mjs.`);
  assert.ok(!has('o2'));
});

// A HOME with the replay-repos file and transcripts, and the eval command run against it.
async function cli(args, { dispatches = [], reposFile = repos(), env: extra = {}, readLedger = emptyLedger } = {}) {
  const config = fresh('config-');
  mkdirSync(join(config, 'triqual'), { recursive: true });
  writeFileSync(join(config, 'triqual', 'replay-repos.json'), JSON.stringify(reposFile));
  const env = {
    HOME: process.env.HOME, XDG_CONFIG_HOME: config, TRIQUAL_EVALS_DIR: fresh('evals-'),
    TRIQUAL_TRANSCRIPTS_DIR: transcripts(dispatches), ...extra,
  };
  const out = { text: '', write(chunk) { this.text += chunk; return true; } };
  const err = { text: '', write(chunk) { this.text += chunk; return true; } };
  const code = await main(['matrix', 'harvest', ...args], { env, stdout: out, stderr: err, readLedger });
  return { code, out: out.text, err: err.text };
}

test('the command prints counts and no transcript text', async () => {
  const got = await cli(['--role', ROLE], {
    dispatches: [dispatch('c1', 'bee', sha.bee, { prompt: 'SECRET-BRIEF-MARKER bee.mjs' }), dispatch('c2', 'quiet', sha.quiet, { steps: null })],
  });
  assert.equal(got.code, 0);
  assert.equal(got.out, 'tdd-implementer: dispatches 2, cases kept 1, goldModel filled 0; excluded no-subagent-transcript 1\n'
    + 'tdd-implementer: plan tasks 0, cases kept 0\n');
  assert.equal(got.err, '');
  const one = await cli(['--role=complex-implementer', '--repo', 'listed-repo'], { dispatches: [dispatch('c3', 'bee', sha.bee, { role: 'complex-implementer' })] });
  assert.equal(one.out, 'complex-implementer: dispatches 1, cases kept 1, goldModel filled 0\ncomplex-implementer: plan tasks 0, cases kept 0\n');
});

test('the command refuses bad usage, a bad repos file and an unreadable transcripts root', async () => {
  for (const args of [[], ['--role'], ['--role', 'review-fixer'], ['--role', ROLE, '--since', AT], ['--role', ROLE, '--repo', 'absent'], ['--role', ROLE, '--repo', '__proto__']]) {
    const got = await cli(args);
    assert.equal(got.code, 2, args.join(' '));
    assert.equal(got.out, '');
  }
  assert.equal((await cli(['--role', ROLE, '--repo', 'listed-repo'], { reposFile: { 'listed-repo': { setup: 'true' } } })).code, 2);
  assert.equal((await cli(['--role', ROLE], { reposFile: { 'listed-repo': {} } })).code, 2);
  assert.equal((await cli(['--role', ROLE], { env: { TRIQUAL_TRANSCRIPTS_DIR: join(root, 'absent') } })).code, 1);
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /matrix harvest --role/);
});

test('a quiet commit in a directory that is not fully resolved is never matched by its subject', () => {
  const quiet = [ran('node --test test/quiet.test.mjs'), ran('cd "$W" && git commit -q -m "feat: quiet change"')];
  const { r } = run([dispatch('v1', 'quiet', sha.quiet, { steps: quiet })]);
  assert.deepEqual(r, { found: 1, kept: 0, filled: 0, excluded: { ...none(), 'no-setup': 1 } });
});

test('an .md file the task wrote before reading it is not a brief', () => {
  const made = join(listed, 'docs', 'answer.md');
  const { r, evals } = run([
    dispatch('w1', 'bee', sha.bee, {
      prompt: `Implement bee() in src/bee.mjs and write ${made}.`,
      steps: [{ write: made, text: 'SOLUTION\n' }, { read: made, text: 'SOLUTION\n' }, ...steps('bee', sha.bee)],
    }),
    dispatch('w2', 'quiet', sha.quiet, {
      prompt: `Implement quiet() in src/quiet.mjs and write ${made}.`,
      steps: [ran(`cat > ${made} <<'EOF'\nSOLUTION\nEOF`), ran(`cat ${made}`, 'SOLUTION\n'), ...steps('quiet', sha.quiet)],
    }),
  ]);
  assert.deepEqual(r, { found: 2, kept: 0, filled: 0, excluded: { ...none(), 'brief-lost': 2 } });
  assert.deepEqual(readdirSync(casesDir(evals)), []);
  // Read first and written after: it was a brief, and it is stored as it was read.
  const brief = join(root, 'briefs', 'ticked.md');
  const read = run([dispatch('w3', 'bee', sha.bee, {
    prompt: `Read ${brief} about bee.mjs.`,
    steps: [{ read: brief, text: '# Brief\n' }, { write: brief, text: 'done\n' }, { read: brief, text: 'done\n' }, ...steps('bee', sha.bee)],
  })]);
  assert.equal(read.file('w3', 'ticked.md'), '# Brief\n');
});

test('a checkout that only has the directory name of a listed entry is not held', () => {
  const twin = join(root, 'other', 'listed-repo');
  init(twin);
  write(twin, 'notes.md', 'Other notes.\n');
  const notes = join(twin, 'notes.md');
  const { r, evals } = run([dispatch('n1', 'bee', sha.bee, {
    cwd: twin, prompt: `Implement bee() from ${notes}.`, steps: [{ read: notes, text: 'Other notes.\n' }, ...steps('bee', sha.bee)],
  })]);
  assert.deepEqual(r, { found: 1, kept: 0, filled: 0, excluded: { ...none(), 'no-setup': 1 } });
  assert.deepEqual(readdirSync(casesDir(evals)), []);
});

test('a worktree the repository registers is held, wherever it is and whatever its name', () => {
  const wt = join(root, 'elsewhere', 'spare');
  git(listed, ['worktree', 'add', '-q', '--detach', wt]);
  try {
    const { r, read } = run([dispatch('n2', 'bee', sha.bee, { cwd: wt, prompt: `Implement bee() in ${join(wt, 'src', 'bee.mjs')}.` })]);
    assert.equal(r.kept, 1);
    assert.equal(read('n2').prompt, 'Implement bee() in {{WORK}}/src/bee.mjs.');
  } finally {
    git(listed, ['worktree', 'remove', '--force', wt]);
  }
});

const section = (n, name, { role = '**Role:** roles:tdd-implementer\n\n', command = `node --test test/${name}.test.mjs` } = {}) =>
  `### Task ${n}: Add ${name}\n\n${role}Write src/${name}.mjs. Run \`${command}\`.\n\n`;
const planText = (...tasks) => `# Demo Implementation Plan\n\n## Global Constraints\n\n- Keep it small.\n\n## Phase 1: Demo\n\n${tasks.join('')}`;
const done = (id, commit, over = {}) => ({ id, status: 'done', since: Date.parse(LATER), commits: [commit], ...over });
// The reader of a ledger with one plan `demo`, whose document was last modified at `modified`.
function ledgerOf(text, tasks, { modified = OLD } = {}) {
  const plansDir = fresh('plans-');
  const file = join(plansDir, 'demo.md');
  writeFileSync(file, text);
  utimesSync(file, new Date(modified), new Date(modified));
  return () => ({ plansDir, plans: [{ name: 'demo', tasks }] });
}
const planRun = (readLedger, opts = {}) => run([], { repos: inPlanned(), readLedger, ...opts });
const reasons = (over) => ({ ...none(), ...over });

test('harvest writes one case per finished plan task of the role, and a second run keeps them', () => {
  const text = planText(section(1, 'one'), section(2, 'two', { role: '' }), section(3, 'three', { role: '**Role:** roles:complex-implementer\n\n' }));
  const tasks = [done('T1', sha.one), done('T2', sha.two), done('T3', sha.two), { id: 'T4', status: 'todo', since: null, commits: [] }];
  const readLedger = ledgerOf(text, tasks);
  const first = planRun(readLedger);
  assert.deepEqual(first.plan, { found: 2, kept: 2, excluded: none() });
  const id = 'planned-repo:demo:T1';
  assert.deepEqual(first.read(id), {
    v: 1, id: caseId(ROLE, id), role: ROLE, dispatchedAt: '2026-11-20T10:00:30.000Z', repo: planned, repoName: 'planned-repo',
    base: git(planned, ['rev-parse', `${sha.one}^`]).trim(), original: sha.one,
    prompt: promptOf({ n: 1, title: 'Add one', constraints: constraintsOf(text) }), hiddenTests: ['test/one.test.mjs'],
    supportFiles: [], testCommand: 'node --test test/one.test.mjs', originalUsd: null, goldModel: null,
  });
  assert.equal(first.file(id, 'task-1-brief.md'), briefOf(text, readTasks(text)[0]));
  assert.equal(first.file(id, 'global-constraints.md'), constraintsOf(text));
  assert.deepEqual(planRun(readLedger, { evals: first.evals }).plan, { found: 2, kept: 2, excluded: none() });
  assert.equal(readdirSync(casesDir(first.evals)).length, 2);
});

test('the repository path is rewritten, a short sha is resolved and a commit of another repository is unreachable', () => {
  const text = planText(section(1, 'one', { command: `node --test ${planned}/test/one.test.mjs` }), section(2, 'two'), section(3, 'three'))
    .replace('- Keep it small.', `- Work in ${planned}.`);
  const r = planRun(ledgerOf(text, [done('T1', sha.one.slice(0, 8)), done('T2', `ext:../other@${sha.two.slice(0, 8)}`), done('T3', sha.one, { commits: [] })]));
  assert.deepEqual(r.plan, { found: 3, kept: 1, excluded: reasons({ unreachable: 1, 'no-commit': 1 }) });
  const id = 'planned-repo:demo:T1';
  assert.equal(r.read(id).original, sha.one);
  assert.equal(r.read(id).testCommand, 'node --test {{WORK}}/test/one.test.mjs');
  const brief = r.file(id, 'task-1-brief.md');
  assert.ok(brief.includes('{{WORK}}/test/one.test.mjs') && !brief.includes(planned));
  assert.equal(r.file(id, 'global-constraints.md'), '## Global Constraints\n\n- Work in {{WORK}}.\n\n');
  assert.ok(!r.log.some((line) => line.includes('ext:')));
});

test('a plan changed after the task, a task the plan lacks and a text with no command are left out', () => {
  const unnamed = planText(section(1, 'one', { command: 'node --test test/other.test.mjs' }));
  assert.deepEqual(planRun(ledgerOf(unnamed, [done('T1', sha.one), done('T9', sha.one)])).plan.excluded,
    reasons({ 'no-test-command': 1, 'no-plan': 1 }));
  const text = planText(section(1, 'one'));
  // newer than the task's last ledger event; newer than the commit's author date only; no ledger time at all
  for (const [modified, over] of [['2026-11-21T00:00:00Z', {}], ['2026-11-20T10:00:10Z', {}], [OLD, { since: null }]]) {
    assert.deepEqual(planRun(ledgerOf(text, [done('T1', sha.one, over)], { modified })).plan.excluded, reasons({ 'plan-changed': 1 }), modified);
  }
  const gone = () => ({ plansDir: fresh('plans-'), plans: [{ name: 'absent', tasks: [done('T1', sha.one)] }] });
  assert.deepEqual(planRun(gone).plan.excluded, reasons({ 'no-plan': 1 }));
});

test('a commit of tests alone has no source, and the exclude list of the repository applies to a plan task', () => {
  const only = ledgerOf(planText(section(1, 'only')), [done('T1', sha.only)]);
  const excluding = (...paths) => ({ repos: { 'planned-repo': { setup: 'true', path: planned, exclude: paths } } });
  assert.deepEqual(planRun(only).plan, { found: 1, kept: 0, excluded: reasons({ 'no-source': 1 }) });
  assert.deepEqual(planRun(only, excluding('test/only.test.mjs')).plan, { found: 1, kept: 0, excluded: reasons({ 'no-tests': 1 }) });
  const one = ledgerOf(planText(section(1, 'one')), [done('T1', sha.one)]);
  assert.deepEqual(planRun(one, excluding('src')).plan, { found: 1, kept: 0, excluded: reasons({ 'no-source': 1 }) });
});

// A case already in the store: the fields given, and its brief files.
function stored(evals, over, files = {}) {
  const dir = join(casesDir(evals), 'stored');
  mkdirSync(join(dir, 'files'), { recursive: true });
  writeFileSync(join(dir, 'case.json'), JSON.stringify({ v: 1, id: 'stored', role: ROLE, repoName: 'planned-repo', original: GHOST, prompt: 'Add one.', ...over }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'files', name), body);
}

test('a task a stored case already covers is a duplicate, unless that case cannot run', () => {
  const text = planText(section(1, 'one'));
  const readLedger = ledgerOf(text, [done('T1', sha.one)]);
  const brief = briefOf(text, readTasks(text)[0]);
  const outcome = (over, files) => {
    const evals = fresh('evals-');
    stored(evals, over, files);
    return planRun(readLedger, { evals }).plan;
  };
  const duplicate = { found: 1, kept: 0, excluded: reasons({ duplicate: 1 }) };
  const written = { found: 1, kept: 1, excluded: none() };
  assert.deepEqual(outcome({ original: sha.one }), duplicate);
  assert.deepEqual(outcome({ original: sha.one, check: 'pass', fair: false }), duplicate);
  assert.deepEqual(outcome({}, { 'brief.md': `\n${brief}\n` }), duplicate);
  assert.deepEqual(outcome({ original: sha.one, check: 'fails-at-original', fair: false }), written);
  assert.deepEqual(outcome({ original: sha.one, prompt: 'Read /nowhere/briefs/task.md' }), written);
});

test('a commit already written in this run, from a dispatch or from another checkout, is written once', () => {
  const copy = join(fresh('copy-'), 'planned-copy');
  git(root, ['clone', '-q', planned, copy]);
  const readLedger = ledgerOf(planText(section(1, 'one'), section(2, 'two')), [done('T1', sha.one), done('T2', sha.two)]);
  const both = { ...inPlanned(), 'planned-copy': { setup: 'true', path: copy } };
  const r = run([dispatch('p1', 'one', sha.one, { cwd: planned })], { repos: both, readLedger });
  assert.deepEqual(r.plan, { found: 4, kept: 1, excluded: reasons({ duplicate: 3 }) });
});

test('a plan-task case kept by id that cannot run still stops its copy from another checkout', () => {
  const copy = join(fresh('copy-'), 'planned-copy');
  git(root, ['clone', '-q', planned, copy]);
  const readLedger = ledgerOf(planText(section(1, 'one')), [done('T1', sha.one)]);
  const first = planRun(readLedger);
  const file = join(casesDir(first.evals), caseId(ROLE, 'planned-repo:demo:T1'), 'case.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), check: 'fails-at-original', fair: false }));
  const both = { ...inPlanned(), 'planned-copy': { setup: 'true', path: copy } };
  assert.deepEqual(run([], { repos: both, readLedger, evals: first.evals }).plan, { found: 2, kept: 1, excluded: reasons({ duplicate: 1 }) });
});

test('a repository without a ledger adds no task and is named', () => {
  const seen = [];
  const r = run([dispatch('n1', 'bee', sha.bee)], { readLedger: (path, env) => { seen.push([path, env === process.env]); return null; } });
  assert.deepEqual(seen, [[listed, true]]);
  assert.deepEqual(r.plan, { found: 0, kept: 0, excluded: none() });
  assert.deepEqual(r.noLedger, ['listed-repo']);
  assert.deepEqual(r.r, { found: 1, kept: 1, filled: 0, excluded: none() });
});

test('the command prints the plan-task line, and names a repository with no ledger', async () => {
  const without = await cli(['--role', ROLE], { readLedger: () => null });
  assert.equal(without.code, 0);
  assert.equal(without.out.split('\n')[1], 'tdd-implementer: plan tasks 0, cases kept 0');
  assert.equal(without.err, 'no task ledger for listed-repo: its plan tasks were not read\n');
  const readLedger = ledgerOf(planText(section(1, 'one')), [done('T1', sha.one), done('T9', sha.one)]);
  const some = await cli(['--role', ROLE], { reposFile: inPlanned(), readLedger });
  assert.equal(some.out.split('\n')[1], 'tdd-implementer: plan tasks 2, cases kept 1; excluded no-plan 1');
  assert.match((await cli(['--help'])).out, /finished plan tasks/);
});
