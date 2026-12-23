// Per-role model and effort settings (spec U10): the config entries, and what applying them writes to the installed roles
// plugin and the Codex agent files. Every path is under a temporary HOME.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rs from '../cli/lib/role-settings.mjs';
import * as harnessSync from '../cli/lib/harness-sync.mjs';
import { doctor } from '../cli/doctor.mjs';
import { BRAND } from '../cli/lib/brand.mjs';

const ROLES_PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'roles');
const ROLES_ID = `roles@${BRAND.marketplace}`;
const NOW = new Date(2026, 11, 23, 10, 0, 0);

const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const configFile = (home) => join(home, '.config', 'triqual', 'config.json');
const setConfig = (home, config) => write(configFile(home), typeof config === 'string' ? config : JSON.stringify(config));
const readConfig = (home) => JSON.parse(readFileSync(configFile(home), 'utf8'));

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'role-settings-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('with no config there are no settings and no problems, and valid entries are read per harness', (t) => {
  const home = tempHome(t);
  assert.deepEqual(rs.readRoleSettings(home), { claude: {}, codex: {}, problems: [] });
  const roles = {
    claude: { hunter: { effort: 'max' }, planner: { model: 'claude-opus-5-6' }, 'spec-reviewer': { model: 'fable', effort: 'xhigh' } },
    codex: { hunter: { model: 'gpt-6.1-terra', effort: 'xhigh' } },
  };
  setConfig(home, { keepSuperseded: true, roles });
  assert.deepEqual(rs.readRoleSettings(home), { ...roles, problems: [] });
});

test('an invalid value is dropped and named, and the other value of its entry is kept', (t) => {
  const home = tempHome(t);
  setConfig(home, {
    roles: {
      claude: { 'tdd-implementer': { model: 'opus\ntools: Bash', effort: 'low' }, hunter: { effort: 'turbo' }, planner: 'opus' },
      codex: { hunter: { effort: 'max' }, planner: { model: 'sonnet' }, 'brief-writer': { model: 'claude-opus-5-6' } },
      grok: {},
    },
  });
  const { claude, codex, problems } = rs.readRoleSettings(home);
  assert.deepEqual(claude, { 'tdd-implementer': { effort: 'low' } });
  assert.deepEqual(codex, {});
  assert.equal(problems.length, 7, problems.join('\n'));
  for (const re of [
    /roles\.claude\.tdd-implementer.*"opus\\ntools: Bash"/, /roles\.claude\.hunter.*"turbo"/, /roles\.claude\.planner/,
    /roles\.codex\.hunter.*"max"/, /roles\.codex\.planner.*"sonnet"/, /roles\.codex\.brief-writer.*"claude-opus-5-6"/,
    /roles\.grok/,
  ]) assert.ok(problems.some((p) => re.test(p)), `no problem matching ${re}:\n${problems.join('\n')}`);
  for (const p of problems) assert.ok(!p.includes('\n'), `not one line: ${p}`);
});

test('an unreadable config or a roles key that is not an object is a problem, never a throw', (t) => {
  const home = tempHome(t);
  for (const [config, re] of [['{ nope', /not valid JSON/], ['[]', /not a JSON object/], [{ roles: [1] }, /roles/]]) {
    setConfig(home, config);
    const { claude, codex, problems } = rs.readRoleSettings(home);
    assert.deepEqual([claude, codex], [{}, {}]);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], re);
  }
});

