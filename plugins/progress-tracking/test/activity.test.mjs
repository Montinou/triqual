// `triqual tasks activity` and `activities`: one row per dispatch of a role, with the model and effort it ran under
// (store schema V3, lib/activity.mjs). Every CLI test runs in a temp repo with a temp HOME and its own database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVITIES, ActivityError, checkActivity, roleSettings } from '../lib/activity.mjs';
import { loadSqlite, openStore, repoKey } from '../lib/store.mjs';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
const TASKS = join(PLUGIN, 'cli', 'tasks.mjs');
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const NAME = '2026-10-11-example';
const PLAN = '# Example plan\n\n### Task 1: Alpha\n\n### Task 2: Beta\n';

await loadSqlite();

const cleanEnv = (home, extra = {}) => {
  const env = { ...process.env, HOME: home };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'TRIQUAL_REGISTRY_DIR', 'CM_REGISTRY_DIR', 'TRIQUAL_TRACKING_DB']) delete env[k];
  return { ...env, ...extra };
};

// A temp repo in store mode (or committed mode) with a HOME holding a fake roles plugin whose tdd-implementer pins
// sonnet at high effort.
function withRepo(mode, fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pt-activity-')));
  const repo = join(dir, 'repo');
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  for (const d of [repo, home]) mkdirSync(d);
  const dbEnv = { TRIQUAL_TRACKING_DB: join(dataDir, 'tracking.db') };
  const git = (...args) => execFileSync('git', [...ID, ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'README.md'), '# repo\n');
  git('add', 'README.md');
  git('commit', '-qm', 'initial');
  let plansDir;
  if (mode === 'store') {
    git('config', '--local', 'triqual.tracking', 'store');
    openStore({ home, env: dbEnv, create: true }).close();
    plansDir = join(dataDir, 'repos', repoKey(git('rev-parse', '--path-format=absolute', '--git-common-dir')), 'plans');
  } else {
    writeFileSync(join(repo, 'progress.md'), '# Progress\n');
    writeFileSync(join(repo, 'status.md'), '# Status\n\n**Last updated:** today\n');
    plansDir = join(repo, 'docs', 'plans');
  }
  mkdirSync(plansDir, { recursive: true });
  const rolesDir = join(dir, 'roles-plugin');
  mkdirSync(join(rolesDir, 'agents'), { recursive: true });
  writeFileSync(join(rolesDir, 'agents', 'tdd-implementer.md'), '---\nname: tdd-implementer\nmodel: sonnet\neffort: high\n---\nbody\n');
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'roles@triqual': [{ scope: 'user', installPath: rolesDir, lastUpdated: '2026-12-01T00:00:00Z' }] } }));
  const run = (args) => spawnSync(process.execPath, [TASKS, ...args], { cwd: repo, env: cleanEnv(home, dbEnv), encoding: 'utf8' });
  try {
    const planFile = join(plansDir, `${NAME}.md`);
    writeFileSync(planFile, PLAN);
    const init = run(['init', planFile]);
    assert.equal(init.status, 0, init.stderr);
    return fn({ home, dbEnv, run, rolesDir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GOOD = { unit: 'T1', activity: 'implement', role: 'tdd-implementer', model: 'sonnet', effort: 'high' };

test('checkActivity accepts a dispatch and strips the roles: prefix', () => {
  assert.deepEqual(checkActivity({ ...GOOD, role: 'roles:tdd-implementer', round: '2', arm: 'exp-1/b' }),
    { ...GOOD, round: 2, arm: 'exp-1/b' });
  assert.deepEqual(checkActivity({ ...GOOD, unit: 'plan', activity: 'plan', role: 'planner' }).round, null);
});

test('checkActivity names the bad field and never echoes its value', () => {
  const bad = [
    [{ unit: 'T' }, /unit/], [{ unit: 'X3' }, /unit/], [{ activity: 'dance' }, /--activity/], [{ role: 'Tdd Implementer' }, /--role/],
    [{ round: '0' }, /--round/], [{ model: 'bad model' }, /--model/], [{ effort: 'extreme' }, /--effort/], [{ arm: 'nope' }, /--arm/],
  ];
  for (const [patch, pattern] of bad) {
    assert.throws(() => checkActivity({ ...GOOD, ...patch }), (err) => err instanceof ActivityError && pattern.test(err.message));
  }
  assert.throws(() => checkActivity({ ...GOOD, model: 'secret value!' }), (err) => !err.message.includes('secret value'));
  assert.ok(ACTIVITIES.includes('implement') && ACTIVITIES.includes('seams-review'));
});

test('roleSettings reads model and effort from the newest installed roles plugin, else null', () => withRepo('store', ({ home }) => {
  assert.deepEqual(roleSettings(home, 'roles:tdd-implementer'), { model: 'sonnet', effort: 'high' });
  assert.equal(roleSettings(home, 'no-such-role'), null);
  assert.equal(roleSettings(join(home, 'nowhere'), 'tdd-implementer'), null);
  assert.equal(roleSettings(home, '../etc'), null);
}));

test('activity records a dispatch with the role\'s own model and effort, and activities lists it', () => withRepo('store', ({ run, home, dbEnv }) => {
  const rec = run(['activity', 'T1', '--activity', 'implement', '--role', 'roles:tdd-implementer', '--plan', NAME]);
  assert.equal(rec.status, 0, rec.stderr);
  assert.match(rec.stdout, /^activity 1: T1 implement tdd-implementer sonnet\/high$/m);
  const arm = run(['activity', 'T1', '--activity', 'fix', '--role', 'review-fixer', '--round', '2', '--model', 'opus', '--effort', 'xhigh', '--arm', 'exp/a']);
  assert.equal(arm.status, 0, arm.stderr);
  const text = run(['activities']);
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], / T1 implement tdd-implementer sonnet\/high$/);
  assert.match(lines[1], / T1 fix r2 review-fixer opus\/xhigh \[exp\/a\]$/);
  const rows = JSON.parse(run(['activities', '--json']).stdout);
  assert.equal(rows.length, 2);
  assert.deepEqual(Object.keys(rows[1]).sort(), ['activity', 'arm', 'at', 'effort', 'id', 'model', 'role', 'round', 'task_key']);
  const store = openStore({ home, env: dbEnv });
  try {
    assert.equal(store.get('SELECT COUNT(*) AS n FROM task_activity').n, 2);
    assert.ok(store.rows(store.get('SELECT id FROM repos').id).some((r) => r.table === 'task_activity'), 'rows() exports task_activity');
  } finally { store.close(); }
}));

test('activity refuses what it cannot record, exit 2, and records nothing', () => withRepo('store', ({ run }) => {
  const cases = [
    [['activity', 'T9', '--activity', 'implement', '--role', 'tdd-implementer'], /T9 is not a task/],
    [['activity', 'T1', '--activity', 'implement', '--role', 'tdd-implementer', '--model', 'sonnet'], /--model and --effort go together/],
    [['activity', 'T1', '--activity', 'implement', '--role', 'ghost'], /no model and effort for ghost/],
    [['activity', 'T1', '--activity', 'dance', '--role', 'tdd-implementer'], /--activity is one of/],
    [['activity', 'T1', '--role', 'tdd-implementer'], /--activity is required/],
  ];
  for (const [args, pattern] of cases) {
    const r = run(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, pattern);
  }
  assert.equal(run(['activities']).stdout, '');
}));

test('outside store mode activity is refused, not skipped', () => withRepo('committed', ({ run }) => {
  const r = run(['activity', 'T1', '--activity', 'implement', '--role', 'tdd-implementer', '--model', 'sonnet', '--effort', 'high']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /store mode only/);
}));

test('the rows survive an export and a rebuild from it, and a replace of the repository clears them', () => withRepo('store', ({ run, home, dbEnv }) => {
  assert.equal(run(['activity', 'T2', '--activity', 'safety-review', '--role', 'safety-reviewer', '--model', 'sonnet', '--effort', 'medium']).status, 0);
  const store = openStore({ home, env: dbEnv });
  try {
    const repoId = store.get('SELECT id FROM repos').id;
    const rows = store.rows(repoId);
    store.replaceRows(repoId, () => {});
    assert.equal(store.get('SELECT COUNT(*) AS n FROM task_activity').n, 0, 'replaceRows clears the activity of the repository');
    assert.equal(rows.filter((r) => r.table === 'task_activity').length, 1);
  } finally { store.close(); }
}));
