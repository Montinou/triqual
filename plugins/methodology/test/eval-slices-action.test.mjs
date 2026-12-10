// Tests for the slice decision kinds and normalized actions (lib/eval-slices-action.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, EDIT_TOOLS, isTestPath, isTestRun, targetOf, turnText, normalizeAction } from '../cli/lib/eval-slices-action.mjs';

const text = (t) => ({ type: 'text', text: t });
const use = (name, input) => ({ type: 'tool_use', name, input });

test('KINDS and EDIT_TOOLS are the shared contract', () => {
  assert.deepEqual(KINDS, {
    'tdd-implementer': ['test-write', 'impl-after-red', 'claim-done'],
    'review-fixer': ['finding-decision', 'first-fix-edit'],
    'safety-reviewer': ['verdict'],
  });
  assert.deepEqual(EDIT_TOOLS, ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
});

test('isTestPath', () => {
  for (const p of ['/r/test/a.mjs', '/r/src/__tests__/a.js', '/r/a.spec.ts', '/r/tests/x.py', '/r/a.test.mjs']) assert.equal(isTestPath(p), true, p);
  for (const p of ['/r/src/testing.mjs', '/r/latest/a.mjs']) assert.equal(isTestPath(p), false, p);
});

test('isTestRun', () => {
  for (const c of ['node --test test/a.test.mjs', 'cd /r && CI=1 npm test', 'timeout 60 pytest -q', 'go test ./...', 'FOO=1 BAR=2 timeout 5 cargo test']) assert.equal(isTestRun(c), true, c);
  for (const c of ['echo node --test', 'git commit -m "npm test"', 'ls', '']) assert.equal(isTestRun(c), false, c);
});

test('targetOf', () => {
  assert.equal(targetOf(use('Write', { file_path: '/r/test/a.test.mjs' })), 'test');
  assert.equal(targetOf(use('Edit', { file_path: '/r/src/a.mjs' })), 'source');
  assert.equal(targetOf(use('Edit', { file_path: '/r/README.md' })), 'other');
  assert.equal(targetOf(use('Bash', { command: 'ls' })), 'other');
  assert.equal(targetOf(use('Grep', { pattern: 'x' })), 'other');
  assert.equal(targetOf(use('Read', { file_path: '/r/notes.txt' })), 'other');
  assert.equal(targetOf(text('hello')), 'none');
});

test('turnText joins the text blocks', () => {
  assert.equal(turnText([text('a'), use('Bash', {}), text('b')]), 'a\nb');
  assert.equal(turnText('plain'), 'plain');
});

test('normalizeAction takes the first tool_use', () => {
  const turn = [text('writing'), use('Edit', { file_path: '/r/test/a.test.mjs' }), use('Bash', { command: 'ls' })];
  assert.deepEqual(normalizeAction(turn, 'test-write'), { tool: 'Edit', target: 'test', verdict: null });
});

test('normalizeAction verdict kind', () => {
  assert.deepEqual(normalizeAction([text('Overall verdict: clean')], 'verdict'), { tool: null, target: 'none', verdict: 'pass' });
  assert.equal(normalizeAction([text('verdict: findings')], 'verdict').verdict, 'fail');
  assert.equal(normalizeAction([text('Verdict: FAIL, then later verdict - pass')], 'verdict').verdict, 'pass');
  assert.equal(normalizeAction([text('no conclusion')], 'verdict').verdict, null);
});

test('normalizeAction finding-decision kind', () => {
  assert.equal(normalizeAction([text('FIXED the thing')], 'finding-decision').verdict, 'fix');
  assert.equal(normalizeAction([text('REFUTED: not a bug')], 'finding-decision').verdict, 'refute');
  assert.equal(normalizeAction([text('FIXED one, REFUTED two')], 'finding-decision').verdict, 'mixed');
  assert.equal(normalizeAction([text('looked at it')], 'finding-decision').verdict, null);
});

test('normalizeAction other kinds carry no verdict', () => {
  assert.equal(normalizeAction([text('All done, verdict: clean, FIXED')], 'claim-done').verdict, null);
});
