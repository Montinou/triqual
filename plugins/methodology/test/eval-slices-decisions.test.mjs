// Tests for the decision points of a role transcript (lib/eval-slices-decisions.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionPoints } from '../cli/lib/eval-slices-decisions.mjs';

const text = (t) => ({ type: 'text', text: t });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const asst = (mid, ...content) => JSON.stringify({ type: 'assistant', message: { id: mid, role: 'assistant', content } });
const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
const result = (id, body, isError) => user([{ type: 'tool_result', tool_use_id: id, content: body, ...(isError ? { is_error: true } : {}) }]);

// index: 0 prompt, 1 plan, 2-3 one turn m2 (thinking-less text then Read) split over two lines, 4 result,
// 5 edit of source before red, 6 result, 7 test write, 8 result, 9 red run, 10 red result, 11 impl edit, 12 result, 13 report
const tdd = [
  user('implement the task'),
  asst('m1', text('plan'), use('t1', 'Grep', { pattern: 'x' })),
  asst('m2', text('look')),
  asst('m2', use('t2', 'Read', { file_path: '/r/src/a.mjs' })),
  result('t1', 'ok'),
  asst('m3', use('t3', 'Edit', { file_path: '/r/src/early.mjs' })),
  result('t3', 'ok'),
  asst('m4', use('t4', 'Write', { file_path: '/r/test/a.test.mjs', content: 'x' })),
  result('t4', 'ok'),
  asst('m5', use('t5', 'Bash', { command: 'node --test test/a.test.mjs' })),
  result('t5', 'fail', true),
  asst('m6', use('t6', 'Edit', { file_path: '/r/src/a.mjs' })),
  result('t6', 'ok'),
  asst('m7', text('done')),
];

test('tdd-implementer decision points', () => {
  const got = decisionPoints(tdd, 'tdd-implementer');
  assert.deepEqual(got.map((d) => [d.kind, d.cutIndex, d.messageId]), [
    ['test-write', 7, 'm4'],
    ['impl-after-red', 11, 'm6'],
    ['claim-done', 13, 'm7'],
  ]);
  assert.deepEqual(got[2].content, [text('done')]);
});

test('impl-after-red ignores a source edit before any red run and a passing test run', () => {
  const lines = [
    user('go'),
    asst('a', use('b1', 'Bash', { command: 'node --test t.test.mjs' })),
    result('b1', 'pass'),
    asst('b', use('e1', 'Edit', { file_path: '/r/src/x.mjs' })),
    result('e1', 'ok'),
    asst('c', text('end')),
  ];
  assert.deepEqual(decisionPoints(lines, 'tdd-implementer').map((d) => d.kind), ['claim-done']);
});

test('impl-after-red ignores a failing command that is not a test run', () => {
  const lines = [
    user('go'),
    asst('a', use('b1', 'Bash', { command: 'ls /nope' })),
    result('b1', 'no such file', true),
    asst('b', use('e1', 'Edit', { file_path: '/r/src/x.mjs' })),
  ];
  assert.deepEqual(decisionPoints(lines, 'tdd-implementer').map((d) => d.kind), ['claim-done']);
});

test('merged content of a decision turn spans every line of its message id', () => {
  const got = decisionPoints(tdd, 'review-fixer');
  const first = got.find((d) => d.kind === 'first-fix-edit');
  assert.equal(first.cutIndex, 5);
  const lines = [user('p'), asst('m', text('a')), user('mid'), asst('m', use('t', 'Write', { file_path: '/r/test/z.test.mjs' }))];
  const tw = decisionPoints(lines, 'tdd-implementer').find((d) => d.kind === 'test-write');
  assert.equal(tw.cutIndex, 1);
  assert.deepEqual(tw.content, [text('a'), use('t', 'Write', { file_path: '/r/test/z.test.mjs' })]);
});

test('review-fixer: finding named in the dispatch prompt', () => {
  const lines = [user('Fix this Finding: x'), asst('a', text('thinking')), asst('b', use('e', 'Edit', { file_path: '/r/src/a.mjs' })), asst('c', text('done'))];
  assert.deepEqual(decisionPoints(lines, 'review-fixer').map((d) => [d.kind, d.cutIndex]), [['finding-decision', 1], ['first-fix-edit', 2]]);
});

test('review-fixer: finding read from a file', () => {
  const lines = [
    user('review round 2'),
    asst('a', use('r1', 'Read', { file_path: '/r/notes.md' })),
    result('r1', 'nothing here'),
    asst('b', use('r2', 'Read', { file_path: '/r/review.md' })),
    result('r2', [{ type: 'text', text: 'Finding 1: bug' }]),
    asst('c', text('I will refute it')),
    asst('d', use('e', 'Edit', { file_path: '/r/src/a.mjs' })),
  ];
  assert.deepEqual(decisionPoints(lines, 'review-fixer').map((d) => [d.kind, d.cutIndex]), [['finding-decision', 5], ['first-fix-edit', 6]]);
});

test('review-fixer: a failed Read or no finding text gives no finding-decision', () => {
  const lines = [user('go'), asst('a', use('r1', 'Read', { file_path: '/x' })), result('r1', 'finding missing', true), asst('b', text('hm'))];
  assert.deepEqual(decisionPoints(lines, 'review-fixer'), []);
});

test('safety-reviewer verdict is the last assistant turn', () => {
  const lines = [user('review'), asst('a', text('x')), asst('b', text('Verdict: clean'))];
  assert.deepEqual(decisionPoints(lines, 'safety-reviewer').map((d) => [d.kind, d.cutIndex, d.messageId]), [['verdict', 2, 'b']]);
});

test('unknown role, malformed lines and an empty prefix', () => {
  assert.deepEqual(decisionPoints(tdd, 'planner'), []);
  assert.deepEqual(decisionPoints(['not json', '[]', '', ...tdd], 'tdd-implementer').map((d) => d.cutIndex), [10, 14, 16]);
  assert.deepEqual(decisionPoints([asst('a', text('only'))], 'safety-reviewer'), []);
  assert.deepEqual(decisionPoints([], 'tdd-implementer'), []);
});
