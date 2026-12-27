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
    'one@example.not-a-mailbox.dev@other.example.not-a-mailbox.dev', 'Zelmira Zelmira Quintanar Zelmira', 'quintanar zelmira quintanar', '011 5555-0101 5555-0102',
    'alice@realm@example.not-a-mailbox.dev', 'a@b@c@d@example.not-a-mailbox.dev', 'who%40example.not-a-mailbox.dev', '+15555550100', '+1.555.555.0100',
    '(011)5555-0101', '+1 (555) 555-0100', '1-800-555-0100', '54 911 5555-0100',
    '+1 (555) 555.0100', '(555) 5550100', '(02) 55 55 01 00', '+33\u00a05\u00a055\u00a055\u00a001\u00a000', '555\u2011123\u20114567', 'who%2540example.not-a-mailbox.dev',
    'who@mail_srv.example.not-a-mailbox.dev', 'who@example.Go\u0301mez',
    '+34.555.550.100', '+3355-55-01-00', '(011) 4555-01-00', '++15555550100', '-555-555-0100', '-(555) 555-0100', '+1 555-555-0100 - 555-555-0102',
    '+1\u2009555\u2009555\u20090100', '+1\u2014555\u2014555\u20140100', '555\u2212123\u22124567',
    '(555) 555-0100 1-(555) 555-0102', '(555) 555-0100 (2)', '(100) (200) (300)', 'Call 555-555-0100\u2014ask', '555-555-0100\u2013555-555-0102',
    '555-555-0100\u2014555 555-0102', '555-555-0100 555 555-0102', '54-911 5555 0100', '555-555-0100 3 times',
    '600-555-010 600-555 012(home)', '555 555-0100 555(555) 555-0102', '555-555-0100 3(a)'];
  for (const text of odd) {
    const first = replacePersonal(text, NAMES);
    assert.notEqual(first, text, text);
    assert.equal(replacePersonal(first, NAMES), first, text);
  }
});

test('replacePersonal stays linear on adversarial input', () => {
  const start = Date.now();
  const inputs = ['a'.repeat(400_000), 'a.'.repeat(150_000), 'a@'.repeat(150_000), 'a@b.'.repeat(80_000), '1 '.repeat(150_000), '12-'.repeat(100_000), 'Zelmira '.repeat(40_000), 'zelmira-'.repeat(40_000),
    `${'a'.repeat(64)}@${'a'.repeat(255)}`.repeat(1250), `${'a'.repeat(64)}@${`a.${'b'.repeat(25)}`.repeat(9)}`.repeat(1300),
    'a%40'.repeat(75_000), '+1(.-)'.repeat(50_000), `+1${'(.-)'.repeat(75_000)}`, `Zelmira${' '.repeat(39)}`.repeat(7_500), `Zelmira${'%20'.repeat(100_000)}Quintanar`,
    '%40'.repeat(100_000), 'a@example.cc'.repeat(25_000), `${'a'.repeat(300_000)}@example.cc`, `a@${'.a'.repeat(150_000)}`, `a@${`.${'b'.repeat(25)}`.repeat(11_500)}`,
    `${'a'.repeat(64)}@`.repeat(4600), `x@${'a-'.repeat(150_000)}`,
    '+1 '.repeat(100_000), '(11) '.repeat(60_000), '(555) 5.'.repeat(37_500), '+1\u00a0'.repeat(100_000), '+1.22'.repeat(60_000), '\u20111'.repeat(150_000),
    `(123)${' 1'.repeat(150_000)}`, `+${'12 '.repeat(100_000)}`, '+2026-12-25'.repeat(27_000), '%2540'.repeat(60_000), 'a%2540'.repeat(50_000), `a@${'_a'.repeat(150_000)}`,
    '-(555) 555-0100 '.repeat(18_000), '++15555550100 '.repeat(21_000), `+1${' (22)'.repeat(60_000)}x`, '(42) 4555-01-00 '.repeat(18_000), `+${'12\u3000'.repeat(100_000)}x`,
    '+34.555.550.100 '.repeat(20_000), '+192.168.100.200 '.repeat(20_000), `+${'1'.repeat(300_000)}`, `-${'12-'.repeat(100_000)}`,
    `${'(22)'.repeat(75_000)}x`, `${'(22) '.repeat(60_000)}(22x`, `(22)${'22.'.repeat(90_000)}22x`, '(555) 555-0100 1-(555) 555-0102 '.repeat(9_000),
    '555-555-0100\u2014'.repeat(23_000), `${'(22)2222x'.repeat(33_000)}`,
    `555-555-0100${' 12'.repeat(100_000)}.5`, `555 555-0100 12${'-34'.repeat(100_000)}.5`, '555-555-0100 12-34 '.repeat(15_000),
    '600-555-010 600-555 012(home) '.repeat(10_000), '555 555-0100 555(555) 555-0102 '.repeat(9_000), `555-555-0100${' 12(34)'.repeat(40_000)}`, `555-555-0100${' 1(22) 3'.repeat(35_000)}`,
    `a@example.c${'\u0301'.repeat(300_000)}`, `a@${'.b\u0301'.repeat(100_000)}`, '+@example.bb'.repeat(25_000), `${'+'.repeat(300_000)}@example.bb`,
  ];
  for (const s of inputs) replacePersonal(s, NAMES);
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});

