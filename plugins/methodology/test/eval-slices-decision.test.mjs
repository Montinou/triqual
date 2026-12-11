import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARGIN, MIN_PAIRS, decide } from '../cli/lib/eval-slices-decision.mjs';

const ok = { pairs: 40, upper: 0.1403, newDefect: 0, floor: 0.05, floorNewDefect: 0, judgeUsable: true };

test('constants of the decision rule', () => {
  assert.equal(MIN_PAIRS, 40);
  assert.equal(MARGIN, 0.10);
});

test('fewer than 40 pairs is insufficient', () => {
  assert.deepEqual(decide({ ...ok, pairs: 39 }), { decision: 'insufficient', reason: 'pairs 39 < 40' });
});

test('40 pairs, upper within floor + 0.10 and newDefect not above the floor is non-inferior', () => {
  assert.equal(decide(ok).decision, 'non-inferior');
});

test('upper above floor + 0.10 is inferior', () => {
  const r = decide({ ...ok, upper: 0.16 });
  assert.equal(r.decision, 'inferior');
  assert.match(r.reason, /upper/);
});

test('newDefect above the floor newDefect is inferior', () => {
  const r = decide({ ...ok, newDefect: 0.05, floorNewDefect: 0.025 });
  assert.equal(r.decision, 'inferior');
  assert.match(r.reason, /newDefect/);
});

test('an unusable judge is insufficient', () => {
  assert.deepEqual(decide({ ...ok, judgeUsable: false }), { decision: 'insufficient', reason: 'judge unusable' });
});

test('a null upper or floor is insufficient (judge unusable)', () => {
  assert.deepEqual(decide({ ...ok, upper: null }), { decision: 'insufficient', reason: 'judge unusable' });
  assert.deepEqual(decide({ ...ok, floor: null }), { decision: 'insufficient', reason: 'judge unusable' });
});

test('the boundary upper === floor + 0.10 is non-inferior', () => {
  const floor = 0.05;
  assert.equal(decide({ ...ok, floor, upper: floor + MARGIN }).decision, 'non-inferior');
});

test('too few pairs wins over an unusable judge', () => {
  assert.equal(decide({ ...ok, pairs: 10, judgeUsable: false }).reason, 'pairs 10 < 40');
});
