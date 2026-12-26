import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replacePersonal } from '../cli/lib/eval-personal.mjs';

// Every value here is invented: the addresses sit at a domain that names itself as an example and as no mailbox, the names
// are made up.
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RESERVED = /@example\.(?:com|org|net)$/;
const NAMES = ['Zelmira Quintanar', 'Odalys Berrocal'];

test('an email address is replaced by a made-up one at a reserved domain, and the same address by the same one', () => {
  const out = replacePersonal('ask Invented.Person+qa7@example.not-a-mailbox.dev, then invented.person+qa7@EXAMPLE.NOT-A-MAILBOX.dev again; cc other.one@example.not-a-mailbox.dev.');
  const found = out.match(ADDRESS);
  assert.equal(found.length, 3);
  for (const a of found) assert.match(a, RESERVED);
  assert.equal(found[0], found[1], 'the same address, whatever its case');
  assert.notEqual(found[0], found[2], 'another address');
  assert.ok(!/not-a-mailbox|invented|other\.one|qa7/i.test(out), 'nothing of the addresses is left');
  assert.match(out, /^ask \S+, then \S+ again; cc \S+\.$/, 'the text around them stays');
  assert.match(found[0], /^[a-z]+\.[a-z]+\d\d@/, 'a given name, a surname and two digits');
});

test('an address at a reserved domain and a git remote stay as they are', () => {
  const text = 'someone@example.com x@example.example.org y@host.test z@mail.invalid w@name.example git@github.com:owner/repo.git';
  assert.equal(replacePersonal(text), text);
});

test('a phone-like number keeps its shape and loses its digits; a date, a version and an id stay', () => {
  const out = replacePersonal('call +54 911 5555-0100 or (011) 5555-0101; build 2026-12-24, version 10.2.33, id 7f3a-22, port 8080, sum 1 234 567.89. Ring 011 5555-0102.');
  assert.match(out, /^call \+[1-9]\d \d{3} \d{4}-\d{4} or \(\d{3}\) \d{4}-\d{4}; build 2026-12-24, version 10\.2\.33, id 7f3a-22, port 8080, sum 1 234 567\.89\. Ring \d{3} \d{4}-\d{4}\.$/);
  assert.ok(!out.includes('5555') && !out.includes('911'), 'also the number a sentence ends with');
});

test('a listed name is replaced whole, however it is joined, cased, accented or ordered', () => {
  const out = replacePersonal('Zelmira Quintanar, zelmira-quintanar, ZELMIRA_QUINTANAR, zelmira.quintanar, zelmiraQuintanar, Zélmira Quintanár and Quintanar, Zelmira', NAMES);
  assert.ok(!/z[eé]lmira|quintan[aá]r/i.test(out), 'nothing of the name is left');
  const m = out.match(/^([A-Z][a-z]+) ([A-Z][a-z]+), ([a-z]+)-([a-z]+), ([A-Z]+)_([A-Z]+), ([a-z]+)\.([a-z]+), ([a-z]+)([A-Z][a-z]+), ([A-Z][a-z]+) ([A-Z][a-z]+) and ([A-Z][a-z]+), ([A-Z][a-z]+)$/);
  assert.ok(m, 'the separators and the case of each word are kept');
  const [given, surname] = [m[1].toLowerCase(), m[2].toLowerCase()];
  assert.deepEqual([m[3], m[4]], [given, surname]);
  assert.deepEqual([m[5].toLowerCase(), m[6].toLowerCase()], [given, surname]);
  assert.deepEqual([m[7], m[8]], [given, surname]);
  assert.deepEqual([m[9], m[10].toLowerCase()], [given, surname]);
  assert.deepEqual([m[11].toLowerCase(), m[12].toLowerCase()], [given, surname]);
  assert.deepEqual([m[13].toLowerCase(), m[14].toLowerCase()], [surname, given], 'surname first');
});

test('two listed people get two different made-up names', () => {
  const out = replacePersonal('Zelmira Quintanar met Odalys Berrocal', NAMES);
  const m = out.match(/^([A-Z][a-z]+) ([A-Z][a-z]+) met ([A-Z][a-z]+) ([A-Z][a-z]+)$/);
  assert.ok(m);
  assert.notEqual(m[1], m[3]);
  assert.notEqual(m[2], m[4]);
});