test('in an excerpt, a lone capitalised word of a listed name is replaced; in a whole text it stays', () => {
  const line = 'Berrocal answered first; quintanar in lowercase stays.';
  assert.equal(replacePersonal(line, NAMES), line, 'no whole name, not an excerpt');
  const once = replacePersonal(line, NAMES, { excerpt: true });
  assert.match(once, /^[A-Z][a-z]+ answered first; quintanar in lowercase stays\.$/);
  assert.ok(!once.includes('Berrocal'));
  assert.equal(replacePersonal(once, NAMES, { excerpt: true }), once, 'a made-up word is not replaced again');
  assert.equal(replacePersonal(line, [], { excerpt: true }), line, 'no names listed');
});

// Each shape that is read as a phone: a leading +, an area code in parentheses, or a dash between its groups. Between the
// digits: spaces of any width (also ones that do not break, written here as escapes), dashes of any length and the minus
// sign, parentheses, and a point before a group of two to four digits. After a +, dotted groups of three digits
// and groups that only look like a date are phones too: one group above 255, a month or a day that does not exist.
const PHONES = ['+15555550100', '+5491155550100', '+34 555 55 01 00', '+1.555.555.0100', '+33 5 55 55 01 00', '+54 911 5555-0100', '+1 (555) 555-0100',
  '(011)5555-0101', '(011) 5555-0101', '555-123-4567', '11 5555-0100', '54 911 5555-0100', '1-800-555-0100',
  '+1 555.555.0100', '+1 (555) 555.0100', '+1-555.555.0100', '+44.20.5555.0100', '+54 9 11 5555-0100', '+1 (555) - 555 - 0100', '(555) 555.0100', '(555) 5550100',
  '(11) 95555-0100', '(02) 55 55 01 00', '(011) 15 5555-0100', '1 (555) 555-0100', '+33\u00a05\u00a055\u00a055\u00a001\u00a000', '+33\u202f5\u202f55\u202f55\u202f01\u202f00',
  '+1\u2011555\u2011555\u20110100', '555\u2011123\u20114567', '555\u2013123\u20134567', '(011)\u00a05555\u20110101',
  '+34.555.550.100', '+52.555.555.010', '+351.555.010.055', '+1.555.555.010', '+3355-55-01-00', '+5411-55-55-01-00', '+5255-55-55-0100', '(011) 4555-01-00',
  '+1\u2009555\u2009555\u20090100', '+1\u2007555\u2007555\u20070100', '+1\u3000555\u3000555\u30000100', '+1\u2014555\u2014555\u20140100', '+1\u2212555\u2212555\u22120100',
  '555\u2212123\u22124567', '555\u2014123\u20144567', '(011)\u20095555\u20140101', '+1 555 555 0100 555 0102 555 0104 555 0106'];
const shape = (value) => value.replace(/\d/g, 'd');

test('a number with a sign of being a phone keeps its shape and loses its digits', () => {
  for (const value of PHONES) {
    const out = replacePersonal(value);
    assert.notEqual(out, value, value);
    assert.equal(shape(out), shape(value), value);
  }
  assert.match(replacePersonal('call +54 9 11 5555-0100.'), /^call \+\d\d \d \d\d \d{4}-\d{4}\.$/, 'the final dot stays');
  assert.ok(!replacePersonal('call +54 9 11 5555-0100.').includes('5555-0100'));
});

