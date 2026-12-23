import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseRole, casesDir, loadCases, writeCaseJson } from '../cli/lib/eval-matrix-cases.mjs';
import { sourceRepo } from '../cli/lib/eval-matrix-repos.mjs';

// Invented fixtures only, in a temporary evals directory that is removed at the end.
const root = mkdtempSync(join(tmpdir(), 'eval-matrix-cases-'));
after(() => rmSync(root, { recursive: true, force: true }));

const caseDoc = (id, role, extra = {}) => ({
  v: 1, id, role, dispatchedAt: '2026-12-01T00:00:00Z', repo: '/nowhere', repoName: 'fixture-repo',
  base: 'a'.repeat(40), original: 'b'.repeat(40), prompt: 'Add mul.', hiddenTests: ['test/b.test.mjs'],
  supportFiles: [], testCommand: 'node --test test/b.test.mjs', originalUsd: 0.12, ...extra,
});

function store(name) {
  const evals = join(root, name);
  const cases = casesDir(evals);
  mkdirSync(cases, { recursive: true });
  return { evals, cases };
}

test('casesDir is the replay cases directory of the evals store', () => {
  assert.equal(casesDir('/store/evals'), join('/store/evals', 'replay', 'cases'));
});

test('caseRole maps complex-implementer to tdd-implementer and keeps every other role', () => {
  assert.equal(caseRole('complex-implementer'), 'tdd-implementer');
  assert.equal(caseRole('tdd-implementer'), 'tdd-implementer');
  assert.equal(caseRole('spec-reviewer'), 'spec-reviewer');
});

test('loadCases skips an unreadable case.json, filters by role and sorts by id', () => {
  const { evals, cases } = store('load');
  // The directories are created out of id order, so the sort is what orders them.
  for (const [dir, doc] of [
    ['b', caseDoc('b', 'complex-implementer')],
    ['a', caseDoc('a', 'tdd-implementer')],
    ['d', caseDoc('d', 'spec-reviewer')],
  ]) {
    mkdirSync(join(cases, dir));
    writeFileSync(join(cases, dir, 'case.json'), JSON.stringify(doc));
  }
  mkdirSync(join(cases, 'c'));
  writeFileSync(join(cases, 'c', 'case.json'), '{ not json');
  const got = loadCases(evals, { role: 'tdd-implementer' });
  assert.deepEqual(got.map((c) => c.id), ['a', 'b']);
  assert.equal(got[0].dir, join(cases, 'a'));
  assert.equal(got[1].role, 'complex-implementer');
});

test('loadCases without a role lists every readable case, and an empty store lists none', () => {
  const { evals } = store('all');
  assert.deepEqual(loadCases(evals), []);
  const { evals: filled, cases } = store('all-filled');
  mkdirSync(join(cases, 'x'));
  writeFileSync(join(cases, 'x', 'case.json'), JSON.stringify(caseDoc('x', 'spec-reviewer')));
  assert.deepEqual(loadCases(filled).map((c) => c.id), ['x']);
});

test('writeCaseJson writes the case with mode 0600 and leaves no temporary file', () => {
  const { cases } = store('write');
  const dir = join(cases, 'w1');
  mkdirSync(dir);
  const doc = caseDoc('w1', 'tdd-implementer', { goldModel: 'claude-x', check: 'ok', fair: true, fairWhy: 'why', legacy: { kept: 1 } });
  writeCaseJson(dir, doc);
  assert.equal(statSync(join(dir, 'case.json')).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')), doc);
  assert.deepEqual(readdirSync(dir), ['case.json']);
  writeCaseJson(dir, { ...doc, originalUsd: 0.5 });
  assert.equal(JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')).originalUsd, 0.5);
});

test('sourceRepo of a case whose repository is unlisted and gone is null, not a throw', () => {
  const kase = { repo: join(root, 'gone'), base: 'a'.repeat(40), original: 'b'.repeat(40) };
  assert.equal(sourceRepo(kase, undefined), null);
});
