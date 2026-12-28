import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpendStop, spendNote } from '../cli/lib/eval-auth.mjs';
import { capLeft, reserve, settle, spendFile, upperBoundUsd, weekOf } from '../cli/lib/eval-spend.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';

const now = () => new Date('2026-12-30T12:00:00Z');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const ledger = (authFile) => readJsonl(spendFile(authFile)).rows;

// A temp eval-auth.json with a weekly cap, or with none when `cap` is null.
function authWith(cap = 1) {
  const file = join(mkdtempSync(join(tmpdir(), 'cm-evspend-')), 'eval-auth.json');
  writeFileSync(file, JSON.stringify({ ...(cap === null ? {} : { paidWeeklyCapUsd: cap }), chain: [{ name: 'key' }] }));
  return file;
}
const hold = (authFile, ref, usd) => reserve({ authFile, usd, ref, entry: 'key', command: 'c', now });

test('spendFile is eval-spend.jsonl beside the auth file', () => {
  assert.equal(spendFile(join('cfg', 'eval-auth.json')), join('cfg', 'eval-spend.jsonl'));
});

test('weekOf is the ISO week in UTC', () => {
  for (const [day, week] of [['2026-12-28', '2026-W53'], ['2027-01-03', '2026-W53'], ['2027-01-04', '2027-W01'], ['2026-01-01', '2026-W01']]) {
    assert.equal(weekOf(new Date(`${day}T00:00:00Z`)), week);
  }
});

test('a reserve that would pass the cap is refused and writes nothing', () => {
  const authFile = authWith(1);
  assert.deepEqual(reserve({ authFile, usd: 0.6, ref: 'r1', entry: 'key', command: 'c', now }), { ok: true });
  assert.deepEqual(reserve({ authFile, usd: 0.6, ref: 'r2', entry: 'key', command: 'c', now }), { ok: false, reason: 'cap', cap: 1, spent: 0.6 });
  assert.equal(readJsonl(spendFile(authFile)).rows.length, 1);
});

test('an amount that is not a number of 0 or more is refused and writes nothing', () => {
  const authFile = authWith(1);
  for (const usd of [NaN, -0.5, Infinity, undefined, null, '0.1']) {
    assert.equal(hold(authFile, 'r1', usd).ok, false, String(usd));
  }
  assert.equal(existsSync(spendFile(authFile)), false);
});

test('capLeft counts the reserve, then the settle in its place, and nothing in the next week; the file is 0600', () => {
  const authFile = authWith(1);
  assert.deepEqual(capLeft({ authFile, now }), { cap: 1, spent: 0, left: 1 });
  hold(authFile, 'r1', 0.6);
  assert.deepEqual(capLeft({ authFile, now }), { cap: 1, spent: 0.6, left: 0.4 });
  settle({ authFile, ref: 'r1', usd: 0.1, now });
  assert.deepEqual(capLeft({ authFile, now }), { cap: 1, spent: 0.1, left: 0.9 });
  settle({ authFile, ref: 'r1', usd: 0.5, now });
  assert.deepEqual(ledger(authFile), [
    { at: '2026-12-30T12:00:00.000Z', week: '2026-W53', kind: 'reserve', ref: 'r1', entry: 'key', command: 'c', usd: 0.6 },
    { at: '2026-12-30T12:00:00.000Z', week: '2026-W53', kind: 'settle', ref: 'r1', entry: 'key', command: 'c', usd: 0.1 },
  ]);
  assert.deepEqual(capLeft({ authFile, now: () => new Date('2027-01-04T00:00:00Z') }), { cap: 1, spent: 0, left: 1 });
  assert.equal(statSync(spendFile(authFile)).mode & 0o777, 0o600);
});

test('with no cap, or no auth file, reserve answers no-cap and creates no file', () => {
  const missing = join(mkdtempSync(join(tmpdir(), 'cm-evspend-')), 'gone', 'eval-auth.json');
  for (const authFile of [authWith(null), missing]) {
    const answer = hold(authFile, 'r1', 0.1);
    assert.equal(answer.ok, false);
    assert.equal(answer.reason, 'no-cap');
    assert.equal(existsSync(spendFile(authFile)), false);
    assert.deepEqual(capLeft({ authFile, now }), { cap: null, spent: 0, left: 0 });
  }
});

test('upperBoundUsd: a token per byte plus the output limit, the cache-write price when cached, halved in a batch, the long tier over its limit', () => {
  const one = { bytes: 1e6, model: 'claude-sonnet-5-6', maxOutput: 1e6 };
  near(upperBoundUsd(one), 12);
  near(upperBoundUsd({ ...one, cached: true }), 12.5);
  near(upperBoundUsd({ ...one, batch: true }), 6);
  near(upperBoundUsd({ bytes: 100001, model: 'claude-haiku-5-5', maxOutput: 0 }), (100001 * 0.5) / 1e6);
  near(upperBoundUsd({ bytes: 100000, model: 'claude-haiku-5-5', maxOutput: 0 }), 0.01);
  assert.throws(() => upperBoundUsd({ ...one, model: 'claude-unknown-9' }), { message: 'no price for model: claude-unknown-9' });
});

test('a ledger with a line that cannot be read counts as no room, stays as it is, and is named', () => {
  const whole = JSON.stringify({ at: '2026-12-30T12:00:00.000Z', week: '2026-W53', kind: 'reserve', ref: 'r0', entry: 'key', command: 'c', usd: 0.1 });
  for (const bad of [whole.slice(0, 40), 'null', '[]', '{"kind":"reserve","ref":"r9","week":"2026-W53","usd":"0.5"}', '{"kind":"other","ref":"r9","usd":1}']) {
    const authFile = authWith(1);
    appendFileSync(spendFile(authFile), `${whole}\n${bad}`);
    const before = readFileSync(spendFile(authFile), 'utf8');
    const answer = hold(authFile, 'r1', 0.1);
    assert.deepEqual(answer, { ok: false, reason: 'cap', cap: 1, spent: null }, bad);
    assert.deepEqual(capLeft({ authFile, now }), { cap: 1, spent: null, left: 0 }, bad);
    assert.equal(readFileSync(spendFile(authFile), 'utf8'), before);
    assert.equal(spendNote(answer, authFile),
      `the spend ledger ${spendFile(authFile)} has a line that cannot be read: no paid call until it is repaired`);
  }
});

test('a last line with no newline does not swallow the line appended after it', () => {
  const authFile = authWith(1);
  hold(authFile, 'r1', 0.1);
  writeFileSync(spendFile(authFile), readFileSync(spendFile(authFile), 'utf8').trimEnd());
  assert.deepEqual(hold(authFile, 'r2', 0.1), { ok: true });
  assert.equal(ledger(authFile).length, 2);
});

test('SpendStop carries reason, cap and spent, and spendNote gives the text of each reason', () => {
  const stop = new SpendStop({ reason: 'cap', cap: 30, spent: 29.123456 });
  assert.ok(stop instanceof Error);
  assert.deepEqual([stop.name, stop.reason, stop.cap, stop.spent], ['SpendStop', 'cap', 30, 29.123456]);
  assert.equal(spendNote(stop, '/x/eval-auth.json'), 'spend cap reached: 29.1235 of 30 USD this week');
  assert.equal(spendNote({ reason: 'no-cap', cap: null, spent: 0 }, '/x/eval-auth.json'), 'no spend cap: set "paidWeeklyCapUsd" in /x/eval-auth.json');
  assert.equal(spendNote(new SpendStop({ reason: 'no-guard' }), '/x/eval-auth.json'), 'a paid entry was reached without a spend guard');
});