// Two numbers on one line. Each pair is the same line with other digits everywhere: a made-up number depends on the shape
// alone, so both lines give the same result only when no digit of either number is left.
const TWO = [['+1 555-555-0100 - 555-555-0102', '+2 444-444-9211 - 444-444-9213'], ['(555) 555-0100 - 555-555-0102', '(444) 444-9211 - 444-444-9213'],
  ['+1 (555) 555-0100  (555) 555-0102', '+2 (444) 444-9211  (444) 444-9213'], ['+54 11 5555-0100 - 11 5555-0102', '+43 22 4444-9211 - 22 4444-9213'],
  ['+1 555-555-0100 555-555-0102', '+2 444-444-9211 444-444-9213'], ['call +1 555-555-0100, +1 555-555-0102.', 'call +2 444-444-9211, +2 444-444-9213.'],
  ['+1 555-555-0100 / 555-555-0102', '+2 444-444-9211 / 444-444-9213'], ['(555) 555-0100\n(555) 555-0102', '(444) 444-9211\n(444) 444-9213'],
  // After an area code in parentheses: a second number with its own country code and parentheses, and a count in parentheses.
  ['(555) 555-0100 1-(555) 555-0102', '(444) 444-9211 2-(444) 444-9213'], ['(555) 555-0100 - 1-(555) 555-0102', '(444) 444-9211 - 2-(444) 444-9213'],
  ['(555) 555-0100 1(555) 555-0102', '(444) 444-9211 2(444) 444-9213'], ['(555) 555-0100-(555) 555-0102', '(444) 444-9211-(444) 444-9213'],
  ['(011) 5555-0100 54-(011) 5555-0102', '(022) 4444-9211 43-(022) 4444-9213'], ['(555) 555-0100 (555) 555-0102', '(444) 444-9211 (444) 444-9213'],
  ['office (555) 555-0100 - 1-(555) 555-0102 cell', 'office (444) 444-9211 - 2-(444) 444-9213 cell'], ['(555) 555-0100 (2)', '(444) 444-9211 (3)']];

test('of two numbers on one line no digit is left: every group joined to a number with a sign goes with it', () => {
  for (const [line, other] of TWO) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.equal(replacePersonal(other), out, line);
  }
});

test('with neither sign, a number before a long dash and a word or another number is replaced: only a hyphen right after it says an id', () => {
  for (const [line, other] of [['Call 555-555-0100\u2014ask for the manager.', 'Call 444-444-9211\u2014ask for the manager.'],
    ['My cell is 11 5555-0100\u2014thanks', 'My cell is 22 4444-9211\u2014thanks'], ['1-800-555-0100\u2014toll free', '2-900-444-9211\u2014toll free'],
    ['555-555-0100\u2014555-555-0102', '444-444-9211\u2014444-444-9213'], ['555-555-0100\u2013555-555-0102', '444-444-9211\u2013444-444-9213'],
    ['555-555-0100\u2212ask', '444-444-9211\u2212ask'], ['555\u2011555\u20110100\u2014ask', '444\u2011444\u20119211\u2014ask'],
    // Two numbers a space apart, the second written with long dashes: its first group is not taken for the last of the first.
    ['11 5555\u20110100 555\u2013555\u20110102', '22 4444\u20119211 444\u2013444\u20119213'],
    ['555\u2212555-0100 555\u2014555\u20130102', '444\u2212444-9211 444\u2014444\u20139213']]) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.equal(replacePersonal(other), out, line);
  }
  for (const value of ['555-555-0100-ask', '555-555-0100-555-555-0102', '555-555-0100-x5', '1234-5678-9012-3456', '550e8400-1234-4567-8901-abcdefabcdef']) {
    assert.equal(replacePersonal(value), value, value);
  }
});

