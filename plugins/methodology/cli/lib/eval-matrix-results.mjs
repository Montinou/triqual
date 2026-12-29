// The results store of the model x effort replay and the parser of its stream-json output. The runner appends the rows
// under <evals>/matrix/ and the report and compare read them back; a unit is done only when a result row exists for it.
// node: built-ins only.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { appendPrivate } from './eval-ask.mjs';
import { ensureDir } from './eval-paths.mjs';
import { readJsonl } from './eval-store.mjs';
import { withStoreLock } from './role-eval.mjs';

export const OUTCOMES = ['pass', 'tests-failed', 'no-change', 'timeout', 'refusal', 'budget'];
export const ERROR_CLASSES = ['setup', 'serving', 'model-mismatch', 'output-limit'];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// The first 12 hex characters of the sha256 of a role's text.
export function roleHash(text) {
  return sha256(text).slice(0, 12);
}

// The identity of one unit of the matrix: the same fields always give the same key.
export function unitKey({ role, roleHash, model, effort, case: caseId, run }) {
  return JSON.stringify([role, roleHash, model, effort, caseId, run]);
}

const matrixDir = (evals) => join(evals, 'matrix');
const resultsFile = (evals) => join(matrixDir(evals), 'results.jsonl');
const errorsFile = (evals) => join(matrixDir(evals), 'errors.jsonl');

// Appends one row under the store lock; a torn last line is started over by appendPrivate.
function appendRow(evals, file, row) {
  ensureDir(matrixDir(evals));
  withStoreLock(`${file}.lock`, () => appendPrivate(file, row));
}

export function appendResult(evals, row) {
  appendRow(evals, resultsFile(evals), row);
}

export function appendError(evals, row) {
  appendRow(evals, errorsFile(evals), row);
}

export function readResults(evals) {
  return readJsonl(resultsFile(evals)).rows;
}

export function readErrors(evals) {
  return readJsonl(errorsFile(evals)).rows;
}

// The keys of the units that have a result row; error rows never mark a unit done.
export function doneKeys(evals) {
  return new Set(readResults(evals).map((row) => unitKey(row)));
}

// The transcript file of one unit: the hash of its key names it, so a case name cannot escape the directory.
export function transcriptPath(evals, unit) {
  return join(matrixDir(evals), 'transcripts', `${sha256(unitKey(unit))}.jsonl`);
}

// The file that keeps what the grader's test command printed for one unit, named like its transcript and in a directory of its own.
export function testOutputPath(evals, unit) {
  return join(matrixDir(evals), 'test-output', `${sha256(unitKey(unit))}.txt`);
}

// The status word a final text of an agent ends with: the first of the four whole words at the earliest position, or null.
const FINAL_STATUS = /(?<![\p{L}\p{N}_])(DONE_WITH_CONCERNS|DONE|BLOCKED|NEEDS_CONTEXT)(?![\p{L}\p{N}_])/u;
export function finalStatus(text) {
  if (typeof text !== 'string') return null;
  const match = FINAL_STATUS.exec(text);
  return match === null ? null : match[1];
}

// The last result line of a stream-json text and the distinct models of its assistant messages, in first-seen order.
// Lines that do not parse are skipped.
export function parseStream(text) {
  let result = null;
  const modelsSeen = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg === null || typeof msg !== 'object') continue;
    if (msg.type === 'result') result = msg;
    const model = msg.type === 'assistant' ? msg.message?.model : undefined;
    if (typeof model === 'string' && !modelsSeen.includes(model)) modelsSeen.push(model);
  }
  return { result, modelsSeen };
}
