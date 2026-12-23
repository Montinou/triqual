import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentsJson, methodologyPluginDir, claudeArgs, fillPrompt, writeShim, modelOk, subscriptionEntries,
} from '../cli/lib/eval-matrix-agent.mjs';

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

test('fillPrompt', () => {
  assert.equal(fillPrompt('{{WORK}}/a {{CASE}}/files/b {{WORK}}', { work: '/w', caseDir: '/c' }), '/w/a /c/files/b /w');
});

test('the shim answers every triqual subcommand and writes nothing', () => {
  const dir = join(tmp, 'shim');
  const r = spawnSync(join(writeShim(dir), 'triqual'), ['tracking', 'add', 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'replay: triqual disabled');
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