test('with neither sign, every group that one space or one dash joins to the three groups goes with them, so a second number after a space or a long dash is replaced whole', () => {
  for (const [line, other] of [['555-555-0100\u2014555 555-0102', '444-444-9211\u2014444 444-9213'], ['555-555-0100\u2014555\u2011555\u20110102', '444-444-9211\u2014444\u2011444\u20119213'],
    ['555\u2013555\u20130100\u2014555\u2013555\u20130102', '444\u2013444\u20139211\u2014444\u2013444\u20139213'], ['555\u2011555\u20110100\u2014555\u2011555\u20110102', '444\u2011444\u20119211\u2014444\u2011444\u20119213'],
    ['11 5555-0100\u2014555 555-0102', '22 4444-9211\u2014444 444-9213'], ['555 555-0100\u2014555 555-0102', '444 444-9211\u2014444 444-9213'],
    ['call 555 555-0100\u2013555 555-0102 today', 'call 444 444-9211\u2013444 444-9213 today'], ['54-911-5555 0100\u2014555-555-0102', '43-822-4444 9211\u2014444-444-9213'],
    // A space apart, the second with a space after its first group; and a range of two numbers before a phone.
    ['555-555-0100 555 555-0102', '444-444-9211 444 444-9213'], ['555 555-0100 555 555-0102', '444 444-9211 444 444-9213'],
    ['rooms 1200-1350 555 555-0100', 'rooms 2311-2461 444 444-9211'],
    // Four groups with a dash only after the first.
    ['54-911 5555 0100', '43-822 4444 9211'],
    // A group right before an area code in parentheses, or before a hyphen and one, is the country code of the number that starts there.
    ['555-555-0100 1-(555) 555-0102', '444-444-9211 2-(444) 444-9213'], ['555-555-0100 1(555) 555-0102', '444-444-9211 2(444) 444-9213']]) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.equal(replacePersonal(other), out, line);
  }
  // A hyphen and a letter right after the last group joined to them say an id: the second number stays, the first is replaced.
  assert.match(replacePersonal('555-555-0100 555-555-0102-ask'), /^\d{3}-\d{3}-\d{4} 555-555-0102-ask$/);
  assert.notEqual(replacePersonal('555-555-0100 555-555-0102-ask').slice(0, 12), '555-555-0100');
  // No group goes with them after a point and a digit, before a letter or when it has five digits or more.
  for (const [value, rest] of [['555-555-0100 12.5 7', ' 12.5 7'], ['555-555-0100 x5', ' x5'], ['555-555-0100 12x', ' 12x'], ['555-555-0100 16384', ' 16384'], ['555-555-0100 192.168.100.200', ' 192.168.100.200']]) {
    const out = replacePersonal(value);
    assert.ok(out.endsWith(rest) && /^\d{3}-\d{3}-\d{4}/.test(out) && !out.startsWith('555-555-0100'), value);
  }
});

test('with neither sign, a group of up to three digits is held back only before an area code in parentheses: before any other parenthesis it goes with the number', () => {
  for (const [line, other] of [['600-555-010 600-555 012(home)', '711-666-121 711-666 123(home)'], ['600-555-010\u2014600-555 012(home)', '711-666-121\u2014711-666 123(home)'],
    ['600-555-010 600-555 012-(home)', '711-666-121 711-666 123-(home)'], ['3 555-010-100 555 010-100(casa)', '4 666-121-211 666 121-211(casa)'],
    ['555\u2013555\u2013010 555\u2013555\u2013010(home)', '666\u2013666\u2013121 666\u2013666\u2013121(home)'],
    // A count or a short number in parentheses is no area code: six digits or more must follow it.
    ['555-555-0100 555-010 100(2)', '444-444-9211 444-121 211(2)'], ['555-555-010 555-555 012(12)', '444-444-121 444-444 123(12)'],
    ['555-555-0100 555-010 100(555) 55555', '444-444-9211 444-121 211(555) 55555']]) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.ok(out.endsWith(line.slice(line.search(/-?\(/))), line);
    assert.equal(replacePersonal(other), out, line);
  }
});

test('with neither sign, a country code of three digits glued to an area code in parentheses is not read as the third group of the number before it', () => {
  for (const [line, other] of [['555 555-0100 555(555) 555-0102', '444 444-9211 444(444) 444-9213'], ['555-555-0100 555-(555) 555-0102', '444-444-9211 444-(444) 444-9213'],
    ['555 555-0100\u2014555(555) 555-0102', '444 444-9211\u2014444(444) 444-9213'], ['11 5555-0100 555(555) 555-0102', '22 4444-9211 444(444) 444-9213'],
    // Six digits after the area code are enough.
    ['555 555-0100 555(555) 555-010', '444 444-9211 444(444) 444-921']]) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.equal(replacePersonal(other), out, line);
  }
});

