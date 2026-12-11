// Tests for lib/eval-slices-effort.mjs: the original effort of a dispatch, from the tasks activity record or the role file.
// The git and spawn calls are injected fakes; the checkout tests use a temp directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activityEffort, fileEffort, loadActivities, originalEffort, roleCheckout,
} from '../cli/lib/eval-slices-effort.mjs';

const ROLE = 'tdd-implementer';
const FILE = `plugins/roles/agents/${ROLE}.md`;
const SHA = 'a'.repeat(40);
const BEFORE = '2026-11-01T00:00:00Z';
const LOG_KEY = `log -1 --before=${BEFORE} --format=%H -- ${FILE}`;
const SHOW_KEY = `show ${SHA}:${FILE}`;
const ROLE_FILE = `---\nname: ${ROLE}\nmodel: sonnet\neffort: high\n---\nbody\n`;

// A fake git: a map from the joined args to stdout; an unknown call fails. Calls are recorded.
function fakeGit(map) {
  const calls = [];
  const git = (dir, args) => {
    calls.push({ dir, args });
    const key = args.join(' ');
    return key in map ? { status: 0, stdout: map[key] } : { status: 1, stdout: '' };
  };
  git.calls = calls;
  return git;
}

// Rows are written after the dispatch they describe (task-close and stack `done` record them when the task or phase closes).
// Two attempts of T1: dispatched 10-02 and 10-04; the rows land at 10-03 (first attempt) and 10-05 (second attempt).
const rows = [
  { role: ROLE, task_key: 'T1', at: '2026-10-01T00:00:00Z', effort: 'low' },
  { role: ROLE, task_key: 'T1', at: '2026-10-03T00:00:00Z', effort: 'medium' },
  { role: ROLE, task_key: 'T2', at: '2026-10-03T12:00:00Z', effort: 'max' },
  { role: 'spec-reviewer', task_key: 'T1', at: '2026-10-03T12:00:00Z', effort: 'xhigh' },
  { role: ROLE, task_key: 'T1', at: '2026-10-05T00:00:00Z', effort: 'xhigh' },
];

test('activityEffort uses a row recorded after the dispatch', () => {
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T2', at: '2026-10-02T00:00:00Z' }), 'max');
  assert.equal(activityEffort({ rows: rows.slice(0, 2), role: ROLE, task: 'T1', at: '2026-10-02T00:00:00Z' }), 'medium');
});

test('activityEffort of a retried attempt reads the row between its dispatch and the next dispatch of the same role and task', () => {
  const first = { rows, role: ROLE, task: 'T1', at: '2026-10-02T00:00:00Z', until: '2026-10-04T00:00:00Z' };
  assert.equal(activityEffort(first), 'medium');
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T1', at: '2026-10-04T00:00:00Z' }), 'xhigh');
  // with no later dispatch the latest row after the dispatch wins
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T1', at: '2026-10-02T00:00:00Z' }), 'xhigh');
  // a row stamped at the next dispatch's instant belongs to that dispatch
  const edge = [{ role: ROLE, task_key: 'T1', at: '2026-10-04T00:00:00Z', effort: 'high' }];
  assert.equal(activityEffort({ ...first, rows: edge }), null);
});

test('activityEffort ignores rows before the dispatch, other tasks, other roles and bad input', () => {
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T1', at: '2026-12-01T00:00:00Z' }), null);
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T3', at: '2026-09-01T00:00:00Z' }), null);
  assert.equal(activityEffort({ rows, role: 'nobody', task: 'T1', at: '2026-09-01T00:00:00Z' }), null);
  assert.equal(activityEffort({ rows: 'nope', role: ROLE, task: 'T1', at: '2026-09-01T00:00:00Z' }), null);
  assert.equal(activityEffort({ rows, role: ROLE, task: 'T1', at: 'garbage' }), null);
});

test('loadActivities runs triqual tasks activities and parses the JSON array', () => {
  const calls = [];
  const spawn = (bin, args) => { calls.push({ bin, args }); return { code: 0, stdout: JSON.stringify(rows) }; };
  assert.deepEqual(loadActivities('/p/plan.md', { spawn }), rows);
  assert.deepEqual(calls, [{ bin: 'triqual', args: ['tasks', 'activities', '--plan', '/p/plan.md', '--json'] }]);
});

