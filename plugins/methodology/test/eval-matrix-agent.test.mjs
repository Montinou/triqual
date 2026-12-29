import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  agentsJson, methodologyPluginDir, claudeArgs, fillPrompt, hasEmptyToken, sandboxNote, writeShim, modelOk, subscriptionEntries,
} from '../cli/lib/eval-matrix-agent.mjs';
import { agentEnv, sandboxAvailable, sandboxProfile, sandboxed, unitDirs } from '../cli/lib/eval-matrix-sandbox.mjs';

// Invented home and paths only: no test reads the real ~/.claude or ~/.config.
let tmp;

const ROLE_FILE = `---
name: tdd-implementer
description: "Implements one plan task from a brief."
model: sonnet
effort: high
disallowedTools: Agent
---

You implement exactly one task.
`;

const a = {
  role: 'tdd-implementer',
  agents: agentsJson(ROLE_FILE, 'tdd-implementer', { model: 'claude-haiku-5-5', effort: 'high' }),
  model: 'claude-haiku-5-5',
  effort: 'high',
  pluginDir: '/p',
};

const chain = [
  { name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-token' }, paid: false },
  { name: 'work', env: { CLAUDE_CODE_OAUTH_TOKEN: { file: '~/work-token' } }, paid: false },
  { name: 'key', env: { ANTHROPIC_API_KEY: 'key-value' }, paid: true },
  { name: 'gateway', env: { CLAUDE_CODE_OAUTH_TOKEN: 'gw-token', ANTHROPIC_BASE_URL: 'https://gateway.invalid' }, paid: false },
  { name: 'ambient', env: {}, paid: false },
  { name: 'paid-oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: 'x' }, paid: true },
];

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'eval-matrix-agent-'));
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test('agentsJson sets the arm model and effort in the definition', () => {
  const def = JSON.parse(agentsJson(ROLE_FILE, 'tdd-implementer', { model: 'haiku', effort: 'high' }))['tdd-implementer'];
  assert.equal(def.model, 'haiku');
  assert.equal(def.effort, 'high');
  assert.deepEqual(def.disallowedTools, ['Agent']);
  assert.equal(def.description, 'Implements one plan task from a brief.');
  assert.ok(!def.prompt.startsWith('---'));
});

test('claudeArgs carries the isolation flags and the model', () => {
  const args = claudeArgs(a);
  for (const flag of ['--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag));
  assert.equal(args[args.indexOf('--setting-sources') + 1], 'project,local');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'bypassPermissions');
  assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-5-5');
});

test('the agent streams json', () => assert.match(claudeArgs(a).join(' '), /--output-format stream-json --verbose/));

test('claudeArgs adds the budget and the settings only when they are given', () => {
  const args = claudeArgs({ ...a, budgetUsd: 3, settings: '{"apiKeyHelper":"helper"}' });
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '3');
  assert.equal(args[args.indexOf('--settings') + 1], '{"apiKeyHelper":"helper"}');
  const plain = claudeArgs(a);
  assert.equal(plain.includes('--max-budget-usd') || plain.includes('--settings'), false);
});

test('hasEmptyToken looks at the variable it is given, and at the OAuth token by default', () => {
  const home = '/invented/home';
  const key = [{ name: 'api', env: { ANTHROPIC_API_KEY: 'k' }, paid: true }];
  assert.equal(hasEmptyToken(key, home, 'ANTHROPIC_API_KEY'), false);
  assert.equal(hasEmptyToken([{ name: 'api', env: { ANTHROPIC_API_KEY: '' }, paid: true }], home, 'ANTHROPIC_API_KEY'), true);
  assert.equal(hasEmptyToken(key, home), true);
  assert.equal(hasEmptyToken([{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'v' }, paid: false }], home), false);
  assert.equal(hasEmptyToken([{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: '' }, paid: false }], home), true);
});

test('fillPrompt', () => {
  assert.equal(fillPrompt('{{WORK}}/a {{CASE}}/files/b {{WORK}}', { work: '/w', caseDir: '/c' }), '/w/a /c/files/b /w');
});