test('a number that starts an added or a removed line of a diff is replaced, and the sign of the line stays', () => {
  for (const [line, other] of [['++1 555 555 0100', '++2 444 444 9211'], ['++15555550100', '++24444449211'], ['-555-555-0100', '-444-444-9211'], ['-(555) 555-0100', '-(444) 444-9211'],
    ['-11 5555-0100', '-22 4444-9211'], ['@@ -1,2 +1,2 @@\n-555-123-4567\n+555-123-4568\n', '@@ -1,2 +1,2 @@\n-444-012-3456\n+444-012-3457\n']]) {
    const out = replacePersonal(line);
    assert.notEqual(out, line, line);
    assert.equal(shape(out), shape(line), line);
    assert.equal(replacePersonal(other), out, line);
  }
  // No start of a number: a sign after a word character or after another sign (a sum, an increment, the middle of an id).
  for (const value of ['x++15555550100', '+++1 555 555 0100', 'i++ 15555550100', '1+15555550100', 'a-555-555-0100', '--555-555-0100', 'id.-555-555-0100', 'a-(555) 555-0100',
    '-2026-12-25', '-1234-5678-9012-3456', '-550e8400-1234-4567-8901-abcdefabcdef', '@@ -1200,6 +1200,8 @@', '-v1.22.5', '-192.168.100.200']) {
    assert.equal(replacePersonal(value), value, value);
  }
});

test('a made-up number never starts as a date or as a machine address, so a second read finds it whole and leaves it', () => {
  const date = /^\+\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/;
  const octet = '(?:25[0-5]|2[0-4]\\d|[01]?\\d?\\d)';
  const machine = new RegExp(`^\\+${octet}(?:\\.${octet}){3}(?!\\d|\\.\\d)`);
  // For the shape of each of these the first number that the hash picks is such a start (a date, a machine address), which
  // the next read would leave while it replaces the piece after it. Another number is picked. Each pair is the same line
  // with other digits everywhere: the same result for both says that no digit of the line is left.
  for (const [value, other] of [['+3355-55-01-00 11 5555-0100', '+4466-66-12-11 22 6666-1211'], ['+55.55.555.555 555-555-0100', '+66.66.666.666 666-666-1211'],
    ['+55.55.555.555  (555) 555-0100', '+66.66.666.666  (666) 666-1211']]) {
    const once = replacePersonal(value);
    assert.notEqual(once, value, value);
    assert.equal(shape(once), shape(value), value);
    assert.ok(!date.test(once) && !machine.test(once), value);
    assert.equal(replacePersonal(other), once, value);
    assert.equal(replacePersonal(once), once, value);
  }
});

test('digit groups with no sign of a phone stay: ids, ports, sizes, dates, versions, addresses of machines, counts', () => {
  for (const value of ['550e8400-1234-4567-8901-abcdefabcdef', 'CVE-2026-1234-5678', '1234-5678-9012-3456', 'port 8080 8081 8082', 'sizes 100 200 300 400',
    'size 1024 2048 4096', '2026-12-25', '2026-12-25 10:30:00', 'v1.22.5', '192.168.100.200', '1 234 567.89', 'id 1234567890123', '+1.2345678e10',
    '+3.14159265', 'x+15555550100', '2024-2025', 'lines 1200-1350', '5555-0100', '@@ -1,5 +1,7 @@', 'tests 117, pass 117, fail 0',
    // What an added line of a diff can start with, and a number in parentheses before a date or after a name.
    '+1.22.50', '+10.15.20', '+192.168.100.200', '+2026-12-25', '+2026-12-25 release', '+12/25/2026', '+0.125', '+1.5 2.5 3.5 4.5', '+100 files',
    '(42) 2026-12-25', 'f(10) 2000 3000', 'step (3) 1024 2048', '2026-12-25T10:30:00+02:00', '2024\u20132025', 'lines 1200\u20131350',
    // The same at the end of a sentence, a machine address of two-digit groups, and a run of digits too long for a phone.
    '+192.168.100.200.', '+2026-12-25.', '+10.15.20.30', '+255.255.255.255 up', '+1234567890123456', '+1234567890123456 bytes', '(42) 2026-12-25.']) {
    assert.equal(replacePersonal(value), value, value);
  }
});

