// `triqual roles` (spec U10): list, set and reset the per-role model and effort of this machine. Every path is under a
// temporary HOME; the installed roles plugin is a copy of plugins/roles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, setRoles } from '../cli/roles.mjs';
import { BRAND } from '../cli/lib/brand.mjs';

const ROLES_PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'roles');
const ROLES_ID = `roles@${BRAND.marketplace}`;
const NOW = new Date(2026, 11, 23, 10, 0, 0);

const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const configFile = (home) => join(home, '.config', 'triqual', 'config.json');
const readConfig = (home) => JSON.parse(readFileSync(configFile(home), 'utf8'));
const readAll = (dir) => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const SHIPPED = readAll(join(ROLES_PLUGIN, 'agents'));

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'roles-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// A temp home whose user-scope roles install is a copy of plugins/roles at `at` (default: in the Claude plugin cache),
// and `run`, which calls the command in it.
function withRoles(t, at) {
  const home = tempHome(t);
  const installPath = at?.(home) ?? join(home, '.claude', 'plugins', 'cache', BRAND.marketplace, 'roles', '0.12.0');
  cpSync(join(ROLES_PLUGIN, 'agents'), join(installPath, 'agents'), { recursive: true });
  cpSync(join(ROLES_PLUGIN, 'role-defaults.json'), join(installPath, 'role-defaults.json'));
  write(join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { [ROLES_ID]: [{ scope: 'user', installPath, version: '0.12.0' }] } }));
  return { home, installPath, agents: join(installPath, 'agents'), run: runner(home) };
}

const runner = (home) => async (argv) => {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: { HOME: home }, cwd: home, now: NOW,
    stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err };
};

test('set changes only that line of that file and roles shows yours', async (t) => {
  const { agents, run } = withRoles(t);
  const set = await run(['set', 'tdd-implementer', '--effort', 'xhigh']);
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /next session or after \/reload-plugins/);
  assert.deepEqual(readAll(agents), {
    ...SHIPPED, 'tdd-implementer.md': SHIPPED['tdd-implementer.md'].replace(/^effort: high$/m, 'effort: xhigh'),
  });
  const list = await run([]);
  assert.equal(list.code, 0, list.err);
  assert.equal(list.err, '');
  assert.match(list.out, /^tdd-implementer\s+sonnet\s+default\s+xhigh\s+yours$/m);
  assert.match(list.out, /^hunter\s+claude-haiku-5-5\s+default\s+medium\s+default$/m);
  assert.equal(list.out.trimEnd().split('\n').length, 10);
});

test('set prints the path of the copy it changed', async (t) => {
  const { home, installPath, run } = withRoles(t);
  const { out, err } = await run(['set', 'tdd-implementer', '--model', 'opus', '--effort', 'low']);
  assert.ok(out.includes(join(installPath, 'agents', 'tdd-implementer.md')), out + err);
  assert.deepEqual(readConfig(home).roles, { claude: { 'tdd-implementer': { model: 'opus', effort: 'low' } } });
});

test('reset <role> and reset --all restore the shipped bytes', async (t) => {
  const { home, installPath, agents, run } = withRoles(t);
  await run(['set', 'hunter', '--effort', 'low']);
  await run(['set', 'planner', '--model', 'sonnet']);
  const one = await run(['reset', 'hunter']);
  assert.equal(one.code, 0, one.err);
  assert.ok(one.out.includes(join(installPath, 'agents', 'hunter.md')), one.out);
  assert.match(one.out, /next session or after \/reload-plugins/);
  assert.equal(readAll(agents)['hunter.md'], SHIPPED['hunter.md']);
  assert.notEqual(readAll(agents)['planner.md'], SHIPPED['planner.md'], 'the other setting stays');
  assert.deepEqual(readConfig(home).roles, { claude: { planner: { model: 'sonnet' } } });
  const all = await run(['reset', '--all']);
  assert.equal(all.code, 0, all.err);
  assert.deepEqual(readAll(agents), SHIPPED);
  assert.deepEqual(readConfig(home).roles, {});
  const again = await run(['reset', '--all']);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /10 roles current/);
  assert.doesNotMatch(again.out, /reload-plugins|wrote/);
});

test('a copy outside the Claude plugin cache is left alone, and the command says so', async (t) => {
  const { home, agents, run } = withRoles(t, (h) => join(h, 'checkout', 'plugins', 'roles'));
  const { code, out, err } = await run(['set', 'hunter', '--effort', 'low']);
  assert.equal(code, 0, err);
  assert.match(out, /not under the Claude plugin cache: left alone/);
  assert.doesNotMatch(out, /reload-plugins|wrote/);
  assert.deepEqual(readAll(agents), SHIPPED);
  assert.deepEqual(readConfig(home).roles, { claude: { hunter: { effort: 'low' } } });
});

