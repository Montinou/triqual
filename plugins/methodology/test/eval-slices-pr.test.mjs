// Tests for lib/eval-slices-pr.mjs: the draft effort pull request. `run` is a fake that records every call; no test runs
// real git or gh, touches the network or touches a working tree. The fake creates the role file where `worktree add` puts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prBody, proposeEffort, setEffort } from '../cli/lib/eval-slices-pr.mjs';

const ROLE = 'tdd-implementer';
const FILE = `---\nname: ${ROLE}\nmodel: sonnet\neffort: high\ndisallowedTools: Agent\n---\n\nBody mentions effort: high and stays.\n`;
const ROWS = [
  { id: `${ROLE}/low/all`, role: ROLE, arm: 'low', kind: null, pairs: 42, worse: 0.05, worseCI: [0.01, 0.14], floor: 0.05, newDefect: 0.02, usdPerSlice: 0.1234, decision: 'non-inferior' },
  { id: `${ROLE}/low/edit`, role: ROLE, arm: 'low', kind: 'edit', pairs: 20, worse: null, worseCI: null, floor: null, newDefect: 0, usdPerSlice: 0.2 },
];
const NOW = () => new Date('2026-12-11T10:00:00Z');

// A fake run: records calls; `fail` names a command prefix ("git push") that answers status 1; `base` is the symbolic-ref answer;
// `shown` is what `git show origin/<base>:<role file>` prints (default: the original file); `remote` is what `git ls-remote` prints.
function fake({ fail = null, failStatus = 1, base = 'origin/trunk\n', original = FILE, shown = original, remote = '' } = {}) {
  const calls = [];
  const files = {};
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    const line = [cmd, ...args].join(' ');
    if (fail && line.includes(fail)) return { status: failStatus, stdout: '', stderr: 'boom' };
    if (line.startsWith('git show ')) return { status: 0, stdout: shown, stderr: '' };
    if (line.startsWith('git ls-remote')) return { status: 0, stdout: remote, stderr: '' };
    if (line.startsWith('git symbolic-ref')) return base === null ? { status: 1, stdout: '', stderr: '' } : { status: 0, stdout: base, stderr: '' };
    if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const dir = args[4];
      mkdirSync(join(dir, 'plugins', 'roles', 'agents'), { recursive: true });
      writeFileSync(join(dir, 'plugins', 'roles', 'agents', `${ROLE}.md`), original);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git' && args[0] === '-C' && args[2] === 'commit') {
      files.committed = readFileSync(join(args[1], 'plugins', 'roles', 'agents', `${ROLE}.md`), 'utf8');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'gh') return { status: 0, stdout: 'https://github.com/o/r/pull/7\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, files };
}
const go = (f, extra = {}) => proposeEffort({
  checkout: '/repo', role: ROLE, from: 'high', to: 'medium', reportFile: '/data/reports/2026-12-11T10-00-00Z.json', rows: ROWS, run: f.run, now: NOW, ...extra,
});

test('setEffort replaces only the frontmatter effort value', () => {
  const out = setEffort(FILE, 'low');
  assert.equal(out, FILE.replace('effort: high\ndisallowed', 'effort: low\ndisallowed'));
  assert.ok(out.includes('Body mentions effort: high'));
});

test('setEffort throws when the frontmatter has no effort line', () => {
  assert.throws(() => setEffort('---\nname: x\n---\neffort: high\n', 'low'), /effort/);
  assert.throws(() => setEffort('no frontmatter\neffort: high\n', 'low'), /effort/);
});

test('prBody names the report file, each row id and its numbers; null values read n/a', () => {
  const body = prBody({ reportFile: '/data/reports/r.json', rows: ROWS });
  assert.ok(body.includes('/data/reports/r.json'));
  for (const r of ROWS) assert.ok(body.includes(r.id));
  assert.ok(body.includes('pairs 42') && body.includes('0.050') && body.includes('[0.010, 0.140]'));
  assert.ok(body.includes('newDefect 0.020') && body.includes('0.1234'));
  const second = body.split('\n').find((l) => l.includes(ROWS[1].id));
  assert.ok(second.includes('worse n/a [n/a]') && second.includes('floor n/a'), second);
});