test('the limits the README names hold: what is not read as a phone, and what is read as one though it is none', () => {
  for (const value of ['555 555 0100', '11 5555 0100', '555.555.0100', '5555550100', 'phone_555-123-4567', '06-12-34-56-78', '555-55-01-00',
    '+49 555/5555-0100', '+54.9.11.5555.0100', '+1.5555550100',
    'tel.(555) 555-0100', '+ 1 555 555 0100', '+(1) 555 555 0100', '+1\t555\t555\t0100', '( 555 ) 555-0100', '555 - 555 - 0100', '555-555-0100-555-555-0102',
    // A country code of one digit and a hyphen before groups joined only by spaces; an area code in parentheses after two groups joined by hyphens.
    // A group of one digit between the country code and the area code, all joined by hyphens.
    '1-800 555 0100', '54-9-(11) 5555-0102', '54-9-11-5555-0100',
    '+44.20.55.55', '+2012-10-15', 'tel-555-123-4567', 'fax+15555550100', '--555-123-4567',
    // Letters or a point and one digit glued after the number; and a phone whose first groups read as a machine address or a date.
    '+1 555-555-0102x5', '(555) 555-0102x5', '555-555-0102x5', '555-555-0100.5', '+44.20.55.55-0100', '+34.91.55.55 01 00', '+5411-10-15-0100']) assert.equal(replacePersonal(value), value, value);
  // Of a number glued to letters only the last group stays when the groups before it are enough for the sign.
  assert.match(replacePersonal('+54 11 5555-0102x5'), /^\+\d\d \d\d \d{4}-0102x5$/);
  assert.notEqual(replacePersonal('+54 11 5555-0102x5').slice(0, 11), '+54 11 5555');
  // A number without a + right after another number and a hyphen stays; the first one is replaced.
  assert.match(replacePersonal('555-555-0100-(555) 555-0102'), /^\d{3}-\d{3}-\d{4}-\(555\) 555-0102$/);
  assert.notEqual(replacePersonal('555-555-0100-(555) 555-0102').slice(0, 12), '555-555-0100');
  // So does one glued to it, and one whose country code of three digits is the third group of what stands before it.
  assert.match(replacePersonal('555-555-010(555) 555-0102'), /^\d{3}-\d{3}-\d{3}\(555\) 555-0102$/);
  assert.notEqual(replacePersonal('555-555-010(555) 555-0102').slice(0, 11), '555-555-010');
  assert.match(replacePersonal('555-555 555(555) 555-0102'), /^\d{3}-\d{3} \d{3}\(555\) 555-0102$/);
  // Of a second number with a space after its first group and the ending of an id, the last two groups stay.
  assert.match(replacePersonal('555-555-0100 555 555-0102-ask'), /^\d{3}-\d{3}-\d{4} \d{3} 555-0102-ask$/);
  assert.notEqual(replacePersonal('555-555-0100 555 555-0102-ask').slice(0, 16), '555-555-0100 555');
  // Of a number with a group of one digit between its country code and its area code, joined by spaces, the country code stays.
  assert.match(replacePersonal('54 9 11 5555-0100'), /^54 \d \d{2} \d{4}-\d{4}$/);
  assert.notEqual(replacePersonal('54 9 11 5555-0100').slice(3), '9 11 5555-0100');
  assert.match(replacePersonal('54 9 (11) 5555-0102'), /^54 \d \(\d{2}\) \d{4}-\d{4}$/);
  assert.notEqual(replacePersonal('54 9 (11) 5555-0102').slice(3), '9 (11) 5555-0102');
  // A group that is not joined for standing before an area code in parentheses stays when what starts there is then not
  // read as a number: a date follows the parenthesis, or the number stays whole by its ending.
  assert.match(replacePersonal('600-555-010 600-555 012(42) 2026-12-25'), /^\d{3}-\d{3}-\d{3} \d{3}-\d{3} 012\(42\) 2026-12-25$/);
  assert.notEqual(replacePersonal('600-555-010 600-555 012(42) 2026-12-25').slice(0, 19), '600-555-010 600-555');
  assert.match(replacePersonal('555-555-0100 555(555) 555-0102x5'), /^\d{3}-\d{3}-\d{4} 555\(555\) 555-0102x5$/);
  assert.notEqual(replacePersonal('555-555-0100 555(555) 555-0102x5').slice(0, 12), '555-555-0100');
  for (const value of ['+1234567890 rows', '+10 20 30 40 50', '+10.25 20.50 30.75', '(2019) 123 456 789', 'lines 1200-1350 2400', 'order 123-456-789',
    '+2026-13-45', '+2026-00-10', '+999.168.100.200', '(2019) 2026-13-45', '+1 555-555-0100 - 3 items',
    'peer (1024) 192.168.100.200', 'pid (1234) 1790000000000 up', '(100) (200) (300)', 'see (x,-555-123-4567)']) {
    const out = replacePersonal(value);
    assert.notEqual(out, value, value);
    assert.equal(shape(out), shape(value), value);
  }
  // With neither sign, what one space or one dash joins after the three groups is rewritten with them: a count, a date, more sizes.
  for (const [value, other] of [['555-555-0100 3 times', '444-444-9211 4 times'], ['555-555-0100 2026-12-25', '444-444-9211 1915-01-14'], ['555-555-0100 10 20', '444-444-9211 21 31'],
    // Also a count right before a parenthesis that opens no area code.
    ['555-555-0100 3(a)', '444-444-9211 4(a)'],
    ['100-200 300 400 500', '211-311 411 511 611']]) {
    const out = replacePersonal(value);
    assert.notEqual(out, value, value);
    assert.equal(shape(out), shape(value), value);
    assert.equal(replacePersonal(other), out, value);
  }
});

