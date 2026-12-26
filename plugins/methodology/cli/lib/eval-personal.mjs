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

// Every run is bounded, so a long run of address characters without an `@` costs a constant per character. An address never
// ends inside a run of letters: a cut there would leave letters after the made-up address, and a second pass would read
// them as part of its domain.
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}(?![A-Za-z])/g;
// Domains no real mailbox has (RFC 2606 and RFC 6761): what a made-up address uses, and what is left as it stands.
const RESERVED = /(?:^|\.)(?:example\.(?:com|org|net)|test|example|invalid|localhost)$/;
const DOMAINS = ['example.com', 'example.org', 'example.net'];
// Three or four groups of digits, the last two of three or four digits each: +54 911 5555-0100, (011) 5555-0101. A number
// that goes on after a point (1 234 567.89) is no phone; the point that ends a sentence is none of the number.
const PHONE = /(?<![\w.])\+?\d{1,3}[ -]?\(?\d{2,4}\)?[ -]\d{3,4}[ -]\d{3,4}(?!\w|\.\d)/g;

// given.surname<two digits>@example.<com|org|net>, picked by the address in lowercase. An address at a reserved domain and a
// git remote (git@host:path) are not a person's mailbox and stay.
function fakeEmail(address, pools) {
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at).toLowerCase();
  const domain = address.slice(at + 1).toLowerCase();
  if (local === 'git' || RESERVED.test(domain)) return address;
  const h = digest('email', `${local}@${domain}`);
  const given = pools.given[h.readUInt16BE(0) % pools.given.length];
  const surname = pools.surname[h.readUInt16BE(2) % pools.surname.length];
  return `${given}.${surname}${10 + (h[4] % 90)}@${DOMAINS[h[5] % DOMAINS.length]}`;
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
// What may stand between two words of a whole name: `Ana Ruiz`, `ana-ruiz`, `ana_ruiz`, `ana.ruiz`, `Ruiz, Ana`.
const GAP = /^[\s,._-]{1,3}$/;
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
// (in the listed order and in reverse), the made-up word of each listed word, and the words replaced one by one.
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
  const add = (words) => {
    if (!byFirst.has(words[0])) byFirst.set(words[0], []);
    byFirst.get(words[0]).push(words);
    if (words.length > 1) joined.set(words.join(''), words);
  };
  for (const words of listed) {
    add(words);
    if (words.length > 1) add([...words].reverse());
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
// another one is often called by one word. In any other text a word of a name is an ordinary word and stays. One pass over
// the words of the text.
function replaceNames(text, { fakes, byFirst, joined, single }) {
  const starts = [];
  const ends = [];
  for (const m of text.matchAll(LETTERS)) { starts.push(m.index); ends.push(m.index + m[0].length); }
  const token = (i) => text.slice(starts[i], ends[i]);
  const made = new Array(starts.length).fill(null);
  let whole = false;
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
      for (let k = 1; k < n && fits; k += 1) fits = GAP.test(text.slice(ends[i + k - 1], starts[i + k])) && fold(token(i + k)) === seq[k];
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
// entry) replaced by made-up values.
export function replacePersonal(input, names = []) {
  const table = nameTable(names);
  const text = String(input).replace(EMAIL, (address) => fakeEmail(address, table.pools)).replace(PHONE, fakePhone);
  return table.listed.length === 0 ? text : replaceNames(text, table);
}