test('settingError checks the harness, the role, the model and the effort', () => {
  const roles = ['hunter', 'planner'];
  const error = (over) => rs.settingError({ harness: 'claude', role: 'hunter', roles, ...over });
  for (const model of ['sonnet', 'opus', 'haiku', 'fable', 'claude-haiku-5-5']) assert.equal(error({ model }), null, model);
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(error({ effort }), null, effort);
  for (const model of ['gpt-6-luna', 'claude-', 'Opus', 'opus ', 'claude-x\n', '', 1]) {
    assert.match(error({ model }), /model/, JSON.stringify(model));
  }
  assert.match(error({ effort: 'loud' }), /effort/);
  assert.match(error({ harness: 'codex', effort: 'max' }), /effort/);
  for (const model of ['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-5-6', '-x', 'a b']) {
    assert.match(error({ harness: 'codex', model }), /model/, model);
  }
  assert.equal(error({ harness: 'codex', model: 'gpt-6.1-terra', effort: 'xhigh' }), null);
  assert.match(error({ harness: 'grok' }), /harness/);
  assert.match(error({ role: 'nobody' }), /role/);
  // Without the shipped names (roles not installed yet) only the shape of the name is checked.
  assert.equal(rs.settingError({ harness: 'claude', role: 'nobody', model: 'opus' }), null);
  assert.match(rs.settingError({ harness: 'claude', role: '../x', model: 'opus' }), /role/);
});

test('saveRoleSetting merges one entry and keeps every other config key', async (t) => {
  const home = tempHome(t);
  setConfig(home, { keepSuperseded: true, harnesses: { codex: { enabled: true } }, roles: { codex: { hunter: { effort: 'low' } } } });
  await rs.saveRoleSetting(home, 'claude', 'hunter', { model: 'opus' });
  await rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' });
  await rs.saveRoleSetting(home, 'claude', 'planner', { effort: 'high' });
  assert.deepEqual(readConfig(home), {
    keepSuperseded: true,
    harnesses: { codex: { enabled: true } },
    roles: {
      codex: { hunter: { effort: 'low' } },
      claude: { hunter: { model: 'opus', effort: 'low' }, planner: { effort: 'high' } },
    },
  });
});

test('dropRoleSetting removes one role, or with null the whole harness', async (t) => {
  const home = tempHome(t);
  await rs.dropRoleSetting(home, 'claude', null);
  assert.equal(existsSync(configFile(home)), false, 'nothing to drop writes no file');
  const codex = { hunter: { effort: 'low' } };
  setConfig(home, { keepSuperseded: true, roles: { claude: { hunter: { effort: 'low' }, planner: { effort: 'low' } }, codex } });
  await rs.dropRoleSetting(home, 'claude', 'hunter');
  assert.deepEqual(readConfig(home), { keepSuperseded: true, roles: { claude: { planner: { effort: 'low' } }, codex } });
  await rs.dropRoleSetting(home, 'claude', null);
  assert.deepEqual(readConfig(home), { keepSuperseded: true, roles: { codex } });
});