const MADE = '[a-z]+\\.[a-z]+\\d\\d';
const DOMAIN = 'example\\.(?:com|org|net)';
const made = (before, after, at = '@') => new RegExp(`^${before}${MADE}${at}${DOMAIN}${after}$`);

test('of what a cut went through, the pieces the README names stay and the whole words of a name are replaced', () => {
  // A reference quote and a note are cut to a length: the cut can go through a name, an address or a phone.
  const cut = replacePersonal('then asked Zelmira Quint', NAMES, { excerpt: true });
  assert.match(cut, /^then asked \p{Lu}\p{L}+ Quint$/u, 'the cut word stays');
  assert.ok(!cut.includes('Zelmira'), 'the whole word is replaced');
  for (const piece of ['mail zelmira.quint', 'mail zelmira.q@exam', 'mail zelmira.q@example.n', 'call +54 911 5', 'call (011) 5555-0', 'call 11 5555-01']) {
    assert.equal(replacePersonal(piece, NAMES, { excerpt: true }), piece, piece);
  }
  // Cut after two letters of the host's suffix, an address is still found; with 8 digits left, so is a number with a +.
  for (const piece of ['mail zelmira.q@example.no', 'call +54 911 555']) assert.notEqual(replacePersonal(piece, NAMES, { excerpt: true }), piece, piece);
});

test('an address is replaced whole: with accents, with %40, with more than one @', () => {
  assert.match(replacePersonal('write zélmira.q@example.not-a-mailbox.dev now'), made('write ', ' now'));
  assert.match(replacePersonal('write peña@example.not-a-mailbox.dev now'), made('write ', ' now'));
  assert.match(replacePersonal('write zel.q@example.peñasco.dev now'), made('write ', ' now'));
  const query = replacePersonal('https://example.org/x?e=zel.q%40example.not-a-mailbox.dev&n=1');
  assert.match(query, made('https://example\\.org/x\\?e=', '&n=1', '%40'));
  assert.equal(replacePersonal('zel.q@example.not-a-mailbox.dev').replace('@', '%40'), replacePersonal('zel.q%40example.not-a-mailbox.dev'), 'the same address, the same made-up one');
  const chain = replacePersonal('to alice@realm@example.not-a-mailbox.dev now');
  assert.match(chain, made('to ', ' now'));
  assert.equal(replacePersonal(chain), chain);
  const [first, second, ...rest] = replacePersonal('zel.q@example.not-a-mailbox.dev,ana.b@example.not-a-mailbox.dev').split(',');
  assert.equal(rest.length, 0);
  assert.match(first, made('', ''));
  assert.match(second, made('', ''));
  assert.notEqual(first, second);
  const kept = 'git@github.com:org/repo.git zel@example.org pkg@1.2.3';
  assert.equal(replacePersonal(kept), kept);
});

test('nothing of an address is left when more address characters or another separator follow it', () => {
  const D = 'example.not-a-mailbox.dev';
  const texts = [`zel.q@${D}@x`, `ana.b@${D}@example.com`, `zel.q@${D}.....@x`, Array.from({ length: 8 }, (_, i) => `zel.q${i}%40${D}`).join('%2C'),
    `${'x'.repeat(100)}@${D}`, `q=see%20zel.q%40${D}`];
  for (const text of texts) {
    const once = replacePersonal(text);
    assert.ok(!/not-a-mailbox|zel|ana\.b|xxx/i.test(once), `${text} -> ${once}`);
    assert.equal(replacePersonal(once), once, text);
  }
  assert.ok(replacePersonal(`zel.q@${D}@x`).endsWith('@x'), 'what follows the last host stays');
  assert.ok(replacePersonal(`write to zel.q@${D}.`).endsWith('.'), 'the point that ends the sentence stays');
});