test('in a text where a listed name stands whole, each word of every listed name that starts with a capital is replaced', () => {
  const out = replacePersonal('Interview with Odalys Berrocal. Odalys answered first; BERROCAL scored 4, Zelmira 3. The word berrocal in lowercase stays.', NAMES);
  assert.ok(!/Odalys|Berrocal|BERROCAL|Zelmira/.test(out), 'also the word of a listed name that is not whole in this text');
  assert.ok(out.endsWith('The word berrocal in lowercase stays.'), 'a lowercase word');
  const [, given, surname] = out.match(/^Interview with ([A-Z][a-z]+) ([A-Z][a-z]+)\./);
  const other = out.match(new RegExp(`${given} answered first; ${surname.toUpperCase()} scored 4, ([A-Z][a-z]+) 3\\.`));
  assert.ok(other, 'the same made-up words, in the case of each word');
  assert.notEqual(other[1], given, 'another listed person, another made-up name');
  const alone = 'Odalys answered first; Berrocal scored 4.';
  assert.equal(replacePersonal(alone, NAMES), alone, 'no whole name in this text');
});

test('a line of one word is a name too: that word is replaced wherever it stands, in any case', () => {
  const out = replacePersonal('Ask Zelmira about it; see zelmira-notes.md and ZELMIRA_PLAN.', ['Zelmira']);
  assert.ok(!/zelmira/i.test(out), out);
  assert.match(out, /^Ask [A-Z][a-z]+ about it; see [a-z]+-notes\.md and [A-Z]+_PLAN\.$/);
});

test('without a list no name is replaced, and a name that is not listed stays', () => {
  assert.equal(replacePersonal('Zelmira Quintanar'), 'Zelmira Quintanar');
  assert.equal(replacePersonal('Nobody Listed here', NAMES), 'Nobody Listed here');
  assert.equal(replacePersonal('Zelmiras Quintanarium', NAMES), 'Zelmiras Quintanarium', 'a longer word is another word');
});

test('a made-up name never uses a listed word', () => {
  const first = replacePersonal('Zelmira Quintanar', ['Zelmira Quintanar']);
  const [given, surname] = first.split(' ');
  const out = replacePersonal('Zelmira Quintanar', ['Zelmira Quintanar', `${given} ${surname}`]);
  assert.match(out, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
  assert.ok(!out.includes(given) && !out.includes(surname) && !/zelmira|quintanar/i.test(out));
});

test('applying it twice changes nothing more', () => {
  const text = 'Zelmira Quintanar <zelmira.quintanar@example.not-a-mailbox.dev>, +54 911 5555-0100; Zelmira asked Odalys Berrocal (odalys_berrocal) to call 011 5555-0101. QUINTANAR agreed.';
  const once = replacePersonal(text, NAMES);
  assert.notEqual(once, text);
  assert.ok(!/zelmira|quintanar|odalys|berrocal|not-a-mailbox|5555/i.test(once));
  assert.equal(replacePersonal(once, NAMES), once);
  // Shapes at the edge of what the patterns read: a last label longer than a top-level name, a local part longer than one,
  // an address followed by a digit or a dash, two addresses run together, a name twice in a row.
  const odd = [`who@example.co.${'a'.repeat(27)}`, `${'x'.repeat(100)}@example.not-a-mailbox.dev`, 'who@example.not-a-mailbox.dev7', 'who@example.not-a-mailbox.dev-1',
    'one@example.not-a-mailbox.dev@other.example.not-a-mailbox.dev', 'Zelmira Zelmira Quintanar Zelmira', 'quintanar zelmira quintanar', '011 5555-0101 5555-0102'];
  for (const text of odd) {
    const first = replacePersonal(text, NAMES);
    assert.notEqual(first, text, text);
    assert.equal(replacePersonal(first, NAMES), first, text);
  }
});

test('replacePersonal stays linear on adversarial input', () => {
  const start = Date.now();
  const inputs = ['a'.repeat(400_000), 'a.'.repeat(150_000), 'a@'.repeat(150_000), 'a@b.'.repeat(80_000), '1 '.repeat(150_000), '12-'.repeat(100_000), 'Zelmira '.repeat(40_000), 'zelmira-'.repeat(40_000),
    `${'a'.repeat(64)}@${'a'.repeat(255)}`.repeat(1250), `${'a'.repeat(64)}@${`a.${'b'.repeat(25)}`.repeat(9)}`.repeat(1300)];
  for (const s of inputs) replacePersonal(s, NAMES);
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});
