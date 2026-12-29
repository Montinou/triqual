// Resumable batch jobs of the paid eval calls: one command's units go to the Message Batches API as one batch, reserved
// against the weekly spend cap before the request and settled when the answers are in. The job file
// (<evals>/batch/<name>.json, 0600) names the batch and its units; a collected job moves to batch/done/. No request
// text is written here: a unit's meta is the ids and hashes its caller gives. Files: the job files and batch/done/.
// node: built-ins only.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as api from './eval-api.mjs';
import { apiKeyEntry, clearanceNote, LIMIT_NOTE, spendNote, usableChain } from './eval-auth.mjs';
import { tokenCounts } from './eval-judge.mjs';
import { PRICES } from './eval-plans.mjs';
import { priceOf, priceUsage } from './eval-slices-budget.mjs';
import { capLeft, reserve, settle, upperBoundUsd } from './eval-spend.mjs';
import { writeAtomic } from './fsx.mjs';

const NAME = /^[A-Za-z0-9._-]{1,120}$/;
const BATCH_ID = /^[A-Za-z0-9_-]{1,120}$/;
const POLL_MS = 60_000;
const WAIT_MS = 3_600_000;
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_UNITS = 100_000;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// <evals>/batch/<name>.json. A name is part of a path, so anything outside the pattern throws.
export function jobFile(evals, name) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('batch name: letters, digits, dot, underscore and dash, 1 to 120 characters');
  return join(evals, 'batch', `${name}.json`);
}

const outcome = (fields) => ({ collected: 0, errors: 0, errorTypes: {}, left: 0, usd: 0, batchId: null, stop: null, note: null, ...fields });
const submitNote = (name, job, file) => `batch ${name}: a submit at ${job.createdAt} has no recorded id. If another run of this command is still going, let it finish: until then the Console may not show the batch. Otherwise look for it in the Console: if it is there, set "batchId" and "state": "submitted" in ${file} and run this again; if it is not, remove ${file}`;
const unreadableNote = (name, file) => `batch ${name}: ${file} cannot be read. Look for its batch in the Console before you remove it`;
const keptNote = (batchId, error, file) => `batch ${batchId}: ${error}. The job is kept in ${file}; remove it only if the Console no longer has the results`;
const noEntryNote = (chain, sessions, authFile) => (sessions ? clearanceNote(chain, authFile) : null)
  ?? `no paid entry can run a batch: ${authFile} needs one with ANTHROPIC_API_KEY and no ANTHROPIC_BASE_URL`;

// The job file: { job } when it is one, { unreadable: true } when it is not, null when there is none.
function readJob(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    return err?.code === 'ENOENT' ? null : { unreadable: true };
  }
  let job;
  try {
    job = JSON.parse(text);
  } catch {
    return { unreadable: true };
  }
  const valid = isObject(job) && job.v === 1 && typeof job.ref === 'string' && typeof job.entry === 'string'
    && typeof job.model === 'string' && Array.isArray(job.units)
    && (job.state === 'submitting' || (job.state === 'submitted' && typeof job.batchId === 'string' && BATCH_ID.test(job.batchId)));
  return valid ? { job } : { unreadable: true };
}

// A settle that fails leaves the reserve standing: the answer that was paid for is never discarded.
function trySettle(args) {
  try {
    settle(args);
  } catch {
    /* the reserve stands */
  }
}

// A reply counts as one with usage only when its usage is an object with numeric input and output counts.
const hasUsage = (message) => isObject(message?.usage)
  && Number.isFinite(message.usage.input_tokens) && Number.isFinite(message.usage.output_tokens);

// Moves the job to batch/done only while the file still holds it: during this collect's wait another run may have moved
// it and created the next job under the same name.
function moveToDone(evals, name, file, job) {
  const dir = join(evals, 'batch', 'done');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (readJob(file)?.job?.ref !== job.ref) return;
  renameSync(file, join(dir, `${name}-${job.batchId}.json`));
}