test('an address glued to any other address characters is replaced whole', () => {
  const junk = ['q', 'Q', '7', '.', '-', '_', '+', '%', '@', '%40', '%2C', 'q.qq', '@q', 'q@', ' ', ',', '<', '='];
  const after = ['', ' ', ',', '.', '-', '_', '7', '%2C', '@q', '.qq', '>', ':', '/'];
  let seed = 12345;
  const pick = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let left = 0;
  let first = '';
  for (let i = 0; i < 5000; i += 1) {
    let text = '';
    for (let k = pick(6); k > 0; k -= 1) text += junk[pick(junk.length)];
    text += `mkrlocal.w${pick(4) === 0 ? '%40' : '@'}example.mkrdomain.dev${after[pick(after.length)]}`;
    for (let k = pick(5); k > 0; k -= 1) text += junk[pick(junk.length)];
    const once = replacePersonal(text);
    if (/mkrlocal|mkrdomain/.test(once)) { left += 1; first ||= `${text} -> ${once}`; }
    assert.equal(replacePersonal(once), once, text);
  }
  assert.equal(left, 0, `${left} of 5000 left, the first: ${first}`);
});

test('a run with no address in it stays: a decorator, a scoped package, an encoded scope, reserved hosts, a git remote, a redacted credential', () => {
  for (const text of ['@app.route("/x")', '@pytest.fixture', '@scope/pkg@1.2.3', '%40types%2Fnode', 'a%40example.com%2Cb%40example.org', 'ssh://git@example.host.dev/org/repo.git',
    '[redacted]@example.not-a-mailbox.dev:5432/app', 'user@localhost', 'price 5 @ 3.50 each', 'image@sha256:abc']) assert.equal(replacePersonal(text, NAMES), text);
});

test('a run with no letter or digit before the separator stays: a decorator or a git remote on an added or removed line of a diff', () => {
  // The decorators are of an invented module named example.
  for (const text of ['+@example.fixture', '-@example.route("/x")', '+@example.mark.parametrize("a", [1])', '-+@example.fixture', '_@example.fixture', '100%2540',
    '+git@example.host.dev:org/repo.git', '-git@example.host.dev:org/repo.git']) assert.equal(replacePersonal(text, NAMES), text, text);
  assert.match(replacePersonal('+zel.q@example.not-a-mailbox.dev'), made('', ''), 'an address on an added line is still replaced, with its sign');
});

test('an address is found with a last label in another script or with an accent as a separate mark, a host with an underscore, a separator encoded twice', () => {
  const D = 'example.not-a-mailbox.dev';
  const listed = ['Ana Gómez'];
  for (const text of ['who@example.भारत', `who@mail_srv.${D}`, `who%2540${D}`, 'who@example.Go\u0301mez', `who@example.${'q'.repeat(30)}`]) {
    for (const options of [undefined, { excerpt: true }]) {
      const once = replacePersonal(text, listed, options);
      assert.match(once, made('', '', '(?:@|%2540)'), text);
      assert.equal(replacePersonal(once, listed, options), once, text);
    }
  }
  assert.match(replacePersonal(`q=who%2540${D}&n=1`), made('q=', '&n=1', '%2540'));
});

const LONG = ['Zelmira Marisol Quintanar', "Anselmo O'Brien"];

test('a whole name is found surname first, in every rotation and across the marks that join words', () => {
  for (const value of ['Quintanar, Zelmira Marisol', 'Quintanar Zelmira Marisol', 'Marisol Quintanar Zelmira', 'Zelmira%20Marisol%20Quintanar',
    'Zelmira+Marisol+Quintanar', 'zelmira/marisol/quintanar', '**Zelmira** Marisol Quintanar', 'Zelmira Marisol\n    Quintanar', "Anselmo O'Brien",
    'Anselmo O\u2019Brien']) {
    const out = replacePersonal(value, LONG);
    assert.ok(!/zelmira|marisol|quintanar|anselmo|brien/i.test(out), `${JSON.stringify(value)} -> ${JSON.stringify(out)}`);
    assert.equal(replacePersonal(out, LONG), out, value);
  }
  const far = `zelmira${' '.repeat(41)}marisol quintanar`;
  assert.equal(replacePersonal(far, LONG), far, 'more than 40 characters between two words');
});
