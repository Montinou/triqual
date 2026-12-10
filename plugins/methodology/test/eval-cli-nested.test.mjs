import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../cli/eval.mjs';

// cli/eval-plan-review.mjs exists and cli/eval-plan.mjs does not: `plan review` is the two-word form of `plan-review`.
async function run(argv) {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } } });
  return { code, out, err };
}

test('eval plan review --help runs eval-plan-review.mjs', async () => {
  const r = await run(['plan', 'review', '--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /plan-review/);
});

test('eval plan alone lists the two-word commands under it with their SUMMARY', async () => {
  const r = await run(['plan']);
  assert.equal(r.code, 0);
  assert.match(r.out, /plan review\s+record a plan-review/);
});

test('eval plan --help lists them too', async () => {
  const r = await run(['plan', '--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /plan review/);
});

test('an unknown second word is a usage error', async () => {
  const r = await run(['plan', 'nope']);
  assert.equal(r.code, 2);
  assert.match(r.err, /unknown command/);
});

test('a second word that is not a plain word is refused', async () => {
  assert.equal((await run(['plan', '../x'])).code, 2);
  assert.equal((await run(['plan', 'review/../x'])).code, 2);
});

test('the one-word form still works', async () => {
  const r = await run(['plan-review', '--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /plan-review/);
});
