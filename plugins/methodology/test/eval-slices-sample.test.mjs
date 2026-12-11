// Tests for the arms file and the seeded stratified slice sample (lib/eval-slices-sample.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArmsError, loadArms, armUnits, matchesControl, sampleSlices } from '../cli/lib/eval-slices-sample.mjs';
import { KINDS } from '../cli/lib/eval-slices-action.mjs';

const control = { model: 'claude-sonnet-5-5', effort: 'high' };

function armsFile(content) {
  const dir = mkdtempSync(join(tmpdir(), 'arms-'));
  const file = join(dir, 'arms.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function load(content) {
  const f = armsFile(content);
  try { return loadArms(f.file); } finally { f.done(); }
}

test('a valid arms file loads', () => {
  const arms = { control, low: { model: 'claude-sonnet-5-5', effort: 'low' }, 'o-1': { model: 'opus', effort: 'max' } };
  assert.deepEqual(load(arms), arms);
});

test('an arms file that is not valid is an ArmsError naming the arm and field, never the value', () => {
  const cases = [
    [{ low: { model: 'sonnet', effort: 'low' } }, /control/],
    [{ control, 'control-b': { model: 'sonnet', effort: 'low' } }, /control-b/],
    [{ control, Bad: { model: 'sonnet', effort: 'low' } }, /Bad/],
    [{ control, x: { model: 'sonnet', effort: 'extreme' } }, /x\.effort/],
    [{ control, x: { model: 42, effort: 'low' } }, /x\.model/],
    [{ control, x: { model: 'sonnet', effort: 'low', extra: 1 } }, /x\.extra/],
    [{ control, x: 'low' }, /x/],
    [[], /arms/],
    ['{not json', /JSON/],
  ];
  for (const [content, re] of cases) {
    assert.throws(() => load(content), (err) => err instanceof ArmsError && re.test(err.message), JSON.stringify(content));
  }
  assert.throws(() => load({ control, x: { model: 'sonnet', effort: 'extreme' } }), (err) => !err.message.includes('extreme'));
  assert.throws(() => loadArms(join(tmpdir(), 'no-such-arms-file.json')), ArmsError);
});

test('armUnits gives control, control-b with control settings, and every other arm, 1..k', () => {
  const units = armUnits({ control, low: { model: 'claude-sonnet-5-5', effort: 'low' } }, 2);
  assert.equal(units.length, 6);
  assert.deepEqual(units.filter((u) => u.arm === 'control-b'), [
    { arm: 'control-b', ...control, sample: 1 },
    { arm: 'control-b', ...control, sample: 2 },
  ]);
  assert.deepEqual(units.filter((u) => u.arm === 'low').map((u) => [u.model, u.effort, u.sample]), [
    ['claude-sonnet-5-5', 'low', 1], ['claude-sonnet-5-5', 'low', 2],
  ]);
  assert.deepEqual(units.filter((u) => u.arm === 'control').map((u) => u.sample), [1, 2]);
});

const cases = [];
for (const [role, kinds] of Object.entries(KINDS)) {
  for (const kind of kinds) for (let i = 0; i < 12; i++) cases.push({ sliceId: `${role}-${i}-${kind}`, role, kind });
}
const tdd = cases.filter((c) => c.role === 'tdd-implementer');

test('sampleSlices is deterministic per seed, differs across seeds, and takes at most perKind per kind', () => {
  const ids = (m) => [...m.entries()].map(([k, v]) => [k, v.map((c) => c.sliceId)]);
  const a = sampleSlices(tdd, 5, 7);
  assert.deepEqual(ids(a), ids(sampleSlices(tdd, 5, 7)));
  assert.notDeepEqual(ids(a), ids(sampleSlices(tdd, 5, 8)));
  assert.deepEqual([...a.keys()].sort(), [...KINDS['tdd-implementer']].sort());
  for (const picks of a.values()) {
    assert.equal(picks.length, 5);
    assert.equal(new Set(picks.map((c) => c.sliceId)).size, 5);
  }
  // input order does not matter: the cases are sorted by sliceId before the shuffle
  assert.deepEqual(ids(sampleSlices([...tdd].reverse(), 5, 7)), ids(a));
  // fewer cases than perKind: all of them
  assert.equal(sampleSlices(tdd.slice(0, 2), 5, 7).get(tdd[0].kind).length, 2);
});

test('matchesControl is false for a case recorded at another model or effort', () => {
  const arms = { control };
  assert.equal(matchesControl({ original: { ...control } }, arms), true);
  assert.equal(matchesControl({ original: { model: control.model, effort: 'low' } }, arms), false);
  assert.equal(matchesControl({ original: { model: 'opus', effort: 'high' } }, arms), false);
  assert.equal(matchesControl({}, arms), false);
});

test('matchesControl compares models without a trailing [..] suffix', () => {
  const id = 'claude-sonnet-5-5';
  const long = { original: { model: `${id}[1m]`, effort: 'high' } };
  assert.equal(matchesControl(long, { control: { model: `${id}[1m]`, effort: 'high' } }), true);
  assert.equal(matchesControl(long, { control: { model: id, effort: 'high' } }), true);
  assert.equal(matchesControl({ original: { model: id, effort: 'high' } }, { control: { model: `${id}[1m]`, effort: 'high' } }), true);
  assert.equal(matchesControl(long, { control: { model: 'claude-opus-5-5[1m]', effort: 'high' } }), false);
  assert.equal(matchesControl(long, { control: { model: `${id}[1m]`, effort: 'low' } }), false);
});