// Collects the job of `name` once its batch has ended: onResult per succeeded result, the errors counted by type, the
// settle of the batch's cost, and the move to batch/done. null when there is no job file.
export async function collectBatch({ evals, name, chain, authFile, onResult, fetch, home, sleep = realSleep, now = () => new Date(), waitMs = WAIT_MS, client = api }) {
  const file = jobFile(evals, name);
  const read = readJob(file);
  if (read === null) return null;
  if (read.unreadable) return outcome({ stop: 'error', note: unreadableNote(name, file) });
  const { job } = read;
  const left = job.units.length;
  if (job.state === 'submitting') return outcome({ left, stop: 'unknown', note: submitNote(name, job, file) });
  const fail = (error) => outcome({ left, batchId: job.batchId, stop: 'error', note: keptNote(job.batchId, error, file) });
  const entry = chain.find((e) => e.name === job.entry);
  if (!entry) return fail(`entry ${job.entry} is not in the credential chain`);
  const opts = { fetch, home, sleep };

  const start = now().getTime();
  for (;;) {
    const status = await client.getBatch(job.batchId, entry, opts);
    if (status.error) return fail(status.error);
    if (status.status === 'ended') break;
    if (now().getTime() - start >= waitMs) {
      return outcome({ left, batchId: job.batchId, stop: 'pending', note: `batch ${job.batchId} pending: run the same command again to collect` });
    }
    await sleep(POLL_MS);
  }

  const answers = await client.batchResults(job.batchId, entry, opts);
  if (answers.error) return fail(answers.error);
  const byId = new Map(answers.results.map((r) => [r.id, r]));
  if (!job.units.some((u) => byId.has(u.id))) return fail('the results have no line for any of its units');
  const tally = { collected: 0, errors: 0, errorTypes: {}, left: 0, usd: 0 };
  const countError = (type) => {
    tally.errors += 1;
    tally.errorTypes[type] = (tally.errorTypes[type] ?? 0) + 1;
  };
  let settleable = true;
  for (const unit of job.units) {
    const r = byId.get(unit.id);
    if (r?.type === 'succeeded') {
      const message = r.message;
      const usd = hasUsage(message) ? priceUsage(message.usage, job.model, PRICES, { batch: true }) : null;
      if (usd === null) settleable = false;
      else tally.usd += usd;
      const stored = onResult(unit.meta, { message, usage: tokenCounts(message?.usage), usd, model: job.model, batchId: job.batchId, entry: entry.name });
      if (stored === true) tally.collected += 1;
      else countError('unusable');
    } else if (r?.type === 'errored') {
      countError(typeof r.errorType === 'string' ? r.errorType : 'unknown');
    } else {
      tally.left += 1; // expired, canceled, no result line or an unknown type
      if (r?.type !== 'expired' && r?.type !== 'canceled') settleable = false;
    }
  }
  // A reply without usage, or a unit whose outcome is not known, leaves the whole batch's reserve standing: a settle at
  // less would read low for the week.
  if (settleable) trySettle({ authFile, ref: job.ref, usd: tally.usd, now });
  try {
    moveToDone(evals, name, file, job);
  } catch {
    return fail('cannot move the job to batch/done');
  }
  return outcome({ collected: tally.collected, errors: tally.errors, errorTypes: tally.errorTypes, left: tally.left, usd: tally.usd, batchId: job.batchId });
}

