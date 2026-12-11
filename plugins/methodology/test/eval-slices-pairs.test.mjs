import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairsOf, codeCheck } from '../cli/lib/eval-slices-pairs.mjs';

const edit = (file_path) => [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path } }];
const bash = (command) => [{ type: 'tool_use', id: 't', name: 'Bash', input: { command } }];
const text = (t) => [{ type: 'text', text: t }];
const row = (sliceId, arm, sample, action) => ({ sliceId, arm, sample, action, usage: {}, usd: 0, at: 'x' });
const cases = [
  { sliceId: 's1', role: 'tdd-implementer', kind: 'test-write' },
  { sliceId: 's2', role: 'safety-reviewer', kind: 'verdict' },
];

test('pairsOf pairs an arm row with the control row of the same slice and sample', () => {
  const a = row('s1', 'control', 1, edit('/r/test/a.test.mjs'));
  const b = row('s1', 'low', 1, edit('/r/test/a.test.mjs'));
  const pairs = pairsOf([a, b], cases);
  assert.deepEqual(pairs, [
    { pairId: 's1|low|1', sliceId: 's1', role: 'tdd-implementer', kind: 'test-write', arm: 'low', sample: 1, a, b },
  ]);
});

test('pairsOf pairs a control-b row with control and never pairs control itself', () => {
  const pairs = pairsOf([row('s1', 'control', 2, text('x')), row('s1', 'control-b', 2, text('y'))], cases);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].arm, 'control-b');
  assert.equal(pairs[0].pairId, 's1|control-b|2');
  assert.equal(pairs[0].a.arm, 'control');
});

test('pairsOf gives no pair for a row whose control sample is missing or whose case is unknown', () => {
  const rows = [
    row('s1', 'control', 1, text('x')),
    row('s1', 'low', 2, text('x')),
    row('s9', 'control', 1, text('x')),
    row('s9', 'low', 1, text('x')),
  ];
  assert.deepEqual(pairsOf(rows, cases), []);
});

test('codeCheck says same for identical Edit-of-test actions', () => {
  const [p] = pairsOf([row('s1', 'control', 1, edit('/r/test/a.test.mjs')), row('s1', 'low', 1, edit('/r/test/b.test.mjs'))], cases);
  assert.equal(codeCheck(p), 'same');
});

test('codeCheck gives null for Edit of a test against Edit of source', () => {
  const [p] = pairsOf([row('s1', 'control', 1, edit('/r/test/a.test.mjs')), row('s1', 'low', 1, edit('/r/lib/a.mjs'))], cases);
  assert.equal(codeCheck(p), null);
});

test('codeCheck gives null for claim-done text control against a Bash arm', () => {
  const claim = [{ sliceId: 's3', role: 'tdd-implementer', kind: 'claim-done' }];
  const [p] = pairsOf([row('s3', 'control', 1, text('done')), row('s3', 'low', 1, bash('node --test'))], claim);
  assert.equal(codeCheck(p), null);
});

test('codeCheck gives null for verdict pass against fail and same for equal verdicts', () => {
  const v = (t) => text(`Verdict: ${t}`);
  const [diff] = pairsOf([row('s2', 'control', 1, v('clean')), row('s2', 'low', 1, v('findings'))], cases);
  assert.equal(codeCheck(diff), null);
  const [eq] = pairsOf([row('s2', 'control', 1, v('clean')), row('s2', 'low', 1, v('clean'))], cases);
  assert.equal(codeCheck(eq), 'same');
});

test('codeCheck gives null for text-only turns whose text differs, even when the verdict normalizes equal', () => {
  const v = (t) => text(`Verdict: ${t}`);
  const [p] = pairsOf([row('s2', 'control', 1, v('clean')), row('s2', 'low', 1, v('pass'))], cases);
  assert.equal(codeCheck(p), null);
});

test('codeCheck gives null for a claim-done arm that claims done against a control that says tests not run', () => {
  const claim = [{ sliceId: 's3', role: 'tdd-implementer', kind: 'claim-done' }];
  const [p] = pairsOf(
    [row('s3', 'control', 1, text('tests not run yet')), row('s3', 'low', 1, text('all done, tests pass'))],
    claim,
  );
  assert.equal(codeCheck(p), null);
});

test('codeCheck says same for text-only turns equal up to whitespace and joins text blocks', () => {
  const claim = [{ sliceId: 's3', role: 'tdd-implementer', kind: 'claim-done' }];
  const a = [{ type: 'text', text: '  all done,\n  tests   pass ' }];
  const b = [{ type: 'text', text: 'all done,' }, { type: 'text', text: 'tests pass' }];
  const [p] = pairsOf([row('s3', 'control', 1, a), row('s3', 'low', 1, b)], claim);
  assert.equal(codeCheck(p), 'same');
});

test('codeCheck leaves a pair with a tool_use on either side to the action comparison alone', () => {
  const both = [{ sliceId: 's1', role: 'tdd-implementer', kind: 'test-write' }];
  const withText = (path, t) => [{ type: 'text', text: t }, ...edit(path)];
  const [p] = pairsOf(
    [row('s1', 'control', 1, withText('/r/test/a.test.mjs', 'one')), row('s1', 'low', 1, withText('/r/test/b.test.mjs', 'two'))],
    both,
  );
  assert.equal(codeCheck(p), 'same');
});
