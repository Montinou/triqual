import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainExhausted, SpendStop } from '../cli/lib/eval-auth.mjs';
import { runUnits, unitKey } from '../cli/lib/eval-slices-units.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await tick(); };

// A fake attempt whose every call stays pending until the test resolves it by hand.
function manual() {
  const calls = [];
  let inflight = 0;
  let maxInflight = 0;
  const attempt = (unit) => new Promise((resolve, reject) => {
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    calls.push({
      unit,
      resolve: (v) => { inflight--; resolve(v); },
      reject: (e) => { inflight--; reject(e); },
    });
  });
  return { attempt, calls, inflightNow: () => inflight, maxInflight: () => maxInflight };
}
const u = (sliceId, sample = 0, arm = 'a') => ({ sliceId, arm, sample });
const ok = (n) => ({ response: { n } });

test('unitKey joins slice, arm and sample with pipes', () => {
  assert.equal(unitKey({ sliceId: 's1', arm: 'control', sample: 2 }), 's1|control|2');
});

test('concurrency 3 never has more than 3 attempts in flight', async () => {
  const m = manual();
  const units = Array.from({ length: 8 }, (_, i) => [u(`s${i}`)]);
  const run = runUnits({ units, attempt: m.attempt, price: () => 0.01, budget: 100, concurrency: 3, onDone: async () => {} });
  await settle();
  assert.equal(m.calls.length, 3);
  let next = 0;
  while (next < 8) {
    await settle();
    m.calls[next].resolve(ok(next));
    next++;
    await settle();
    assert.ok(m.inflightNow() <= 3);
  }
  const r = await run;
  assert.equal(m.maxInflight(), 3);
  assert.equal(r.done, 8);
  assert.equal(r.stopped, null);
  assert.equal(r.errors, 0);
});

test('budget reached with 3 in flight: all 3 finish and are recorded, no fourth starts, total is bounded', async () => {
  const m = manual();
  const recorded = [];
  const units = Array.from({ length: 6 }, (_, i) => [u(`s${i}`)]);
  const run = runUnits({
    units, attempt: m.attempt, price: () => 0.4, budget: 1.0, concurrency: 3,
    onDone: async (unit, response, usd) => { recorded.push([unit.sliceId, usd]); },
  });
  await settle();
  assert.equal(m.calls.length, 3);
  // Resolved together, as three requests that return in the same moment do.
  for (const c of m.calls) c.resolve(ok(1));
  const r = await run;
  assert.equal(m.calls.length, 3, 'no fourth unit starts once spent >= budget');
  assert.equal(r.done, 3);
  assert.equal(recorded.length, 3);
  assert.ok(Math.abs(r.spent - 1.2) < 1e-9);
  assert.equal(r.stopped, 'budget');
});

test('budget crossed while others are in flight: those in flight finish and are recorded, spent stays within budget plus in-flight', async () => {
  const m = manual();
  const recorded = [];
  const units = Array.from({ length: 6 }, (_, i) => [u(`s${i}`)]);
  const run = runUnits({
    units, attempt: m.attempt, price: () => 0.6, budget: 1.0, concurrency: 3,
    onDone: async (unit) => { recorded.push(unit.sliceId); },
  });
  await settle();
  assert.equal(m.calls.length, 3);
  m.calls[0].resolve(ok(0)); // spent 0.6 < 1.0: a fourth starts
  await settle();
  assert.equal(m.calls.length, 4);
  m.calls[1].resolve(ok(1)); // spent 1.2 >= 1.0: nothing new, two still in flight
  await settle();
  assert.equal(m.calls.length, 4, 'no new unit after the budget is reached');
  assert.equal(m.inflightNow(), 2);
  m.calls[2].resolve(ok(2));
  m.calls[3].resolve(ok(3));
  const r = await run;
  assert.equal(r.stopped, 'budget');
  assert.equal(r.done, 4);
  assert.deepEqual(recorded.sort(), ['s0', 's1', 's2', 's3']);
  // Overshoot is at most the units that were in flight when the budget was crossed (here 3 more at 0.6).
  assert.ok(r.spent < 1.0 + 3 * 0.6);
  assert.ok(Math.abs(r.spent - 2.4) < 1e-9);
});

test('a unit still awaiting onDone counts as in flight and is not done until onDone returns', async () => {
  const m = manual();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const run = runUnits({
    units: [[u('s0')], [u('s1')]], attempt: m.attempt, price: () => 0.1, budget: 100, concurrency: 1,
    onDone: async () => { await gate; },
  });
  await settle();
  m.calls[0].resolve(ok(0));
  await settle();
  assert.equal(m.calls.length, 1, 'the next unit waits while onDone is pending');
  release();
  await settle();
  assert.equal(m.calls.length, 2);
  m.calls[1].resolve(ok(1));
  const r = await run;
  assert.equal(r.done, 2);
});

