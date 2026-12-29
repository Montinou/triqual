// What the matrix sends to a model, cleaned as the judges' input is: credentials redacted, then personal data replaced by
// made-up values. node: built-ins only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { redactSecrets } from './eval-judge.mjs';
import { replacePersonal } from './eval-personal.mjs';
import { personalNames } from './eval-renders.mjs';

// The cleaner of the evals store `evals`. The names list is read once, here: a list that cannot be read throws before
// anything is cleaned.
export function cleanerOf(evals) {
  const names = personalNames(evals);
  return (text) => replacePersonal(redactSecrets(text).text, names);
}

// Copied verbatim from `ASSIGNMENT` in eval-judge.mjs (a test checks that both lines are the same). Its matches are the values
// the clone may keep, and redactSecrets still runs on the whole text. A match whose head is in the authority of a URL is never
// kept, so URL_PASSWORD still sees that password.
const ASSIGNMENT = /((?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Za-z0-9_.-]{0,40}["']?[ \t]{0,8}[:=][ \t]{0,8}["']?)([^\s"'`,;]{20,})/gi;
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|py)$/i;
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'uv.lock', 'poetry.lock']);
const EXPRESSION = /^(?:[A-Za-z_$][\w$]*[.(\[?!]|[$<{(\[])/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#)|\/\*|(?<!:)\/\/|\s#/;

// A run of letters and digits of 16 or more characters with both kinds in it: a key that a multi-line string holds without quotes.
const hasLongRun = (value) => (value.match(/[A-Za-z0-9]+/g) ?? []).some((run) => run.length >= 16 && /[A-Za-z]/.test(run) && /\d/.test(run));

// Whether `before` ends inside a string: one left-to-right scan that tracks the open quote; a backslash skips the next character.
function opensString(before) {
  let quote = null;
  for (let i = 0; i < before.length; i += 1) {
    const c = before[i];
    if (quote === null) { if (/["'`]/.test(c)) quote = c; } else if (c === '\\') i += 1; else if (c === quote) quote = null;
  }
  return quote !== null;
}

// Whether the head at `at` in `text` lies in the authority of a URL: after `://` on its line, with no `/`, `@` or space
// between them, so it is in the user name or the password.
const inAuthority = (text, at) => /:\/\/[^\s/@]*$/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));

// Whether a value assigned to a credential-like name, at `at` in `text`, is an expression that a source file keeps: not in a
// comment, not in a string (unless it starts with `${`), and not a long run of letters and digits.
function keepsValue(text, at, value) {
  const before = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  if (COMMENT.test(before)) return false;
  if (!EXPRESSION.test(value) || hasLongRun(value)) return false;
  return !opensString(before) || value.startsWith('${');
}

// The text cleaned for a file at `path`. Each kept value gets a marker, a line break and a character that no text holds, right
// after its head, so the pattern no longer matches there; the markers are taken out after the redaction.
function cleanText(input, path, names) {
  const text = String(input);
  const source = SOURCE.test(path);
  const lockfile = LOCKFILES.has(basename(path));
  let sentinel = '\uE000';
  while (text.includes(sentinel)) sentinel += '\uE000';
  const marker = `\n${sentinel}`;
  let marked = '';
  let from = 0;
  for (const m of text.matchAll(ASSIGNMENT)) {
    const at = m.index + m[1].length;
    if (inAuthority(text, m.index)) continue;
    if (!lockfile && !(source && keepsValue(text, at, m[2]))) continue;
    marked += text.slice(from, at) + marker;
    from = at;
  }
  marked += text.slice(from);
  return replacePersonal(redactSecrets(marked).text.split(marker).join(''), names);
}

// The cleaner of a replay clone's files: `text(text, path)` cleans the text of the file at `path`, and `hasName(text)` says
// whether a listed name is in it. The names list is read once, here, as cleanerOf reads it.
export function cloneCleanerOf(evals) {
  const names = personalNames(evals);
  return {
    text: (text, path) => cleanText(text, path, names),
    hasName: (text) => {
      const t = String(text).replace(/@/g, ' ');
      return replacePersonal(t, names) !== replacePersonal(t);
    },
  };
}

// Whether `clean` changes what the runner sends of a case: its prompt, or any regular file under its files/ directory (the
// ones the runner fills). A read error is thrown: the runner could not copy that file either.
export function changedByCleaning(kase, clean) {
  const changes = (text) => clean(text) !== text;
  if (changes(String(kase.prompt ?? ''))) return true;
  const dir = join(kase.dir, 'files');
  if (!existsSync(dir)) return false;
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .some((entry) => entry.isFile() && changes(readFileSync(join(entry.parentPath, entry.name), 'utf8')));
}
