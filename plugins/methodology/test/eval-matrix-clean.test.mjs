import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { redactSecrets } from '../cli/lib/eval-judge.mjs';
import { changedByCleaning, cleanerOf } from '../cli/lib/eval-matrix-clean.mjs';
import { replacePersonal } from '../cli/lib/eval-personal.mjs';

// Invented fixtures only, in a temporary directory that is removed at the end.
const root = mkdtempSync(join(tmpdir(), 'matrix-clean-'));
after(() => rmSync(root, { recursive: true, force: true }));
const put = (file, body) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); return file; };
function store(names) {
  const evals = mkdtempSync(join(root, 'evals-'));
  if (names !== undefined) put(join(evals, 'review', 'names.txt'), names);
  return evals;
}
function kase(prompt, files = {}) {
  const dir = mkdtempSync(join(root, 'case-'));
  for (const [path, body] of Object.entries(files)) put(join(dir, 'files', path), body);
  return { prompt, dir };
}
const NAMES = 'Zelmira Quintanar\n';
const NAMED = 'For Zelmira Quintanar.\n';

test('the cleaner redacts credentials, then replaces the listed names, as the judges do', () => {
  const text = 'Ask Zelmira Quintanar. SAMPLE_TOKEN_PLACEHOLDER=placeholder-value-0000000000';
  const out = cleanerOf(store(NAMES))(text);
  assert.doesNotMatch(out, /Zelmira|Quintanar|placeholder-value/);
  assert.match(out, /SAMPLE_TOKEN_PLACEHOLDER=\[redacted\]$/);
  assert.equal(out, replacePersonal(redactSecrets(text).text, ['Zelmira Quintanar']));
});

test('no names file is an empty list; a list that is there and cannot be read throws', () => {
  assert.equal(cleanerOf(store())(NAMED), NAMED);
  const evals = store();
  mkdirSync(join(evals, 'review', 'names.txt'), { recursive: true });
  assert.throws(() => cleanerOf(evals), { message: 'renders: the names list cannot be read' });
});

test('a case changes when its prompt or any file under files/ does', () => {
  const clean = cleanerOf(store(NAMES));
  assert.equal(changedByCleaning(kase('Add mul.'), clean), false);
  assert.equal(changedByCleaning(kase('Add mul.', { 'brief.md': 'Plain.\n' }), clean), false);
  assert.equal(changedByCleaning(kase(NAMED), clean), true);
  assert.equal(changedByCleaning(kase('Add mul.', { 'brief.md': NAMED }), clean), true);
  assert.equal(changedByCleaning(kase('Add mul.', { 'docs/deep/note.md': NAMED }), clean), true);
});

test('files that cannot be read throw', () => {
  const unread = kase('Add mul.');
  put(join(unread.dir, 'files'), 'a file where the directory should be\n');
  assert.throws(() => changedByCleaning(unread, cleanerOf(store())), { code: 'ENOTDIR' });
});
