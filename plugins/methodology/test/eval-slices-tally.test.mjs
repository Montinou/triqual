import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tally } from '../cli/lib/eval-slices-tally.mjs';

const H = 'hash-now';
const slice = { s1: ['tdd-implementer', 'test-write'], s2: ['tdd-implementer', 'test-write'], s3: ['tdd-implementer', 'claim-done'] };
const v = (pairId, decidedBy, verdict, newDefect = false, promptHash = decidedBy === 'code' ? null : H) => {
  const [sliceId, arm, sample] = pairId.split('|');
  const [role, kind] = slice[sliceId];
  return { pairId, sliceId, role, kind, arm, sample: Number(sample), decidedBy, verdict, newDefect, promptHash,
    model: decidedBy === 'code' ? null : 'claude-opus-5-5', usd: decidedBy === 'code' ? 0 : 0.25, at: 't' };
};
const r = (sliceId, arm, sample, usd) => ({ sliceId, arm, sample, action: [], usage: {}, usd, at: 't' });

// Six verdicts of arm `low`; the sixth is a judge row under an old prompt hash and must be ignored.
const verdicts = [
  v('s1|low|1', 'code', 'same'),
  v('s1|low|2', 'judge', 'worse', true),
  v('s2|low|1', 'judge', 'not-worse'),
  v('s3|low|1', 'judge', 'tie'),
  v('s3|low|2', 'judge', 'worse'),
  v('s2|low|2', 'judge', 'worse', true, 'hash-old'),
];
const results = [
  r('s1', 'control', 1, 0.5), r('s1', 'control', 2, 0.5), r('s2', 'control', 1, 0.5),
  r('s3', 'control', 1, 0.5), r('s3', 'control', 2, 0.5),
  r('s1', 'low', 1, 0.25), r('s1', 'low', 2, 0.25), r('s2', 'low', 1, 0.25), r('s2', 'low', 2, 0.25),
  r('s3', 'low', 1, 0.5), r('s3', 'low', 2, 0.5),
];
const pick = (rows, role, arm, kind) => rows.find((x) => x.role === role && x.arm === arm && x.kind === kind);

test('tally counts per kind and pooled for an arm, ignoring a judge row under an old hash', () => {
  const rows = tally({ verdicts, results, promptHash: H });
  const R = 'tdd-implementer';
  assert.deepEqual(pick(rows, R, 'low', 'test-write'),
    { role: R, arm: 'low', kind: 'test-write', slices: 2, pairs: 3, ties: 0, same: 1, worse: 1, judgePairs: 2, judgeWorse: 1, newDefect: 1, usd: 1, runs: 4, k: 2 });
  assert.deepEqual(pick(rows, R, 'low', 'claim-done'),
    { role: R, arm: 'low', kind: 'claim-done', slices: 1, pairs: 1, ties: 1, same: 0, worse: 1, judgePairs: 1, judgeWorse: 1, newDefect: 0, usd: 1, runs: 2, k: 2 });
  assert.deepEqual(pick(rows, R, 'low', null),
    { role: R, arm: 'low', kind: null, slices: 3, pairs: 4, ties: 1, same: 1, worse: 2, judgePairs: 3, judgeWorse: 2, newDefect: 1, usd: 2, runs: 6, k: 2 });
});

test('a tie counts in ties and not in pairs, worse or newDefect', () => {
  const rows = tally({ verdicts: [v('s3|low|1', 'judge', 'tie')], results: [], promptHash: H });
  const row = pick(rows, 'tdd-implementer', 'low', 'claim-done');
  assert.equal(row.ties, 1);
  assert.equal(row.pairs, 0);
  assert.equal(row.worse, 0);
});

test('the control row has usd and slices but no pairs', () => {
  const rows = tally({ verdicts, results, promptHash: H });
  assert.deepEqual(pick(rows, 'tdd-implementer', 'control', 'test-write'),
    { role: 'tdd-implementer', arm: 'control', kind: 'test-write', slices: 2, pairs: 0, ties: 0, same: 0, worse: 0, judgePairs: 0, judgeWorse: 0, newDefect: 0, usd: 1.5, runs: 3, k: 2 });
  assert.deepEqual(pick(rows, 'tdd-implementer', 'control', null),
    { role: 'tdd-implementer', arm: 'control', kind: null, slices: 3, pairs: 0, ties: 0, same: 0, worse: 0, judgePairs: 0, judgeWorse: 0, newDefect: 0, usd: 2.5, runs: 5, k: 2 });
});

test('the last counted verdict per pairId wins, code rows count whatever the hash, rows are sorted', () => {
  const rows = tally({
    verdicts: [v('s1|low|1', 'judge', 'worse', true), v('s1|low|1', 'judge', 'not-worse'), v('s1|low|2', 'code', 'same'),
      v('s1|low|2', 'judge', 'worse', false, 'hash-old')],
    results: [], promptHash: H,
  });
  const row = pick(rows, 'tdd-implementer', 'low', 'test-write');
  assert.deepEqual([row.pairs, row.same, row.worse, row.newDefect], [2, 1, 0, 0]);
  assert.deepEqual(rows.map((x) => x.kind), ['test-write', null]);
});

test('tally of nothing is empty', () => {
  assert.deepEqual(tally({ verdicts: [], results: [], promptHash: H }), []);
});