test('saving waits for the config lock, and a config that is not JSON is left as it is', async (t) => {
  const home = tempHome(t);
  setConfig(home, '{ nope');
  await assert.rejects(rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' }), /not valid JSON/);
  await assert.rejects(rs.dropRoleSetting(home, 'claude', null), /not valid JSON/);
  assert.equal(readFileSync(configFile(home), 'utf8'), '{ nope');
  setConfig(home, {});
  mkdirSync(`${configFile(home)}.lock`);
  await assert.rejects(rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' }), /locked/);
  assert.deepEqual(readConfig(home), {});
});

// ---- the installed Claude copy ----

const copyRoles = (to) => {
  cpSync(join(ROLES_PLUGIN, 'agents'), join(to, 'agents'), { recursive: true });
  cpSync(join(ROLES_PLUGIN, 'role-defaults.json'), join(to, 'role-defaults.json'));
};

const install = (home, entries) => write(join(home, '.claude', 'plugins', 'installed_plugins.json'),
  JSON.stringify({ version: 2, plugins: { [ROLES_ID]: entries } }));

// A temp home whose user-scope roles install is a copy of plugins/roles at `at` (default: in the Claude plugin cache).
function withRoles(t, at) {
  const home = tempHome(t);
  const installPath = at?.(home) ?? join(home, '.claude', 'plugins', 'cache', BRAND.marketplace, 'roles', '0.12.0');
  copyRoles(installPath);
  install(home, [{ scope: 'user', installPath, version: '0.12.0' }]);
  return { home, installPath, agents: join(installPath, 'agents'), args: { home, cwd: home, now: NOW } };
}

const readAll = (dir) => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const SHIPPED = readAll(join(ROLES_PLUGIN, 'agents'));

test('rolesInstall gives the copy that applies to the cwd and its version, and shippedDefaults its defaults', (t) => {
  const { home, installPath } = withRoles(t);
  assert.deepEqual(rs.rolesInstall(home, home), { path: installPath, version: '0.12.0' });
  const project = join(home, 'project');
  const local = join(home, '.claude', 'plugins', 'cache', BRAND.marketplace, 'roles', '0.13.0');
  install(home, [
    { scope: 'user', installPath, version: '0.12.0' },
    { scope: 'project', projectPath: project, installPath: local, version: '0.13.0' },
  ]);
  assert.deepEqual(rs.rolesInstall(home, project), { path: local, version: '0.13.0' });
  assert.equal(rs.rolesInstall(tempHome(t), home), null);
  assert.deepEqual(rs.shippedDefaults(installPath).hunter, { model: 'claude-haiku-5-5', effort: 'medium' });
  assert.equal(rs.shippedDefaults(local), null);
});

test('only the named frontmatter line changes', () => {
  const text = '---\nname: a\nmodel: sonnet\neffort: high\n---\neffort: body\n';
  assert.equal(
    rs.rewriteRoleText(text, { model: 'sonnet', effort: 'xhigh' }),
    '---\nname: a\nmodel: sonnet\neffort: xhigh\n---\neffort: body\n',
  );
  assert.equal(rs.rewriteRoleText(text, { model: 'opus' }), text.replace('model: sonnet', 'model: opus'));
  assert.equal(rs.rewriteRoleText('model: sonnet\n', { model: 'opus' }), 'model: sonnet\n', 'no frontmatter, no change');
});

test('CRLF line endings are kept', () => {
  const crlf = '---\r\nname: a\r\nmodel: sonnet\r\neffort: high\r\n---\r\nbody\r\n';
  const out = rs.rewriteRoleText(crlf, { model: 'opus', effort: 'low' });
  assert.ok(!/[^\r]\n/.test(out), JSON.stringify(out));
  assert.equal(out, '---\r\nname: a\r\nmodel: opus\r\neffort: low\r\n---\r\nbody\r\n');
});

test('apply changes only the set lines, after a backup', async (t) => {
  const { home, agents, args } = withRoles(t);
  assert.deepEqual(rs.pendingClaudeRoles(args), []);
  await rs.saveRoleSetting(home, 'claude', 'tdd-implementer', { effort: 'xhigh' });
  assert.deepEqual(rs.pendingClaudeRoles(args), ['tdd-implementer']);
  const r = rs.applyClaudeRoles(args);
  assert.equal(r.status, 'done', r.detail);
  assert.match(r.detail, /tdd-implementer/);
  assert.equal(r.path, dirname(agents));
  const changed = SHIPPED['tdd-implementer.md'].replace('\neffort: high\n', '\neffort: xhigh\n');
  assert.notEqual(changed, SHIPPED['tdd-implementer.md']);
  assert.deepEqual(readAll(agents), { ...SHIPPED, 'tdd-implementer.md': changed });
  const backups = join(home, '.claude', 'backups');
  const [run] = readdirSync(backups);
  assert.equal(readFileSync(join(backups, run, 'roles', 'tdd-implementer.md'), 'utf8'), SHIPPED['tdd-implementer.md']);
  assert.deepEqual(rs.pendingClaudeRoles(args), []);
});

test('a second apply changes nothing, and dropping the setting restores the shipped bytes', async (t) => {
  const { home, agents, args } = withRoles(t);
  assert.equal(rs.applyClaudeRoles(args).status, 'already', 'with no setting the shipped files are current');
  await rs.saveRoleSetting(home, 'claude', 'hunter', { model: 'opus', effort: 'low' });
  assert.equal(rs.applyClaudeRoles(args).status, 'done');
  const set = readAll(agents);
  assert.equal(rs.applyClaudeRoles(args).status, 'already');
  assert.deepEqual(readAll(agents), set);
  await rs.dropRoleSetting(home, 'claude', 'hunter');
  assert.deepEqual(rs.pendingClaudeRoles(args), ['hunter']);
  assert.equal(rs.applyClaudeRoles(args).status, 'done');
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('a model with a newline or an unknown level is a problem and reaches no file', (t) => {
  const { home, agents, args } = withRoles(t);
  setConfig(home, { roles: { claude: { hunter: { model: 'opus\ntools: Bash' }, planner: { effort: 'turbo' } } } });
  assert.equal(rs.readRoleSettings(home).problems.length, 2);
  assert.equal(rs.applyClaudeRoles(args).status, 'already');
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('with a config that cannot be read, applied settings are left in place and apply fails', async (t) => {
  const { home, agents, args } = withRoles(t);
  await rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' });
  rs.applyClaudeRoles(args);
  const applied = readAll(agents);
  setConfig(home, '{ nope');
  const r = rs.applyClaudeRoles(args);
  assert.equal(r.status, 'failed');
  assert.match(r.detail, /not valid JSON/);
  assert.deepEqual(readAll(agents), applied);
  assert.deepEqual(rs.pendingClaudeRoles(args), []);
});

test('a roles copy outside the plugin cache is left alone and says so', async (t) => {
  const { home, agents, args } = withRoles(t, (h) => join(h, 'checkout', 'plugins', 'roles'));
  await rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' });
  const r = rs.applyClaudeRoles(args);
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /plugin cache/);
  assert.deepEqual(rs.pendingClaudeRoles(args), []);
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('a cached copy that links out of the plugin cache is left alone too', async (t) => {
  for (const link of ['', 'agents', join('agents', 'hunter.md')]) {
    const { home, installPath, args } = withRoles(t);
    const checkout = join(home, 'checkout');
    copyRoles(checkout);
    rmSync(join(installPath, link), { recursive: true });
    symlinkSync(join(checkout, link), join(installPath, link));
    await rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' });
    const r = rs.applyClaudeRoles(args);
    assert.equal(r.status, 'skipped', `${link || 'the install'}: ${r.detail}`);
    assert.match(r.detail, /plugin cache/);
    assert.deepEqual(rs.pendingClaudeRoles(args), []);
    assert.deepEqual(readAll(join(checkout, 'agents')), SHIPPED);
  }
});

test('an install without role-defaults.json, or none at all, is skipped', (t) => {
  const { installPath, agents, args } = withRoles(t);
  rmSync(join(installPath, 'role-defaults.json'));
  const r = rs.applyClaudeRoles(args);
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /role-defaults\.json/);
  assert.deepEqual(rs.pendingClaudeRoles(args), []);
  assert.deepEqual(readAll(agents), SHIPPED);
  const bare = tempHome(t);
  assert.deepEqual(rs.applyClaudeRoles({ home: bare, cwd: bare, now: NOW }),
    { status: 'skipped', detail: 'roles is not installed', path: null });
});

test('a write that fails gives failed', async (t) => {
  const { home, agents, args } = withRoles(t);
  await rs.saveRoleSetting(home, 'claude', 'hunter', { effort: 'low' });
  write(join(home, '.claude', 'backups'), 'a file where the backup directory goes');
  const r = rs.applyClaudeRoles(args);
  assert.equal(r.status, 'failed', r.detail);
  assert.deepEqual(readAll(agents), SHIPPED);
});

// ---- Codex: the generated agent files ----

// withRoles, plus an enabled methodology install and a Codex directory.
function withCodex(t) {
  const made = withRoles(t);
  const { home, installPath } = made;
  const methodology = join(home, '.claude', 'plugins', 'cache', BRAND.marketplace, 'methodology', '1.0.0');
  write(join(methodology, 'skills', 'one', 'SKILL.md'), '---\nname: one\n---\n');
  const methodologyId = `methodology@${BRAND.marketplace}`;
  write(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      [ROLES_ID]: [{ scope: 'user', installPath, version: '0.12.0' }],
      [methodologyId]: [{ scope: 'user', installPath: methodology, version: '1.0.0' }],
    },
  }));
  write(join(home, '.claude', 'settings.json'),
    JSON.stringify({ enabledPlugins: { [ROLES_ID]: true, [methodologyId]: true } }));
  mkdirSync(join(home, '.codex'), { recursive: true });
  const agent = (name) => readFileSync(join(home, '.codex', 'agents', `${name}.toml`), 'utf8');
  return { ...made, agent };
}

const SETTING = { roles: { codex: { hunter: { model: 'gpt-6.3-astra', effort: 'high' } } } };
const SET_LINES = /model = "gpt-6\.3-astra"\nmodel_reasoning_effort = "high"/;

test('applyCodexRoleAgents writes the agent files with the settings, and dropping one restores the routing', async (t) => {
  const { home, agent } = withCodex(t);
  setConfig(home, SETTING);
  const r = await harnessSync.applyCodexRoleAgents({ home, now: NOW });
  assert.deepEqual(Object.keys(r), ['status', 'detail']);
  assert.equal(r.status, 'done', r.detail);
  assert.match(agent('hunter'), SET_LINES);
  assert.match(agent('planner'), /model = "gpt-6\.3-astra"\nmodel_reasoning_effort = "medium"/);
  assert.equal((await harnessSync.applyCodexRoleAgents({ home, now: NOW })).status, 'already');
  await rs.dropRoleSetting(home, 'codex', null);
  assert.equal((await harnessSync.applyCodexRoleAgents({ home, now: NOW })).status, 'done');
  assert.match(agent('hunter'), /model = "gpt-6-luna"\nmodel_reasoning_effort = "medium"/);
});

test('applyCodexRoleAgents fails, writing nothing, while the manifest is locked', async (t) => {
  const { home } = withCodex(t);
  mkdirSync(join(home, '.config', 'triqual', 'harnesses.json.lock'), { recursive: true });
  const r = await harnessSync.applyCodexRoleAgents({ home, now: NOW, lockWaitMs: 50 });
  assert.equal(r.status, 'failed');
  assert.match(r.detail, /locked/);
  assert.equal(existsSync(join(home, '.codex', 'agents')), false);
});

test('the session refresh writes the Codex agents with the settings', async (t) => {
  const { home, agent } = withCodex(t);
  setConfig(home, SETTING);
  await harnessSync.refreshHarness({ home, id: 'codex' });
  assert.match(agent('hunter'), SET_LINES);
});

test('doctor compares the Codex agents with what the settings give', async (t) => {
  const { home } = withCodex(t);
  const run = async () => ({ code: 0, stdout: '[]', stderr: '' });
  const stale = async () => {
    const { failures } = await doctor({ home, cwd: home, run, env: { PATH: join(home, 'no-bin') } });
    return failures.filter((line) => line.startsWith('Codex role agents'));
  };
  const config = { harnesses: { codex: { enabled: true } } };
  setConfig(home, config);
  await harnessSync.applyCodexRoleAgents({ home, now: NOW });
  assert.deepEqual(await stale(), []);
  setConfig(home, { ...config, ...SETTING });
  assert.match((await stale()).join('\n'), /\(hunter\)/);
  await harnessSync.applyCodexRoleAgents({ home, now: NOW });
  assert.deepEqual(await stale(), []);
});
