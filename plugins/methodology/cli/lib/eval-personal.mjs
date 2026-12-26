// Personal data in the text a model reads: email addresses, phone-like numbers and the names of a local list are replaced
// by made-up values of the same shape. A made-up value is picked by a hash, so the same text always gives the same result,
// and it is never replaced again: applying replacePersonal twice changes nothing more. node: built-ins only.
import { createHash } from 'node:crypto';

// The words a made-up name or address is built from. A word that is also a listed word is never used.
const GIVEN = ['lucia', 'mateo', 'sofia', 'diego', 'elena', 'bruno', 'carla', 'hugo', 'ines', 'pablo', 'nora', 'ivan', 'olga', 'raul',
  'vera', 'tomas', 'alma', 'dario', 'emma', 'felix', 'gala', 'jorge', 'lara', 'marco', 'nadia', 'oscar', 'paula', 'rene', 'sara', 'teo',
  'irene', 'victor', 'abril', 'bautista', 'celia', 'dante', 'eva', 'fabian', 'greta', 'hector', 'julia', 'kevin', 'lidia', 'martin',
  'noelia', 'omar', 'pilar', 'ramiro'];
const SURNAME = ['romero', 'vega', 'molina', 'castro', 'ortiz', 'rubio', 'marin', 'soto', 'nunez', 'iglesias', 'medina', 'garrido',
  'cortes', 'lozano', 'cano', 'prieto', 'pascual', 'herrero', 'montero', 'hidalgo', 'gallego', 'crespo', 'vidal', 'mora', 'soler',
  'roman', 'pastor', 'saez', 'velasco', 'moya', 'bravo', 'rojas', 'aguilar', 'benitez', 'campos', 'duran', 'esteban', 'fuentes',
  'gimenez', 'herrera', 'ibanez', 'jimenez', 'leon', 'mendez', 'navarro', 'ochoa', 'pena', 'quintero'];

const digest = (kind, value) => createHash('sha256').update(`${kind}:${value}`).digest();

// An address is looked for in a run of address characters that holds a separator: an at sign, %40 (an address in a query
// string) or %2540 (one encoded twice). The run is read whole, so nothing of a long local part, of a chain of several at
// signs or of a list of addresses joined by other address characters is left beside the made-up address. Letters with
// accents count.
const RUN = /[\p{L}\p{M}\p{N}._%+@-]+/gu;
const SEPARATOR = /(@|%40|%2540)/;
// What follows a separator when it is a domain: its labels and a last one of two letters or more (a letter with its marks is
// one), the longest that ends there. A domain never ends inside a run of letters.
const DOMAIN = /^[\p{L}\p{M}\p{N}._-]+\.\p{L}[\p{L}\p{M}]+(?![\p{L}\p{M}])/u;
// Domains no real mailbox has (RFC 2606 and RFC 6761): what a made-up address uses, and what is left as it stands.
const RESERVED = /(?:^|\.)(?:example\.(?:com|org|net)|test|example|invalid|localhost)$/;
const DOMAINS = ['example.com', 'example.org', 'example.net'];
// Digits are read as a phone only with a sign of one: a leading `+`, an area code in parentheses or a dash between two
// groups. So ports, sizes, sums, dates, versions and most ids stay. A number that goes on after a point (1 234 567.89) is
// no phone; the point that ends a sentence is none of the number.
const SPACE = String.raw` \u00a0\u202f`; // a space, also the two that do not break
const DASH = String.raw`\-\u2010-\u2013`; // a dash, also the hyphens and the en dash
// Between two digits: up to three of the marks, or up to two and a point before a group of two to four digits (so a
// decimal is no phone).
const gap = (marks) => String.raw`(?:[${marks}]{0,3}|[${marks}]{0,2}\.(?=\d{2,4}(?!\d)))`;
const ISO_DATE = String.raw`\d{4}-\d{2}-\d{2}(?!\d)`;
const PHONE = new RegExp([
  // + and 8 to 15 digits; not a date written year first and not four dotted groups of up to three digits (a machine
  // address), which an added line of a diff can start with.
  String.raw`(?<![\w+])\+(?!${ISO_DATE}|\d{1,3}(?:\.\d{1,3}){3}(?![.\d]))\d(?:${gap(`${SPACE}${DASH}()`)}\d){7,14}(?!\w|\.\d)`,
  // No +: an area code in parentheses and 6 to 10 digits after it.
  String.raw`(?<![\w.-])(?:\d{1,3}[${SPACE}${DASH}]?)?\(\d{2,5}\)(?![${SPACE}]?${ISO_DATE})(?:${gap(`${SPACE}${DASH}`)}\d){6,10}(?!\w|\.\d)`,
  // No +: three groups (or four, the first of up to three digits) with a dash among them.
  String.raw`(?<![\w.-])(?:\d{1,3}[${SPACE}${DASH}]?)?(?:\d{2,4}[${DASH}]\d{3,4}[${SPACE}${DASH}]|\d{2,4}[${SPACE}]\d{3,4}[${DASH}])\d{3,4}(?![${DASH}]?\w|\.\d)`,
].join('|'), 'g');

