// The cases of slice replay as `triqual eval slices grade` and the calibration page (lib/eval-serve-slices.mjs) both read them: one
// code path, so the owner labels the tail the judge saw, uncleaned on the local page. readCases(dir) lists the case files of
// <evals>/slices/cases whose content names its own file; tailOf(case, clean) renders the conversation before the decision turn
// (toMessages + renderTail), cut as the judge sees it (with `clean`, cleaned as it is sent to the judge); uniqueResults(rows) keeps
// the first result row of each unit (sliceId, arm, sample) that has an action list.
// Files: <evals>/slices/cases/*.json and the transcripts they name (read only). node: built-ins and the eval libraries only.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderTail } from './eval-slices-judge.mjs';
import { toMessages } from './eval-slices-messages.mjs';
import { unitKey } from './eval-slices-units.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Every case of `dir` whose content names its own file; unreadable or foreign files are not cases.
export function readCases(dir) {
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  const cases = [];
  for (const name of names) {
    let c;
    try { c = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (!isObject(c) || c.sliceId !== name.slice(0, -'.json'.length) || typeof c.role !== 'string' || typeof c.kind !== 'string') continue;
    cases.push(c);
  }
  return cases;
}

// The rendered tail of the conversation before the decision turn of `c`, or null when the transcript cannot be read or cut.
export function tailOf(c, clean) {
  if (typeof c?.transcript !== 'string' || !Number.isInteger(c.cutIndex) || c.cutIndex < 0) return null;
  let lines;
  try { lines = readFileSync(c.transcript, 'utf8').split('\n').filter((l) => l !== ''); } catch { return null; }
  if (c.cutIndex >= lines.length) return null;
  return renderTail(toMessages(lines, c.cutIndex).messages, undefined, clean);
}

// The result rows that count: the first row of each unit, and only rows with a slice, an arm and an action list.
export function uniqueResults(rows) {
  const results = [];
  const seen = new Set();
  for (const r of rows) {
    if (typeof r.sliceId !== 'string' || typeof r.arm !== 'string' || !Array.isArray(r.action) || seen.has(unitKey(r))) continue;
    seen.add(unitKey(r));
    results.push(r);
  }
  return results;
}