test('proposeEffort runs the calls in order with the exact arguments', () => {
  const f = fake();
  const res = go(f);
  const branch = `eval-slices/${ROLE}-effort-medium-20261211`;
  assert.deepEqual(res, { branch, url: 'https://github.com/o/r/pull/7' });
  const lines = f.calls.map((c) => [c.cmd, ...c.args]);
  const tmp = lines[4][5];
  assert.deepEqual(lines[0], ['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  assert.deepEqual(lines[1], ['git', 'fetch', 'origin', 'trunk']);
  assert.deepEqual(lines[2], ['git', 'show', `origin/trunk:plugins/roles/agents/${ROLE}.md`]);
  assert.deepEqual(lines[3], ['git', 'ls-remote', '--heads', 'origin', `eval-slices/${ROLE}-effort-medium-*`]);
  assert.deepEqual(lines[4], ['git', 'worktree', 'add', '-b', branch, tmp, 'origin/trunk']);
  assert.deepEqual(lines[5], ['git', '-C', tmp, 'commit', '-am', `perf(roles): ${ROLE} effort high -> medium`]);
  assert.deepEqual(lines[6], ['git', '-C', tmp, 'push', '-u', 'origin', branch]);
  assert.deepEqual(lines[7].slice(0, 4), ['gh', 'pr', 'create', '--draft']);
  assert.deepEqual(lines[7].slice(4, 12), ['--base', 'trunk', '--head', branch, '--title', `perf(roles): ${ROLE} effort high -> medium`, '--body', prBody({ reportFile: '/data/reports/2026-12-11T10-00-00Z.json', rows: ROWS })]);
  assert.deepEqual(lines[8], ['git', 'worktree', 'remove', '--force', tmp]);
  assert.deepEqual(lines[9], ['git', 'worktree', 'prune']);
  assert.equal(lines.length, 10);
  for (const i of [0, 1, 2, 3, 4, 8, 9]) assert.equal(f.calls[i].cwd, '/repo');
  assert.equal(existsSync(tmp), false);
});

test('the base falls back to main when origin/HEAD is not set', () => {
  const f = fake({ base: null });
  go(f);
  assert.deepEqual(f.calls[1].args, ['fetch', 'origin', 'main']);
  assert.deepEqual(f.calls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'add').args.slice(-1), ['origin/main']);
  assert.equal(f.calls.find((c) => c.cmd === 'gh').args[4], 'main');
});

test('the committed file differs from the original in the effort line only', () => {
  const f = fake();
  go(f);
  const a = FILE.split('\n');
  const b = f.files.committed.split('\n');
  assert.equal(a.length, b.length);
  const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
  assert.deepEqual(diff, [['effort: high', 'effort: medium']]);
});

const removeAndPrune = (f) => f.calls.filter((c) => c.args[0] === 'worktree' && (c.args[1] === 'remove' || c.args[1] === 'prune')).map((c) => c.args[1]);
const branchDeletes = (f) => f.calls.filter((c) => c.cmd === 'git' && c.args[0] === 'branch').map((c) => c.args);
const BRANCH = `eval-slices/${ROLE}-effort-medium-20261211`;

test('a failing push gives { error } with the step and exit status, removes the worktree and deletes the local branch, with no gh call', () => {
  const f = fake({ fail: ' push ', failStatus: 7 });
  const res = go(f);
  assert.equal(res.error, 'git push failed (exit 7)');
  assert.equal(f.calls.some((c) => c.cmd === 'gh'), false);
  assert.deepEqual(removeAndPrune(f), ['remove', 'prune']);
  assert.deepEqual(branchDeletes(f), [['branch', '-D', BRANCH]]);
  // the branch is deleted only after the worktree is gone
  const order = f.calls.map((c) => c.args.slice(0, 2).join(' '));
  assert.ok(order.indexOf('worktree remove') < order.indexOf('worktree prune') && order.indexOf('worktree prune') < order.indexOf('branch -D'));
});

test('a failing commit deletes the local branch too, and a pushed branch is kept when gh fails', () => {
  const commit = fake({ fail: ' commit ' });
  const res = go(commit);
  assert.equal(res.error, 'git commit failed (exit 1)');
  assert.deepEqual(branchDeletes(commit), [['branch', '-D', BRANCH]]);
  const gh = fake({ fail: 'gh pr create' });
  assert.equal(go(gh).error, 'gh pr create failed (exit 1)');
  assert.deepEqual(branchDeletes(gh), []);
  assert.deepEqual(removeAndPrune(gh), ['remove', 'prune']);
});

test('a role file without an effort line also deletes the local branch it created', () => {
  const f = fake({ original: '---\nname: x\n---\n', shown: FILE });
  const res = go(f);
  assert.ok(res.error && /effort/.test(res.error));
  assert.deepEqual(branchDeletes(f), [['branch', '-D', BRANCH]]);
});

test('a failing worktree add removes the worktree dir and never deletes a branch it did not create; every step error carries its exit status', () => {
  const f = fake({ fail: 'git worktree add' });
  assert.equal(go(f).error, 'git worktree add failed (exit 1)');
  assert.deepEqual(branchDeletes(f), []);
  assert.deepEqual(removeAndPrune(f), ['remove', 'prune']);
  for (const [fail, text] of [['git fetch', 'git fetch failed (exit 1)'], ['git show', 'git show failed (exit 1)'], ['git ls-remote', 'git ls-remote failed (exit 1)'], ['gh pr create', 'gh pr create failed (exit 1)']]) {
    const g = fake({ fail });
    assert.equal(go(g).error, text, fail);
    assert.equal(g.calls.some((c) => c.args[0] === 'worktree' && c.args[1] === 'add') && fail !== 'gh pr create', false, fail);
  }
});

test('a role file that already has the proposed effort at origin is skipped as already applied, before any branch or push', () => {
  const f = fake({ shown: FILE.replace('effort: high', 'effort: medium') });
  assert.deepEqual(go(f), { skipped: 'already applied' });
  assert.deepEqual(f.calls.map((c) => c.args[0]), ['symbolic-ref', 'fetch', 'show']);
});

test('a branch already on origin for the role, effort and any date is skipped as already proposed', () => {
  const f = fake({ remote: `abc123\trefs/heads/eval-slices/${ROLE}-effort-medium-20261201\n` });
  assert.deepEqual(go(f), { skipped: 'already proposed' });
  assert.equal(f.calls.some((c) => c.cmd === 'gh' || c.args[0] === 'worktree' || c.args.includes('push')), false);
  assert.deepEqual(f.calls.at(-1).args, ['ls-remote', '--heads', 'origin', `eval-slices/${ROLE}-effort-medium-*`]);
});

test('a role file without an effort line gives { error } and removes the worktree', () => {
  const f = fake({ original: '---\nname: x\n---\n', shown: FILE });
  const res = go(f);
  assert.ok(res.error && /effort/.test(res.error));
  assert.equal(f.calls.some((c) => c.cmd === 'gh'), false);
  assert.deepEqual(removeAndPrune(f), ['remove', 'prune']);
});

test('no call ever merges', () => {
  for (const fail of [null, ' push ', 'gh pr create']) {
    const f = fake({ fail });
    go(f);
    for (const c of f.calls) assert.equal([c.cmd, ...c.args].includes('merge'), false);
  }
});