// A run with an address in it: everything up to the end of its last domain becomes one made-up address,
// given.surname<two digits> at example.<com|org|net>, picked by what it replaces in lowercase and written with the
// separator the run had there. What follows the last domain stays. A run stays as it is when it holds no domain, when all
// its domains are reserved (so a made-up address is never replaced again), when no letter or digit stands before the
// separator (a decorator, also on an added or removed line of a diff; a scoped package) and when it is a git remote (git at
// a host, also after the sign of a diff line).
const SIGNS = /^[^\p{L}\p{N}]+/u;
function fakeAddress(run, pools) {
  const parts = run.split(SEPARATOR); // piece, separator, piece, separator, piece...
  let at = parts[0].length;
  let last = null;
  let real = false;
  for (let i = 2; i < parts.length; i += 2) {
    const domain = DOMAIN.exec(parts[i])?.[0];
    if (domain !== undefined) {
      last = { local: at, separator: parts[i - 1], domain, end: at + parts[i - 1].length + domain.length };
      real ||= !RESERVED.test(domain.toLowerCase());
    }
    at += parts[i - 1].length + parts[i].length;
  }
  if (!real) return run;
  const local = run.slice(0, last.local).toLowerCase();
  const word = local.replace(SIGNS, '');
  if (word === '' || word === 'git') return run;
  const h = digest('email', `${local}@${last.domain.toLowerCase()}`);
  const given = pools.given[h.readUInt16BE(0) % pools.given.length];
  const surname = pools.surname[h.readUInt16BE(2) % pools.surname.length];
  return `${given}.${surname}${10 + (h[4] % 90)}${last.separator}${DOMAINS[h[5] % DOMAINS.length]}${run.slice(last.end)}`;
}

// The same shape with other digits, picked by the shape alone: every number of one shape becomes the same number, which is
// what makes the result stay as it is when it is read again.
function fakePhone(number) {
  const h = digest('phone', number.replace(/\d/g, 'd'));
  let i = 0;
  return number.replace(/\d/g, () => { const byte = h[i % h.length]; i += 1; return String(i === 1 ? 1 + (byte % 9) : byte % 10); });
}