// Sends the units that the spend cap leaves room for as one batch and collects it (see collectBatch). A unit is
// { meta, params }; the outcome's `left` counts the units not sent, the cut ones included.
export async function runBatch({ evals, name, command, chain, sessions, authFile, model, units, onResult, fetch, home, sleep = realSleep, now = () => new Date(), waitMs, client = api }) {
  const file = jobFile(evals, name);
  const cleared = sessions ?? true;
  const entry = apiKeyEntry(usableChain(chain, { paid: true, sessions: cleared }));
  const sentNothing = (fields) => outcome({ left: units.length, ...fields });
  if (!entry) return sentNothing({ stop: 'no-entry', note: noEntryNote(chain, cleared, authFile) });
  if (priceOf(model, PRICES) === null) return sentNothing({ stop: 'error', note: `batch ${name}: no price for model ${model}` });

  const before = capLeft({ authFile, now });
  const room = before.cap === null ? 0 : before.left;
  const taken = [];
  let usd = 0;
  let bytes = 0;
  let money = false;
  for (const unit of units) {
    const serial = JSON.stringify(unit.params);
    const size = Buffer.byteLength(serial);
    if (taken.length >= MAX_UNITS || bytes + size > MAX_BYTES) break;
    const bound = upperBoundUsd({ bytes: size, model, maxOutput: unit.params.max_tokens, cached: serial.includes('"cache_control"'), batch: true });
    if (!(usd + bound <= room)) {
      money = true;
      break;
    }
    taken.push(unit);
    usd += bound;
    bytes += size;
  }
  const cutStop = money ? (before.cap === null ? 'no-cap' : 'cap') : null;
  const cutNote = cutStop === null ? null : spendNote({
    reason: cutStop, cap: before.cap, spent: before.spent === null ? null : before.spent + usd,
  }, authFile);
  if (taken.length === 0) return sentNothing({ stop: cutStop, note: cutNote });

  const ref = randomUUID();
  const job = {
    v: 1, name, ref, command, entry: entry.name, model, state: 'submitting', batchId: null,
    createdAt: now().toISOString(), reservedUsd: usd, units: taken.map((u, i) => ({ id: `u${i}`, meta: u.meta })),
  };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, JSON.stringify(job), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err?.code === 'EEXIST') return sentNothing({ stop: 'busy', note: `batch ${name}: another run holds ${file}` });
    throw err;
  }

  let answer;
  try {
    answer = reserve({ authFile, usd, ref, entry: entry.name, command, now });
  } catch (err) {
    rmSync(file, { force: true }); // no request was sent
    throw err;
  }
  if (!answer.ok) {
    rmSync(file, { force: true });
    return sentNothing({ stop: answer.reason, note: spendNote(answer, authFile) });
  }

  let created;
  try {
    created = await client.createBatch(taken.map((u, i) => ({ custom_id: `u${i}`, params: u.params })), entry, { fetch, home, sleep });
  } catch {
    created = { unknown: true }; // the request may have reached the API
  }
  // The submit can take minutes, and the file may have become another run's meanwhile: that one is left as it is.
  const held = readJob(file);
  const ours = held === null || held.job?.ref === ref;
  if (typeof created.id === 'string') {
    if (!ours) {
      return sentNothing({ stop: 'unknown', batchId: created.id, note: `batch ${name}: batch ${created.id} was created, but ${file} is now another run's. Look for batch ${created.id} in the Console; its reserve stands` });
    }
    writeAtomic(file, JSON.stringify({ ...job, state: 'submitted', batchId: created.id }));
    chmodSync(file, 0o600); // a file that was removed during the submit is created anew, at writeAtomic's 0644
  } else if (created.unknown === true) {
    return sentNothing({ stop: 'unknown', note: submitNote(name, job, file) });
  } else {
    trySettle({ authFile, ref, usd: 0, now });
    if (ours) rmSync(file, { force: true });
    if (created.limit === true) return sentNothing({ stop: 'limit', note: LIMIT_NOTE });
    return sentNothing({ stop: 'error', note: `batch ${name}: ${created.error ?? 'unknown error'}` });
  }

  const done = (await collectBatch({ evals, name, chain, authFile, onResult, fetch, home, sleep, now, waitMs, client }))
    ?? outcome({ left: taken.length, batchId: created.id, stop: 'error', note: unreadableNote(name, file) });
  return { ...done, left: done.left + (units.length - taken.length), stop: done.stop ?? cutStop, note: done.note ?? cutNote };
}

// The answer of one batch request's message: `ended` on end_turn, and the JSON object of its text blocks (or null).
export function batchAnswer(message) {
  const ended = message?.stop_reason === 'end_turn';
  const text = Array.isArray(message?.content)
    ? message.content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('')
    : '';
  let value = null;
  try {
    const parsed = JSON.parse(text);
    value = isObject(parsed) ? parsed : null;
  } catch {
    value = null;
  }
  return { ended, value };
}