test('a role file that cannot be written is exit 1', async (t) => {
  const { agents, run } = withRoles(t);
  rmSync(join(agents, 'planner.md'));
  const { code, err } = await run(['set', 'hunter', '--effort', 'low']);
  assert.equal(code, 1);
  assert.match(err, /planner\.md/);
});

test('an unknown role, level or model exits 2 and writes nothing', async (t) => {
  const { home, agents, run } = withRoles(t);
  for (const [argv, message] of [
    [['set', 'nobody', '--effort', 'low'], /unknown role "nobody": use one of .*tdd-implementer/],
    [['set', 'hunter', '--effort', 'turbo'], /unknown claude effort "turbo"/],
    [['set', 'hunter', '--model', 'gpt-6-luna'], /unknown claude model/],
    [['set', 'hunter', '--model', 'opus\ntools: Bash'], /unknown claude model "opus\\ntools: Bash"/],
    [['set', 'hunter', '--harness', 'codex', '--effort', 'max'], /unknown codex effort "max"/],
    [['set', 'hunter', '--harness', 'codex', '--model', 'opus'], /unknown codex model "opus"/],
    [['set', 'hunter', '--harness', 'grok', '--effort', 'low'], /unknown harness "grok"/],
    [['--harness', 'grok'], /unknown harness "grok"/],
    [['reset', 'nobody'], /unknown role "nobody"/],
    [['reset', '--all', '--harness', 'grok'], /unknown harness "grok"/],
    [['set', 'hunter'], /set needs --model or --effort/],
    [['set', '--effort', 'low'], /set takes one role/],
    [['set', 'hunter', 'planner', '--effort', 'low'], /set takes one role/],
    [['set', 'hunter', '--effort'], /--effort needs a value/],
    [['set', 'hunter', '--effort', '--harness', 'codex'], /--effort needs a value/],
    [['reset'], /reset takes one role or --all/],
    [['reset', 'hunter', '--all'], /reset takes one role or --all/],
    [['reset', 'hunter', '--effort', 'low'], /--effort is only for set/],
    [['--model', 'opus'], /--model is only for set/],
    [['--all'], /unknown argument --all/],
    [['wat'], /unknown argument wat/],
  ]) {
    const { code, out, err } = await run(argv);
    assert.equal(code, 2, `${argv.join(' ')}: ${out}${err}`);
    assert.match(err, message, argv.join(' '));
    assert.equal(out, '', argv.join(' '));
  }
  assert.equal(existsSync(configFile(home)), false);
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('setRoles checks every change before it writes any', async (t) => {
  const { home, agents } = withRoles(t);
  const changes = [
    { harness: 'claude', role: 'hunter', effort: 'low' },
    { harness: 'claude', role: 'planner', effort: 'turbo' },
  ];
  const { code, lines } = await setRoles({ home, cwd: home, now: NOW, changes });
  assert.equal(code, 2);
  assert.match(lines.join('\n'), /"turbo"/);
  assert.equal(existsSync(configFile(home)), false);
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('a config that is not JSON is exit 1 and left as it is', async (t) => {
  const { home, agents, run } = withRoles(t);
  write(configFile(home), '{ nope');
  for (const argv of [['set', 'hunter', '--effort', 'low'], ['reset', '--all']]) {
    const { code, err } = await run(argv);
    assert.equal(code, 1, argv.join(' '));
    assert.match(err, /not valid JSON/);
    assert.equal(err.trimEnd().split('\n').length, 1, `said once:\n${err}`);
  }
  assert.equal(readFileSync(configFile(home), 'utf8'), '{ nope');
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('without the shipped role names the list and set are exit 1, and set writes nothing', async (t) => {
  const bare = tempHome(t);
  const old = withRoles(t);
  rmSync(join(old.installPath, 'role-defaults.json'));
  for (const [state, { home, run }] of [
    ['roles not installed', { home: bare, run: runner(bare) }], ['no role-defaults.json', old],
  ]) {
    for (const argv of [[], ['set', 'nobody', '--effort', 'low'], ['set', 'hunter', '--effort', 'low']]) {
      const { code, out, err } = await run(argv);
      assert.equal(code, 1, `${state}, ${argv.join(' ')}: ${out}${err}`);
      assert.match(err, /roles is not installed, or the installed version has no role-defaults\.json/, state);
      assert.equal(out, '', state);
    }
    const bad = await run(['set', 'hunter', '--effort', 'turbo']);
    assert.equal(bad.code, 2, `${state}: ${bad.err}`);
    assert.equal(existsSync(configFile(home)), false, state);
  }
  assert.deepEqual(readAll(old.agents), SHIPPED);
});

// An enabled methodology install beside roles, and a Codex directory: what the generated agent files need.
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
  const toml = (name) => join(home, '.codex', 'agents', `${name}.toml`);
  return { ...made, toml };
}

test('a codex setting waits for sync while codex is not set up', async (t) => {
  const { home, agents, run } = withCodex(t);
  for (const harnesses of [undefined, { codex: { enabled: false } }]) {
    write(configFile(home), JSON.stringify({ harnesses }));
    const { code, out, err } = await run(['set', 'hunter', '--harness', 'codex', '--effort', 'high']);
    assert.equal(code, 0, err);
    assert.match(out, /applies on triqual sync --harness codex/);
    assert.equal(existsSync(join(home, '.codex', 'agents')), false);
  }
  assert.deepEqual(readConfig(home).roles, { codex: { hunter: { effort: 'high' } } });
  assert.deepEqual(readAll(agents), SHIPPED, 'a codex setting never touches the Claude files');
});

test('a codex setting reaches the generated file, and reset restores the routing', async (t) => {
  const { home, agents, toml, run } = withCodex(t);
  write(configFile(home), JSON.stringify({ harnesses: { codex: { enabled: true } } }));
  const set = await run(['set', 'hunter', '--harness', 'codex', '--model', 'gpt-6.3-astra', '--effort', 'high']);
  assert.equal(set.code, 0, set.err);
  assert.match(readFileSync(toml('hunter'), 'utf8'), /model = "gpt-6\.3-astra"\nmodel_reasoning_effort = "high"/);
  assert.ok(set.out.includes(dirname(toml('hunter'))), set.out);
  assert.match(set.out, /next Codex session/);
  const list = await run(['--harness', 'codex']);
  assert.match(list.out, /^hunter\s+gpt-6\.3-astra\s+yours\s+high\s+yours$/m);
  assert.match(list.out, /^planner\s+gpt-6\.3-astra\s+default\s+medium\s+default$/m);
  const reset = await run(['reset', 'hunter', '--harness', 'codex']);
  assert.equal(reset.code, 0, reset.err);
  assert.match(readFileSync(toml('hunter'), 'utf8'), /model = "gpt-6-luna"\nmodel_reasoning_effort = "medium"/);
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('a codex apply that fails is exit 1', async (t) => {
  const { home, run } = withCodex(t);
  write(configFile(home), JSON.stringify({ harnesses: { codex: { enabled: true } } }));
  write(join(home, '.codex', 'agents'), 'not a directory\n');
  const { code, err } = await run(['set', 'hunter', '--harness', 'codex', '--effort', 'high']);
  assert.equal(code, 1);
  assert.match(err, /codex: /);
});

test('a hand-edited invalid entry is named on stderr', async (t) => {
  const { home, agents, run } = withRoles(t);
  write(configFile(home), JSON.stringify({
    roles: {
      claude: {
        'tdd-implementer': { model: 'opus\ntools: Bash' }, hunter: { effort: 'turbo' }, 'tdd-implementor': { effort: 'low' },
      },
      codex: { plannr: { effort: 'low' } },
    },
  }));
  const named = [/roles\.claude\.tdd-implementer .*"opus\\ntools: Bash"/, /roles\.claude\.hunter .*"turbo"/,
    /roles\.claude\.tdd-implementor .*not a shipped role/, /roles\.codex\.plannr .*not a shipped role/];
  for (const argv of [[], ['set', 'planner', '--effort', 'low']]) {
    const { code, out, err } = await run(argv);
    assert.equal(code, 0, err);
    for (const re of named) assert.match(err, re, argv.join(' '));
    for (const line of err.trimEnd().split('\n')) assert.match(line, /^triqual roles: roles\./);
    assert.doesNotMatch(out, /turbo|tdd-implementor|tools: Bash/);
  }
  assert.deepEqual(readAll(agents), {
    ...SHIPPED, 'planner.md': SHIPPED['planner.md'].replace(/^effort: medium$/m, 'effort: low'),
  });
});

test('--help prints the usage and writes nothing', async (t) => {
  const { home, agents, run } = withRoles(t);
  for (const argv of [['--help'], ['-h'], ['set', 'hunter', '--effort', 'low', '--help']]) {
    const { code, out, err } = await run(argv);
    assert.equal(code, 0, err);
    assert.match(out, /^usage: triqual roles /);
  }
  assert.equal(existsSync(configFile(home)), false);
  assert.deepEqual(readAll(agents), SHIPPED);
});

test('run as a script it exits with the code of the command', (t) => {
  const { home } = withRoles(t);
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'roles.mjs');
  const env = { ...process.env, HOME: home };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: home, env, encoding: 'utf8' });
  const list = run();
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^hunter\s+claude-haiku-5-5\s+default/m);
  assert.equal(run('set', 'nobody', '--effort', 'low').status, 2);
});