test('loadActivities gives [] for a non-zero exit, a spawn error and non-array JSON', () => {
  assert.deepEqual(loadActivities('p', { spawn: () => ({ code: 1, stdout: JSON.stringify(rows) }) }), []);
  assert.deepEqual(loadActivities('p', { spawn: () => { throw new Error('ENOENT'); } }), []);
  assert.deepEqual(loadActivities('p', { spawn: () => ({ code: 0, stdout: '{"a":1}' }) }), []);
  assert.deepEqual(loadActivities('p', { spawn: () => ({ code: 0, stdout: 'not json' }) }), []);
});

test('fileEffort reads the effort of the role file at the last commit before the date', () => {
  const git = fakeGit({ [LOG_KEY]: `${SHA}\n`, [SHOW_KEY]: ROLE_FILE });
  assert.equal(fileEffort({ checkout: '/co', role: ROLE, before: BEFORE, git }), 'high');
  assert.equal(git.calls[0].dir, '/co');
});

test('fileEffort is null when git log prints nothing or the file has no effort line', () => {
  assert.equal(fileEffort({ checkout: '/co', role: ROLE, before: BEFORE, git: fakeGit({ [LOG_KEY]: '' }) }), null);
  const bare = fakeGit({ [LOG_KEY]: SHA, [SHOW_KEY]: '---\nname: x\n---\nbody effort: high\n' });
  assert.equal(fileEffort({ checkout: '/co', role: ROLE, before: BEFORE, git: bare }), null);
});

test('fileEffort refuses a role that is not a role name, without calling git', () => {
  const git = fakeGit({});
  assert.equal(fileEffort({ checkout: '/co', role: '../x', before: BEFORE, git }), null);
  assert.equal(git.calls.length, 0);
});

test('originalEffort: the activity row wins over the role file', () => {
  const git = fakeGit({ [LOG_KEY]: SHA, [SHOW_KEY]: ROLE_FILE });
  const spawn = () => ({ code: 0, stdout: JSON.stringify(rows) });
  const got = originalEffort({
    plan: '/p/plan.md', task: 'T1', dispatchedAt: '2026-10-02T00:00:00Z', until: '2026-10-04T00:00:00Z', role: ROLE, firstAt: BEFORE,
    checkout: '/co', spawn, git,
  });
  assert.deepEqual(got, { effort: 'medium', source: 'activity' });
  assert.equal(git.calls.length, 0);
});

test('originalEffort: with no rows the role file at the commit before firstAt gives the effort', () => {
  const git = fakeGit({ [LOG_KEY]: SHA, [SHOW_KEY]: ROLE_FILE });
  const spawn = () => ({ code: 1, stdout: '' });
  const got = originalEffort({
    plan: '/p/plan.md', task: 'T1', dispatchedAt: '2026-10-03T00:00:00Z', role: ROLE, firstAt: BEFORE,
    checkout: '/co', spawn, git,
  });
  assert.deepEqual(got, { effort: 'high', source: 'role-file' });
});

test('originalEffort: no plan skips the activities; nothing found is null', () => {
  let spawned = 0;
  const spawn = () => { spawned += 1; return { code: 0, stdout: '[]' }; };
  const git = fakeGit({ [LOG_KEY]: '' });
  const got = originalEffort({
    plan: null, task: 'T1', dispatchedAt: BEFORE, role: ROLE, firstAt: BEFORE, checkout: '/co', spawn, git,
  });
  assert.equal(got, null);
  assert.equal(spawned, 0);
});

test('roleCheckout is the git toplevel of here that holds plugins/roles/agents, else that of cwd', () => {
  const root = mkdtempSync(join(tmpdir(), 'effort-co-'));
  try {
    const withRoles = join(root, 'with');
    const without = join(root, 'without');
    mkdirSync(join(withRoles, 'plugins', 'roles', 'agents'), { recursive: true });
    mkdirSync(without, { recursive: true });
    const git = (dir, args) => {
      assert.deepEqual(args, ['rev-parse', '--show-toplevel']);
      return { status: 0, stdout: `${dir}\n` };
    };
    assert.equal(roleCheckout({ here: withRoles, cwd: without, git }), withRoles);
    assert.equal(roleCheckout({ here: without, cwd: withRoles, git }), withRoles);
    assert.equal(roleCheckout({ here: without, cwd: without, git }), null);
    assert.equal(roleCheckout({ here: withRoles, cwd: undefined, git: () => ({ status: 128, stdout: '' }) }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