test('a group second unit starts only after its first resolved; groups run side by side', async () => {
  const m = manual();
  const units = [[u('g1', 0), u('g1', 1), u('g1', 2)], [u('g2', 0), u('g2', 1)]];
  const run = runUnits({ units, attempt: m.attempt, price: () => 0.01, budget: 100, concurrency: 4, onDone: async () => {} });
  await settle();
  assert.deepEqual(m.calls.map((c) => unitKey(c.unit)), ['g1|a|0', 'g2|a|0']);
  m.calls[0].resolve(ok(0));
  await settle();
  assert.deepEqual(m.calls.map((c) => unitKey(c.unit)), ['g1|a|0', 'g2|a|0', 'g1|a|1', 'g1|a|2']);
  m.calls[1].resolve(ok(1));
  await settle();
  assert.equal(m.calls.length, 5);
  for (const c of m.calls.slice(2)) c.resolve(ok(2));
  const r = await run;
  assert.equal(r.done, 5);
});

test('a group whose first unit errored still releases the rest', async () => {
  const m = manual();
  const run = runUnits({ units: [[u('g', 0), u('g', 1)]], attempt: m.attempt, price: () => 0.01, budget: 100, concurrency: 2, onDone: async () => {} });
  await settle();
  m.calls[0].resolve({ error: 'boom' });
  await settle();
  assert.equal(m.calls.length, 2);
  m.calls[1].resolve(ok(1));
  const r = await run;
  assert.equal(r.done, 1);
  assert.equal(r.errors, 1);
});

test('an { error } unit is not passed to onDone, not priced, and is counted in errors', async () => {
  const seen = [];
  const priced = [];
  const r = await runUnits({
    units: [[u('s0')], [u('s1')]],
    attempt: async (unit) => (unit.sliceId === 's0' ? { error: 'http 500' } : ok(1)),
    price: (unit) => { priced.push(unit.sliceId); return 0.25; },
    budget: 100, concurrency: 2,
    onDone: async (unit, response, usd) => { seen.push([unit.sliceId, response, usd]); },
  });
  assert.deepEqual(seen, [['s1', { n: 1 }, 0.25]]);
  assert.deepEqual(priced, ['s1']);
  assert.equal(r.errors, 1);
  assert.equal(r.done, 1);
  assert.equal(r.spent, 0.25);
  assert.equal(r.stopped, null);
});

test('a thrown ChainExhausted stops new starts, lets in-flight units settle and be recorded, and gives stopped limit', async () => {
  const m = manual();
  const recorded = [];
  const units = Array.from({ length: 5 }, (_, i) => [u(`s${i}`)]);
  const run = runUnits({
    units, attempt: m.attempt, price: () => 0.1, budget: 100, concurrency: 3,
    onDone: async (unit) => { recorded.push(unit.sliceId); },
  });
  await settle();
  assert.equal(m.calls.length, 3);
  m.calls[0].reject(new ChainExhausted(['first']));
  await settle();
  assert.equal(m.calls.length, 3, 'nothing new starts after the chain is exhausted');
  m.calls[1].resolve(ok(1));
  m.calls[2].resolve(ok(2));
  const r = await run;
  assert.equal(r.stopped, 'limit');
  assert.deepEqual(recorded.sort(), ['s1', 's2']);
  assert.equal(r.done, 2);
  assert.equal(r.errors, 0);
});

test('any other throw from attempt or onDone waits for in-flight units, then rejects', async () => {
  const m = manual();
  const recorded = [];
  const run = runUnits({
    units: [[u('s0')], [u('s1')], [u('s2')]], attempt: m.attempt, price: () => 0.1, budget: 100, concurrency: 2,
    onDone: async (unit) => { recorded.push(unit.sliceId); },
  });
  const outcome = run.then(() => 'resolved', (e) => e.message);
  await settle();
  m.calls[0].reject(new Error('disk full'));
  await settle();
  assert.equal(m.calls.length, 2);
  m.calls[1].resolve(ok(1));
  assert.equal(await outcome, 'disk full');
  assert.deepEqual(recorded, ['s1']);
});

test('an empty units list and empty groups finish at once', async () => {
  const r = await runUnits({ units: [[], []], attempt: async () => ok(0), price: () => 1, budget: 1, concurrency: 3, onDone: async () => {} });
  assert.deepEqual(r, { done: 0, spent: 0, stopped: null, errors: 0 });
});

