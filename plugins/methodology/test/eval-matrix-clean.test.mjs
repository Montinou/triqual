import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../cli/lib/eval-judge.mjs';
import { changedByCleaning, cleanerOf, cloneCleanerOf } from '../cli/lib/eval-matrix-clean.mjs';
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

// The clone cleaner: the fixtures of the spec. The placeholder assignments are made-up values; the names are invented.
const LINE = 'SAMPLE_TOKEN_PLACEHOLDER=placeholder-value-0000000000';
const EXPR = 'SAMPLE_TOKEN_PLACEHOLDER = settings.read(first.second.third)';
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'uv.lock', 'poetry.lock'];
const urlWithPassword = (user = 'reader', password = 'pw') => { const url = new URL('https://example.com/pkg'); url.username = user; url.password = password; return url.href; };

test('an expression in source code stays; the same characters in a comment, a string or another file type do not', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  for (const path of ['src/a.ts', 'src/a.mjs', 'src/a.cjs', 'src/a.tsx', 'tool.py']) assert.equal(text(EXPR, path), EXPR, path);
  for (const [line, path] of [[`// ${EXPR}`, 'src/a.ts'], [`run(); // ${EXPR}`, 'src/a.ts'], [`const s = 'x ${EXPR}';`, 'src/a.ts'], [EXPR, 'ci.yaml'], [LINE, 'src/a.ts']]) {
    assert.match(text(line, path), /\[redacted\]/, `${path}: ${line}`);
  }
});

test('each start of a kept expression leaves its line unchanged in a .ts file; a value that starts with ${ stays inside a string', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  const values = ['first.second.third.fourth', 'first(second.third.fourth)', 'first[second.third.fourth]', 'first?.second.third.fourth',
    'first!.second.third.fourth', '$first.second.third.fourth', '<first.second.third.fourth>', '{first.second.third.fourth}',
    '(first.second.third.fourth)', '[first.second.third.fourth]'];
  for (const value of values) {
    const line = `SAMPLE_TOKEN_PLACEHOLDER = ${value}`;
    assert.equal(text(line, 'src/a.ts'), line, value);
  }
  const kept = "const s = 'SAMPLE_TOKEN_PLACEHOLDER=${first.second.third.fourth}';";
  assert.equal(text(kept, 'src/a.ts'), kept);
  assert.match(text("const s = 'SAMPLE_TOKEN_PLACEHOLDER=first.second.third.fourth';", 'src/a.ts'), /\[redacted\]/);
});

test('a run of 16 or more letters and digits, both in it, is redacted in a .ts and a .py file with no quote on its line', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  for (const line of ['SAMPLE_TOKEN_PLACEHOLDER=placeholder.value0000000000000000', 'SAMPLE_TOKEN_PLACEHOLDER=$placeholder0000000000000000']) {
    for (const path of ['src/a.ts', 'tool.py']) assert.match(text(line, path), /\[redacted\]/, `${path}: ${line}`);
  }
});

test('a lockfile, under any directory, keeps its versions, replaces a listed name and redacts a URL password', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  for (const name of LOCKFILES) {
    for (const path of [name, `apps/web/${name}`]) {
      assert.equal(text(LINE, path), LINE, path);
      assert.doesNotMatch(text('Ask Zelmira Quintanar.', path), /Zelmira|Quintanar/, path);
      const url = new URL(text(urlWithPassword(), path));
      assert.deepEqual([url.username, decodeURIComponent(url.password), url.host, url.pathname], ['reader', '[redacted]', 'example.com', '/pkg'], path);
    }
  }
});

test('a URL whose user name ends in a credential word is cleaned as cleanerOf cleans it, in a lockfile and in an unquoted source line', () => {
  const evals = store(NAMES);
  const { text } = cloneCleanerOf(evals);
  const url = urlWithPassword('ci-token', 'made-up-pw');
  for (const name of LOCKFILES) {
    const out = text(url, name);
    assert.doesNotMatch(out, /made/, name);
    assert.equal(out, cleanerOf(evals)(url), name);
  }
  const dotted = urlWithPassword('ci-token', 'made.up-pw');
  assert.doesNotMatch(text(dotted, 'tool.py'), /made/);
  assert.equal(text(dotted, 'tool.py'), cleanerOf(evals)(dotted));
});

test('a value in a comment or in a string is redacted: after a block comment mark, // after a semicolon or a tab, # after a tab, or past an apostrophe in a double-quoted string', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  for (const line of [`run(); /* ${EXPR} */`, `run();\t// ${EXPR}`, `run();// ${EXPR}`, `run();\t# ${EXPR}`, `f("it's", '${EXPR}')`]) {
    assert.match(text(line, 'src/a.ts'), /\[redacted\]/, line);
  }
});

test('a value after a URL, or after a string that is closed, on a code line stays kept', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  const kept = `const u = 'https://example.com'; ${EXPR}`;
  assert.equal(text(kept, 'src/a.ts'), kept);
});

test('a URL password inside a kept expression is still redacted', () => {
  const { text } = cloneCleanerOf(store(NAMES));
  const out = text(`SAMPLE_TOKEN_PLACEHOLDER = settings.read(${urlWithPassword()})`, 'src/a.ts');
  const start = out.indexOf('https://');
  assert.equal(out.slice(0, start), 'SAMPLE_TOKEN_PLACEHOLDER = settings.read(');
  assert.equal(out.at(-1), ')');
  const url = new URL(out.slice(start, -1));
  assert.deepEqual([url.username, decodeURIComponent(url.password), url.host, url.pathname], ['reader', '[redacted]', 'example.com', '/pkg']);
});

test('a text file gives exactly what cleanerOf gives', () => {
  const evals = store(NAMES);
  const { text } = cloneCleanerOf(evals);
  const body = `Ask Zelmira Quintanar. ${LINE}\n${EXPR}\n`;
  assert.equal(text(body, 'docs/notes.md'), cleanerOf(evals)(body));
});

test('hasName is true for a listed name in a path and false for an image name with an at sign', () => {
  const { hasName } = cloneCleanerOf(store(NAMES));
  assert.equal(hasName('docs/Zelmira Quintanar.md'), true);
  assert.equal(hasName('zelmira-quintanar@example.png'), true);
  assert.equal(hasName('img/logo@example.png'), false);
  assert.equal(cloneCleanerOf(store()).hasName('docs/Zelmira Quintanar.md'), false);
});

test('the names list is read once, when the cleaner is made; an unreadable list throws as cleanerOf does', () => {
  const evals = store(NAMES);
  const { text } = cloneCleanerOf(evals);
  rmSync(join(evals, 'review', 'names.txt'));
  assert.doesNotMatch(text('For Zelmira Quintanar.\n', 'docs/a.md'), /Zelmira/);
  const unreadable = store();
  mkdirSync(join(unreadable, 'review', 'names.txt'), { recursive: true });
  assert.throws(() => cloneCleanerOf(unreadable), { message: 'renders: the names list cannot be read' });
});

test('the copy of ASSIGNMENT is the line of eval-judge.mjs', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const line = (file) => readFileSync(join(here, '..', 'cli', 'lib', file), 'utf8').split('\n').find((l) => l.startsWith('const ASSIGNMENT = '));
  assert.match(line('eval-judge.mjs') ?? '', /^const ASSIGNMENT = /);
  assert.equal(line('eval-matrix-clean.mjs'), line('eval-judge.mjs'));
});