test('the shim answers every triqual subcommand and writes nothing', () => {
  const dir = join(tmp, 'shim');
  const r = spawnSync(join(writeShim(dir), 'triqual'), ['tracking', 'add', 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'replay: triqual disabled');
});

test('the sandbox note names the one place a run may write and says a refusal elsewhere is no policy denial', () => {
  const note = sandboxNote('/runs/u-1/unit');
  assert.match(note, /^## Sandbox\n/);
  assert.ok(note.includes('only under /runs/u-1/unit:'), note);
  assert.ok(note.includes('`$TMPDIR`') && note.includes('`/tmp`'), note);
  assert.ok(note.includes('not a policy denial'), note);
});

test('the mktemp stand-in makes its file or directory under TMPDIR when it gets no template', () => {
  const base = realpathSync(mkdtempSync(join(tmp, 'mktemp-')));
  const mktemp = join(writeShim(join(base, 'bin')), 'mktemp');
  const own = join(base, 'own');
  mkdirSync(own);
  const run = (...args) => {
    const r = spawnSync(mktemp, args, { encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: `${own}/` } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const dir = run('-d');
  assert.equal(dirname(dir), own);
  assert.ok(statSync(dir).isDirectory());
  const file = run();
  assert.equal(dirname(file), own);
  assert.ok(statSync(file).isFile());
  for (const made of [run('-d', '-t', 'draft'), run('-tdraft')]) {
    assert.deepEqual([dirname(made), basename(made).startsWith('draft.')], [own, true], made);
  }
});

test('the mktemp stand-in passes a template on unchanged', () => {
  const base = realpathSync(mkdtempSync(join(tmp, 'mktemp-')));
  const mktemp = join(writeShim(join(base, 'bin')), 'mktemp');
  const r = spawnSync(mktemp, ['-d', join(base, 'named.XXXXXX')], { encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: join(base, 'unused') } });
  assert.equal(r.status, 0, r.stderr);
  const made = r.stdout.trim();
  assert.equal(dirname(made), base);
  assert.match(basename(made), /^named\.\w{6}$/);
  assert.ok(statSync(made).isDirectory());
});

test('a 5.5 usage key fails a 5.6 arm and the reverse', () => {
  assert.equal(modelOk({ 'claude-sonnet-5-5': {} }, 'claude-sonnet-5-6'), false);
  assert.equal(modelOk({ 'claude-sonnet-5-6': {} }, 'claude-sonnet-5-5'), false);
});

test('a date or bracket suffix matches, and only Haiku may appear beside the arm', () => {
  assert.equal(modelOk({ 'claude-opus-5-6-20261201': {}, 'claude-haiku-5-5': {} }, 'claude-opus-5-6'), true);
  assert.equal(modelOk({ 'claude-opus-5-6[1m]': {}, 'claude-sonnet-5-6': {} }, 'claude-opus-5-6'), false);
  assert.equal(modelOk({ 'claude-opus-5-6[1m]': {} }, 'claude-opus-5-6'), true);
  assert.equal(modelOk({ 'claude-opus-5-6-20261201[1m]': {} }, 'claude-opus-5-6'), true);
});

test('modelOk needs the arm itself and accepts Haiku only as the background model', () => {
  assert.equal(modelOk({ 'claude-sonnet-5-5': {}, 'claude-haiku-5-5': {} }, 'claude-sonnet-5-5'), true);
  assert.equal(modelOk({ 'claude-haiku-5-5': {} }, 'claude-sonnet-5-5'), false);
  assert.equal(modelOk({ 'claude-haiku-5-5': {} }, 'claude-haiku-5-5'), true);
  assert.equal(modelOk({}, 'claude-sonnet-5-5'), false);
});

test('methodologyPluginDir reads the user-scope install path and is null without one', () => {
  const home = join(tmp, 'home');
  assert.equal(methodologyPluginDir(home), null);
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
  const installPath = join(tmp, 'cache', 'methodology', '1.21.0');
  const installed = { plugins: { 'methodology@triqual': [{ scope: 'user', installPath, version: '1.21.0' }] } };
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
  assert.equal(methodologyPluginDir(home), installPath);
});

test('paid, ambient and API key entries are not subscriptions', () => assert.deepEqual(subscriptionEntries(chain).map((e) => e.name), ['pro', 'work']));

test('fillPrompt points every node test-lock command at the one in the unit bin', () => {
  const fill = (text) => fillPrompt(text, { work: '/w', caseDir: '/c', bin: '/u/bin' });
  for (const path of ['/x/methodology/1.16.0/scripts/test-lock', '"/x/a b/scripts/test-lock"', "'/x/scripts/test-lock'",
    '{{WORK}}/scripts/test-lock', 'plugins/methodology/scripts/test-lock']) {
    assert.equal(fill(`run \`node ${path} -- npm test\`.`), 'run `node /u/bin/test-lock -- npm test`.', path);
  }
  for (const text of ['see /x/scripts/test-lock', 'node /x/scripts/test-lock-helper -- a', 'node /x/scripts/test-lock.mjs -- a']) {
    assert.equal(fill(text), text);
  }
});

test('the rewritten test-lock command runs under the sandbox profile and exits with its status', { skip: !sandboxAvailable() }, () => {
  const base = realpathSync(mkdtempSync(join(tmp, 'lock-')));
  const [home, runRoot] = [join(base, 'home'), join(base, 'run')];
  for (const dir of [home, runRoot]) mkdirSync(dir);
  const unit = unitDirs(join(runRoot, 'u'));
  mkdirSync(unit.clone);
  writeShim(unit.bin);
  const profileFile = join(runRoot, 'u.sb');
  writeFileSync(profileFile, sandboxProfile({ home, runRoot, unitRoot: unit.root, allowRead: [], denyRead: [] }));
  const inside = (command) => {
    const filled = fillPrompt(command, { work: unit.clone, caseDir: join(unit.root, 'case'), bin: unit.bin });
    const [bin, ...args] = sandboxed(['/bin/sh', '-c', filled], { profileFile });
    return spawnSync(bin, args, { cwd: unit.clone, encoding: 'utf8', env: agentEnv({ env: { PATH: process.env.PATH }, unit, home }) });
  };
  const lock = 'node /gone/methodology/1.16.0/skills/executing-plans/scripts/test-lock --';
  const passed = inside(`${lock} /bin/echo ran`);
  assert.deepEqual([passed.status, passed.stdout], [0, 'ran\n'], passed.stderr);
  const failed = inside(`${lock} node -e "process.exit(7)"`);
  assert.equal(failed.status, 7, failed.stderr);
  // The system mktemp takes the user's temporary directory before TMPDIR, and the profile denies writes there.
  const made = inside('mktemp -d');
  assert.equal(made.status, 0, made.stderr);
  assert.equal(dirname(made.stdout.trim()), unit.tmp);
});