test('a budget already spent before the first unit starts nothing', async () => {
  let called = 0;
  const r = await runUnits({ units: [[u('s0')]], attempt: async () => { called++; return ok(0); }, price: () => 1, budget: 0, concurrency: 3, onDone: async () => {} });
  assert.equal(called, 0);
  assert.equal(r.stopped, 'budget');
  assert.equal(r.done, 0);
});

test('a unit whose onDone is still pending already counts toward spent when deciding to start the next', async () => {
  const m = manual();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const run = runUnits({
    units: [[u('s0')], [u('s1')], [u('s2')]], attempt: m.attempt, price: () => 0.6, budget: 1.0, concurrency: 2,
    onDone: async (unit) => { if (unit.sliceId === 's0') await gate; },
  });
  await settle();
  m.calls[0].resolve(ok(0));
  m.calls[1].resolve(ok(1));
  await settle();
  assert.equal(m.calls.length, 2, 'spent is 1.2 across both, so s2 does not start');
  release();
  const r = await run;
  assert.equal(r.stopped, 'budget');
  assert.equal(r.done, 2);
});

// Budget stop must fail closed: a cost that is not a finite number >= 0 stops the run instead of disabling the check.
for (const [name, bad] of [['undefined', undefined], ['NaN', NaN], ['null', null], ['negative', -1], ['Infinity', Infinity], ['a string', '0.4']]) {
  test(`price returning ${name} stops new starts, lets in-flight units finish and rejects`, async () => {
    const m = manual();
    const recorded = [];
    const units = Array.from({ length: 6 }, (_, i) => [u(`s${i}`)]);
    const run = runUnits({
      units, attempt: m.attempt, price: (unit) => (unit.sliceId === 's0' ? bad : 0.1), budget: 100, concurrency: 2,
      onDone: async (unit) => { recorded.push(unit.sliceId); },
    });
    const outcome = run.then(() => 'resolved', (e) => e.message);
    await settle();
    m.calls[0].resolve(ok(0));
    await settle();
    assert.equal(m.calls.length, 2, 'no unit starts after the bad cost');
    m.calls[1].resolve(ok(1));
    assert.match(await outcome, /cost/);
    assert.equal(m.calls.length, 2);
    assert.deepEqual(recorded, ['s1'], 'the unit with the bad cost is not recorded, the in-flight one is');
  });
}

for (const [name, budget] of [['undefined', undefined], ['NaN', NaN], ['a string', '5'], ['null', null]]) {
  test(`a budget of ${name} is rejected before any unit starts`, async () => {
    let called = 0;
    await assert.rejects(
      runUnits({ units: [[u('s0')]], attempt: async () => { called++; return ok(0); }, price: () => 0.1, budget, concurrency: 3, onDone: async () => {} }),
      /budget/,
    );
    assert.equal(called, 0);
  });
}

for (const [name, concurrency] of [['0', 0], ['-1', -1], ['NaN', NaN], ['1.5', 1.5], ['undefined', undefined]]) {
  test(`a concurrency of ${name} is rejected before any unit starts`, async () => {
    let called = 0;
    await assert.rejects(
      runUnits({ units: [[u('s0')]], attempt: async () => { called++; return ok(0); }, price: () => 0.1, budget: 5, concurrency, onDone: async () => {} }),
      /concurrency/,
    );
    assert.equal(called, 0);
  });
}

test('a thrown SpendStop, from attempt or onDone, stops new starts, records the units in flight and gives stopped spend', async () => {
  for (const from of ['attempt', 'onDone']) {
    const m = manual();
    const recorded = [];
    const stop = new SpendStop({ reason: 'cap', cap: 1, spent: 1 });
    const run = runUnits({
      units: Array.from({ length: 5 }, (_, i) => [u(`s${i}`)]), attempt: m.attempt, price: () => 0.1, budget: 100, concurrency: 3,
      onDone: async (unit) => {
        if (from === 'onDone' && unit.sliceId === 's0') throw stop;
        recorded.push(unit.sliceId);
      },
    });
    await settle();
    assert.equal(m.calls.length, 3);
    if (from === 'attempt') m.calls[0].reject(stop);
    else m.calls[0].resolve(ok(0));
    await settle();
    assert.equal(m.calls.length, 3, 'nothing new starts after a spend stop');
    m.calls[1].resolve(ok(1));
    m.calls[2].resolve(ok(2));
    const r = await run;
    assert.equal(r.stopped, 'spend', from);
    assert.equal(r.spend, stop, from);
    assert.deepEqual(recorded.sort(), ['s1', 's2']);
    assert.equal(r.done, 2);
    assert.equal(r.errors, 0);
  }
});