const ASCII = /^[\x00-\x7f]*$/;
// A word as the list is compared: without accents (so a name taken from a folder name finds its accented spelling) and in
// lowercase.
const fold = (s) => (ASCII.test(s) ? s : s.normalize('NFD').replace(/\p{M}/gu, '')).toLowerCase();
const LETTERS = /\p{L}[\p{L}\p{M}]*/gu;
// What may stand between two words of a whole name, at most GAP_MAX characters in all: any white space (also a line break
// and the indentation after it) and up to three of , . _ - ' ’ + / * or %20, as in `ana-ruiz`, `Ruiz, Ana`, `**Ana** Ruiz`,
// `O'Brien`, `ana%20ruiz`.
const GAP_MAX = 40;
const GAP = /^\s*(?:(?:[,._'\u2019+\/*-]|%20)\s*){0,3}$/;
const SINGLE_MIN = 3;

const isUpper = (s) => s !== s.toLowerCase();
// `word` in the case of `like`: all capitals, a first capital, or lowercase.
function cased(word, like) {
  if (like.length > 1 && like === like.toUpperCase() && isUpper(like)) return word.toUpperCase();
  return isUpper(like[0]) ? word[0].toUpperCase() + word.slice(1) : word;
}

// The made-up word of every listed word: a given name for the first word of a name, a surname for the others. Two listed
// words get two different made-up words while the pool lasts (after that a made-up word is used again).
function assign(words, pool, fakes) {
  const used = new Set();
  for (const word of [...words].sort()) {
    if (fakes.has(word)) continue;
    let at = digest('name', word).readUInt16BE(0) % pool.length;
    for (let tries = 0; tries < pool.length && used.has(at); tries += 1) at = (at + 1) % pool.length;
    used.add(at);
    fakes.set(word, pool[at]);
  }
}

// What the names pass needs of the list: the pools without the listed words, the word sequences a whole name is found by
// (in the listed order, in every rotation of it, as when surnames come first, and in reverse), the made-up word of each
// listed word, and the words replaced one by one.
function nameTable(names) {
  const listed = [];
  for (const name of Array.isArray(names) ? names : []) {
    const words = fold(String(name)).match(/\p{L}+/gu);
    if (words !== null) listed.push(words);
  }
  const all = new Set(listed.flat());
  const without = (pool) => { const left = pool.filter((w) => !all.has(w)); return left.length > 0 ? left : pool; };
  const pools = { given: without(GIVEN), surname: without(SURNAME) };
  const fakes = new Map();
  assign(new Set(listed.map((w) => w[0])), pools.given, fakes);
  assign(all, pools.surname, fakes);
  const byFirst = new Map();
  const joined = new Map();
  const added = new Set();
  const add = (words) => {
    if (added.has(words.join(' '))) return;
    added.add(words.join(' '));
    if (!byFirst.has(words[0])) byFirst.set(words[0], []);
    byFirst.get(words[0]).push(words);
    if (words.length > 1) joined.set(words.join(''), words);
  };
  for (const words of listed) {
    for (let from = 0; from < words.length; from += 1) add([...words.slice(from), ...words.slice(0, from)]);
    add([...words].reverse());
  }
  for (const seqs of byFirst.values()) seqs.sort((a, b) => b.length - a.length);
  const single = new Set([...all].filter((word) => word.length >= SINGLE_MIN));
  return { listed, pools, fakes, byFirst, joined, single };
}

// A token that holds a whole name written as one word (anaRuiz, anaruiz), cut into its words: each piece has as many letters
// as its word, whatever accents stand on them.
function pieces(token, words) {
  const out = [];
  let from = 0;
  for (const word of words) {
    let to = from;
    for (let letters = 0; to < token.length; to += 1) {
      if (/\p{M}/u.test(token[to])) continue;
      if (letters === word.length) break;
      letters += 1;
    }
    out.push(token.slice(from, to));
    from = to;
  }
  return out;
}

// Replaces every whole listed name, and, in a text where a listed name stands whole, each word of SINGLE_MIN letters or more
// of any listed name that starts with a capital: a text that names one listed person is about the listed people, and there
// another one is often called by one word. In any other text a word of a name is an ordinary word and stays, unless the text
// is an `excerpt` of a longer one, where the whole name may stand in the part that was left out. One pass over the words of
// the text.
function replaceNames(text, { fakes, byFirst, joined, single }, excerpt) {
  const starts = [];
  const ends = [];
  for (const m of text.matchAll(LETTERS)) { starts.push(m.index); ends.push(m.index + m[0].length); }
  const token = (i) => text.slice(starts[i], ends[i]);
  const made = new Array(starts.length).fill(null);
  let whole = excerpt;
  for (let i = 0; i < starts.length; i += 1) {
    const raw = token(i);
    const word = fold(raw);
    const one = joined.get(word);
    if (one !== undefined) {
      made[i] = pieces(raw, one).map((piece, k) => cased(fakes.get(one[k]), piece)).join('');
      whole = true;
      continue;
    }
    for (const seq of byFirst.get(word) ?? []) {
      const n = seq.length;
      if (i + n > starts.length) continue;
      let fits = true;
      // The length is checked before the text between two words is cut out, so a long run costs nothing.
      for (let k = 1; k < n && fits; k += 1) {
        fits = starts[i + k] - ends[i + k - 1] <= GAP_MAX && GAP.test(text.slice(ends[i + k - 1], starts[i + k])) && fold(token(i + k)) === seq[k];
      }
      if (!fits) continue;
      for (let k = 0; k < n; k += 1) made[i + k] = cased(fakes.get(seq[k]), token(i + k));
      whole = true;
      i += n - 1;
      break;
    }
  }
  if (!whole) return text;
  let out = '';
  let at = 0;
  for (let i = 0; i < starts.length; i += 1) {
    let put = made[i];
    if (put === null) {
      const raw = token(i);
      if (!isUpper(raw[0])) continue;
      const word = fold(raw);
      if (!single.has(word)) continue;
      put = cased(fakes.get(word), raw);
    }
    out += text.slice(at, starts[i]) + put;
    at = ends[i];
  }
  return out + text.slice(at);
}

// `input` with its email addresses, its phone-like numbers and the names of `names` (whole names such as "Ana Ruiz", one per
// entry) replaced by made-up values. With `excerpt`, the input is a piece of a longer text: each word of SINGLE_MIN letters
// or more of a listed name that starts with a capital is replaced whether or not a whole name stands in the piece.
export function replacePersonal(input, names = [], { excerpt = false } = {}) {
  const table = nameTable(names);
  const text = String(input).replace(RUN, (run) => (SEPARATOR.test(run) ? fakeAddress(run, table.pools) : run)).replace(PHONE, fakePhone);
  return table.listed.length === 0 ? text : replaceNames(text, table, excerpt);
}
