import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  ERROR_CLASSES,
  OUTCOMES,
  appendError,
  appendResult,
  doneKeys,
  finalStatus,
  parseStream,
  readErrors,
  readResults,
  roleHash,
  transcriptPath,
  unitKey,
} from '../cli/lib/eval-matrix-results.mjs';

const withEvals = (fn) => {
  const evals = mkdtempSync(join(tmpdir(), 'cm-matrix-results-'));
  try { return fn(evals); } finally { rmSync(evals, { recursive: true, force: true }); }
};
const mode = (file) => statSync(file).mode & 0o777;

const resultRow = (over = {}) => ({
  v: 1,
  at: '2026-12-23T10:00:00.000Z',
  role: 'roles:tdd-implementer',
  roleHash: roleHash('role body'),
  pluginVersion: '1.21.0',
  claudeVersion: '2.1.0',
  model: 'claude-haiku-5-5',
  modelsSeen: ['claude-haiku-5-5'],
  effort: 'high',
  case: 'case-1',
  run: 1,
  account: 'pro',
  outcome: 'pass',
  usage: { input_tokens: 10, output_tokens: 5 },
  usd: 0.01,
  seconds: 12,
  turns: 3,
  attempts: 1,
  ...over,
});

const errorRow = (over = {}) => ({
  v: 1,
  at: '2026-12-23T10:05:00.000Z',
  role: 'roles:tdd-implementer',
  roleHash: roleHash('role body'),
  model: 'claude-haiku-5-5',
  effort: 'high',
  case: 'case-1',
  run: 1,
  account: 'pro',
  class: 'serving',
  modelsSeen: [],
  ...over,
});

test('roleHash is the first 12 hex characters of the sha256 of the text', () => {
  assert.equal(roleHash('abc'), createHash('sha256').update('abc').digest('hex').slice(0, 12));
});

test('unitKey tells units apart by every field of the unit', () => {
  const unit = { role: 'r', roleHash: 'h', model: 'm', effort: 'high', case: 'c', run: 1 };
  assert.equal(unitKey(unit), unitKey({ ...unit }));
  assert.notEqual(unitKey(unit), unitKey({ ...unit, run: 2 }));
  assert.notEqual(unitKey(unit), unitKey({ ...unit, effort: 'low' }));
  assert.notEqual(unitKey(unit), unitKey({ ...unit, case: 'd' }));
});

test('a torn last line is skipped and the next row is still read', () => withEvals((evals) => {
  mkdirSync(join(evals, 'matrix'), { recursive: true });
  writeFileSync(join(evals, 'matrix', 'results.jsonl'), '{"v":1,"role":"roles:tdd-');
  appendResult(evals, resultRow());
  const rows = readResults(evals);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].case, 'case-1');
}));

test('rows are written with mode 0600', () => withEvals((evals) => {
  appendResult(evals, resultRow());
  appendError(evals, errorRow());
  assert.equal(mode(join(evals, 'matrix', 'results.jsonl')), 0o600);
  assert.equal(mode(join(evals, 'matrix', 'errors.jsonl')), 0o600);
}));

test('an error row never marks a unit done, a result row does', () => withEvals((evals) => {
  appendError(evals, errorRow());
  assert.equal(doneKeys(evals).size, 0);
  assert.equal(readErrors(evals).length, 1);
  assert.equal(readResults(evals).length, 0);
  appendResult(evals, resultRow());
  assert.deepEqual([...doneKeys(evals)], [unitKey(resultRow())]);
}));

test('parseStream takes the last result line and every assistant model', () => {
  const text = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [] } }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-5-6', content: [] } }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [] } }),
    JSON.stringify({ type: 'result', subtype: 'success', result: 'first' }),
    JSON.stringify({ type: 'result', subtype: 'success', result: 'last' }),
    '{"type":"assis',
  ].join('\n');
  const { result, modelsSeen } = parseStream(text);
  assert.equal(result.result, 'last');
  assert.deepEqual(modelsSeen, ['claude-haiku-5-5', 'claude-sonnet-5-6']);
});

test('parseStream returns a null result when the stream has none', () => {
  assert.deepEqual(parseStream(''), { result: null, modelsSeen: [] });
});

test('transcriptPath is a file under <evals>/matrix and tells units apart', () => {
  const unit = { role: 'r', roleHash: 'h', model: 'm', effort: 'high', case: 'c', run: 1 };
  const file = transcriptPath('evals', unit);
  assert.ok(file.startsWith(join('evals', 'matrix') + sep));
  assert.notEqual(file, transcriptPath('evals', { ...unit, run: 2 }));
});

test('OUTCOMES and ERROR_CLASSES hold the contract values', () => {
  assert.deepEqual(OUTCOMES, ['pass', 'tests-failed', 'no-change', 'timeout', 'refusal', 'budget']);
  assert.deepEqual(ERROR_CLASSES, ['setup', 'serving', 'model-mismatch', 'output-limit']);
});

test('finalStatus is the status word at the earliest position, as a whole word', () => {
  assert.equal(finalStatus('Status: DONE_WITH_CONCERNS\nmore'), 'DONE_WITH_CONCERNS');
  assert.equal(finalStatus('all DONE.'), 'DONE');
  assert.equal(finalStatus('BLOCKED: not DONE'), 'BLOCKED');
  assert.equal(finalStatus('NEEDS_CONTEXT'), 'NEEDS_CONTEXT');
  for (const text of ['UNDONE', 'DONE_X', 'done', '', null, undefined, 7]) assert.equal(finalStatus(text), null, String(text));
});
