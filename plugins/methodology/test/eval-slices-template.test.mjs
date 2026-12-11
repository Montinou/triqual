import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeVersion, templateFile, buildTemplate, writeTemplate, readTemplate } from '../cli/lib/eval-slices-template.mjs';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
const mode = (p) => statSync(p).mode & 0o777;
const tmp = () => mkdtempSync(join(tmpdir(), 'slices-template-'));
const NOW = () => new Date('2026-12-10T10:00:00.000Z');

test('parseClaudeVersion takes the first x.y.z of the output', () => {
  assert.equal(parseClaudeVersion('2.1.40 (Claude Code)\n'), '2.1.40');
  assert.equal(parseClaudeVersion('claude 10.20.300 build 1.2.3'), '10.20.300');
  assert.equal(parseClaudeVersion('no version here'), null);
  assert.equal(parseClaudeVersion(''), null);
  assert.equal(parseClaudeVersion(undefined), null);
});

test('templateFile joins evals/slices/templates/<ccVersion>/<role>.json', () => {
  assert.equal(templateFile('/e', '2.1.40', 'tdd-implementer'), join('/e', 'slices', 'templates', '2.1.40', 'tdd-implementer.json'));
});

test('templateFile rejects a version or role that is not a plain name', () => {
  assert.throws(() => templateFile('/e', '../1', 'x'));
  assert.throws(() => templateFile('/e', '2.1', 'x'));
  assert.throws(() => templateFile('/e', '2.1.40', '../x'));
  assert.throws(() => templateFile('/e', '2.1.40', 'A_b'));
  assert.throws(() => templateFile('/e', '2.1.40\n', 'x'));
  assert.throws(() => templateFile('/e', 2, 'x'));
});

test('buildTemplate has exactly the contract keys', () => {
  const t = buildTemplate({ ccVersion: '2.1.40', role: 'reviewer', system: 'be brief', tools: [{ name: 'Read' }], now: NOW });
  assert.deepEqual(Object.keys(t).sort(), ['capturedAt', 'ccVersion', 'role', 'system', 'tools', 'v']);
  assert.equal(t.v, 1);
  assert.equal(t.ccVersion, '2.1.40');
  assert.equal(t.role, 'reviewer');
  assert.equal(t.system, 'be brief');
  assert.deepEqual(t.tools, [{ name: 'Read' }]);
  assert.equal(t.capturedAt, '2026-12-10T10:00:00.000Z');
});

test('buildTemplate redacts a secret in a tool description, a string system and block-array system text', () => {
  const tools = [{ name: 'Fetch', description: `call with ${KEY} now`, input_schema: { type: 'object', properties: { a: { description: `key ${KEY}` } }, required: ['a'] } }];
  const t = buildTemplate({ ccVersion: '2.1.40', role: 'r', system: `use ${KEY}`, tools, now: NOW });
  assert.ok(!JSON.stringify(t).includes('sk-ant-'));
  assert.ok(!JSON.stringify(t).includes('abcdefghijklmnop'));
  assert.equal(t.tools[0].name, 'Fetch');
  assert.deepEqual(t.tools[0].input_schema.required, ['a']);
  const b = buildTemplate({ ccVersion: '2.1.40', role: 'r', system: [{ type: 'text', text: `x ${KEY}`, cache_control: { type: 'ephemeral' } }], tools: [], now: NOW });
  assert.ok(!JSON.stringify(b).includes('sk-ant-'));
  assert.equal(b.system[0].type, 'text');
  assert.deepEqual(b.system[0].cache_control, { type: 'ephemeral' });
});

test('buildTemplate keeps non-string values and does not mutate its input', () => {
  const tools = [{ name: 'T', n: 3, ok: true, nothing: null, list: [1, 'a'] }];
  const copy = JSON.parse(JSON.stringify(tools));
  const t = buildTemplate({ ccVersion: '2.1.40', role: 'r', system: 'x', tools, now: NOW });
  assert.deepEqual(t.tools, copy);
  assert.deepEqual(tools, copy);
});

test('writeTemplate writes a 0600 file under 0700 dirs and readTemplate returns it', () => {
  const evals = tmp();
  try {
    const t = buildTemplate({ ccVersion: '2.1.40', role: 'reviewer', system: 'x', tools: [], now: NOW });
    const file = templateFile(evals, '2.1.40', 'reviewer');
    writeTemplate(file, t);
    assert.equal(mode(file), 0o600);
    assert.equal(mode(join(evals, 'slices')), 0o700);
    assert.equal(mode(join(evals, 'slices', 'templates')), 0o700);
    assert.equal(mode(join(evals, 'slices', 'templates', '2.1.40')), 0o700);
    assert.deepEqual(readTemplate(evals, '2.1.40', 'reviewer'), t);
    assert.deepEqual(readdirSync(join(evals, 'slices', 'templates', '2.1.40')), ['reviewer.json']);
  } finally { rmSync(evals, { recursive: true, force: true }); }
});

test('writeTemplate replaces an existing file and tightens its mode to 0600', () => {
  const evals = tmp();
  try {
    const file = templateFile(evals, '2.1.40', 'reviewer');
    mkdirSync(join(evals, 'slices', 'templates', '2.1.40'), { recursive: true });
    writeFileSync(file, '{}', { mode: 0o644 });
    const t = buildTemplate({ ccVersion: '2.1.40', role: 'reviewer', system: 'new', tools: [], now: NOW });
    writeTemplate(file, t);
    assert.equal(mode(file), 0o600);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).system, 'new');
  } finally { rmSync(evals, { recursive: true, force: true }); }
});

test('readTemplate returns null for a missing, unparsable or wrongly shaped file', () => {
  const evals = tmp();
  try {
    assert.equal(readTemplate(evals, '2.1.40', 'reviewer'), null);
    const file = templateFile(evals, '2.1.40', 'reviewer');
    mkdirSync(join(evals, 'slices', 'templates', '2.1.40'), { recursive: true });
    writeFileSync(file, 'not json');
    assert.equal(readTemplate(evals, '2.1.40', 'reviewer'), null);
    writeFileSync(file, JSON.stringify({ v: 2, ccVersion: '2.1.40', role: 'reviewer', system: 'x', tools: [], capturedAt: 'z' }));
    assert.equal(readTemplate(evals, '2.1.40', 'reviewer'), null);
    writeFileSync(file, JSON.stringify({ v: 1, ccVersion: '2.1.40', role: 'reviewer', system: 'x', tools: 'nope', capturedAt: 'z' }));
    assert.equal(readTemplate(evals, '2.1.40', 'reviewer'), null);
  } finally { rmSync(evals, { recursive: true, force: true }); }
});

test('readTemplate throws for a bad version or role (no path traversal)', () => {
  assert.throws(() => readTemplate('/e', '../1', 'x'));
});
