// What the matrix sends to a model, cleaned as the judges' input is: credentials redacted, then personal data replaced by
// made-up values. node: built-ins only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from './eval-judge.mjs';
import { replacePersonal } from './eval-personal.mjs';
import { personalNames } from './eval-renders.mjs';

// The cleaner of the evals store `evals`. The names list is read once, here: a list that cannot be read throws before
// anything is cleaned.
export function cleanerOf(evals) {
  const names = personalNames(evals);
  return (text) => replacePersonal(redactSecrets(text).text, names);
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
