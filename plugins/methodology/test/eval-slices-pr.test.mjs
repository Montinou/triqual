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

// A fake run: records calls; `fail` names a command prefix ("git push") that answers status 1; `base` is the symbolic-ref answer.
function fake({ fail = null, base = 'origin/trunk\n', original = FILE } = {}) {
  const calls = [];
  const files = {};
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    const line = [cmd, ...args].join(' ');
    if (fail && line.startsWith(fail)) return { status: 1, stdout: '', stderr: 'boom' };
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
  const tmp = lines[1][5];
  assert.deepEqual(lines[0], ['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  assert.deepEqual(lines[1], ['git', 'worktree', 'add', '-b', branch, tmp, 'origin/trunk']);
  assert.deepEqual(lines[2], ['git', '-C', tmp, 'commit', '-am', `perf(roles): ${ROLE} effort high -> medium`]);
  assert.deepEqual(lines[3], ['git', '-C', tmp, 'push', '-u', 'origin', branch]);
  assert.deepEqual(lines[4].slice(0, 4), ['gh', 'pr', 'create', '--draft']);
  assert.deepEqual(lines[4].slice(4, 12), ['--base', 'trunk', '--head', branch, '--title', `perf(roles): ${ROLE} effort high -> medium`, '--body', prBody({ reportFile: '/data/reports/2026-12-11T10-00-00Z.json', rows: ROWS })]);
  assert.deepEqual(lines[5], ['git', 'worktree', 'remove', '--force', tmp]);
  assert.equal(lines.length, 6);
  assert.equal(f.calls[0].cwd, '/repo');
  assert.equal(f.calls[1].cwd, '/repo');
  assert.equal(f.calls[5].cwd, '/repo');
  assert.equal(existsSync(tmp), false);
});

test('the base falls back to main when origin/HEAD is not set', () => {
  const f = fake({ base: null });
  go(f);
  assert.deepEqual(f.calls[1].args.slice(-1), ['origin/main']);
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

test('a failing push gives { error } and the worktree is still removed, with no gh call', () => {
  const f = fake();
  const run = (cmd, args, o) => (args.includes('push') ? { status: 1, stdout: '', stderr: 'denied' } : f.run(cmd, args, o));
  const res = go({ run });
  assert.ok(res.error && /push/.test(res.error));
  assert.equal(f.calls.some((c) => c.cmd === 'gh'), false);
  assert.deepEqual(f.calls.at(-1).args.slice(0, 3), ['worktree', 'remove', '--force']);
});

test('a failing gh and a failing worktree add also give { error } and remove the worktree', () => {
  for (const fail of ['gh pr create', 'git worktree add']) {
    const f = fake({ fail });
    const res = go(f);
    assert.ok(res.error, fail);
    assert.deepEqual([f.calls.at(-1).cmd, ...f.calls.at(-1).args.slice(0, 3)], ['git', 'worktree', 'remove', '--force'], fail);
  }
});

test('a role file without an effort line gives { error } and removes the worktree', () => {
  const f = fake({ original: '---\nname: x\n---\n' });
  const res = go(f);
  assert.ok(res.error && /effort/.test(res.error));
  assert.equal(f.calls.some((c) => c.cmd === 'gh'), false);
  assert.equal(f.calls.at(-1).args[1], 'remove');
});

test('no call ever merges', () => {
  for (const fail of [null, 'git push', 'gh pr create']) {
    const f = fake({ fail });
    go(f);
    for (const c of f.calls) assert.equal([c.cmd, ...c.args].includes('merge'), false);
  }
});
