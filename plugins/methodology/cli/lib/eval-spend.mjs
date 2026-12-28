// The weekly spend ledger of the paid eval calls (eval-spend.jsonl beside the eval-auth file, so the cap and what counts
// against it stay together) and the upper bound of a request's cost. A call reserves its bound before the request and
// settles the reported amount after. What cannot be read or added up counts as no room. node: built-ins only.
import { appendFileSync, chmodSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadPaidCap } from './eval-auth.mjs';
import { PRICES } from './eval-plans.mjs';
import { priceOf } from './eval-slices-budget.mjs';
import { withStoreLock } from './role-eval.mjs';

export const spendFile = (authFile) => join(dirname(authFile), 'eval-spend.jsonl');

// The ISO week of `date` in UTC, `YYYY-Www`: the week and the year are those of its Thursday.
export function weekOf(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// The most a request can cost: one input token per byte of the serialized request (at the 5-minute cache-write price
// when it carries cache_control) plus `maxOutput` output tokens, halved in a batch.
export function upperBoundUsd({ bytes, model, maxOutput, cached = false, batch = false, prices = PRICES }) {
  const p = priceOf(model, prices);
  if (p === null) throw new Error(`no price for model: ${model}`);
  const tier = p.long && bytes > p.long.over ? p.long : p;
  const usd = (bytes * (cached ? tier.cacheWrite5m : tier.input) + maxOutput * tier.output) / 1e6;
  return batch ? usd / 2 : usd;
}

const isAmount = (usd) => Number.isFinite(usd) && usd >= 0;

function parseLine(line) {
  let row;
  try { row = JSON.parse(line); } catch { return null; }
  const whole = (row?.kind === 'reserve' || row?.kind === 'settle') && typeof row.ref === 'string'
    && typeof row.week === 'string' && isAmount(row.usd);
  return whole ? row : null;
}

// { text, rows, broken }: `broken` when the file or one of its lines cannot be read. No file is an empty ledger.
function readLedger(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { return { text: '', rows: [], broken: err?.code !== 'ENOENT' }; }
  const parsed = text.split('\n').filter((l) => l.trim() !== '').map(parseLine);
  return { text, rows: parsed.filter((r) => r !== null), broken: parsed.includes(null) };
}

// The sum of the refs reserved in `week`: the settled amount when there is one, else the reserved one.
function spentIn(rows, week) {
  const settled = new Map(rows.filter((r) => r.kind === 'settle').map((r) => [r.ref, r.usd]));
  return rows.filter((r) => r.kind === 'reserve' && r.week === week).reduce((t, r) => t + (settled.get(r.ref) ?? r.usd), 0);
}

// The cap, the ledger and what `date`'s week has spent (null for a broken ledger).
function stateAt(authFile, date) {
  const cap = loadPaidCap(authFile);
  const ledger = readLedger(spendFile(authFile));
  return { ...ledger, cap, spent: ledger.broken ? null : spentIn(ledger.rows, weekOf(date)) };
}

const locked = (authFile, fn) => withStoreLock(`${spendFile(authFile)}.lock`, fn);

// One line, 0600; a last line with no newline must not swallow it.
function append(authFile, text, { at, kind, ref, entry, command, usd }) {
  const file = spendFile(authFile);
  const lead = text !== '' && !text.endsWith('\n') ? '\n' : '';
  const line = { at: at.toISOString(), week: weekOf(at), kind, ref, entry, command, usd };
  appendFileSync(file, `${lead}${JSON.stringify(line)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function capLeft({ authFile, now }) {
  const { cap, spent } = stateAt(authFile, now());
  return { cap, spent, left: cap === null || spent === null ? 0 : Math.max(0, cap - spent) };
}

// Reads the cap and the ledger and appends the reserve in one locked step, only when it stays within the cap.
export function reserve({ authFile, usd, ref, entry, command, now }) {
  const noCap = (spent) => ({ ok: false, reason: 'no-cap', cap: null, spent });
  // Asked before the lock: with no cap the directory may not exist.
  const before = capLeft({ authFile, now });
  if (before.cap === null) return noCap(before.spent);
  return locked(authFile, () => {
    const at = now();
    const { cap, spent, text } = stateAt(authFile, at);
    if (cap === null) return noCap(spent);
    if (spent === null || !(isAmount(usd) && spent + usd <= cap)) return { ok: false, reason: 'cap', cap, spent };
    append(authFile, text, { at, kind: 'reserve', ref, entry, command, usd });
    return { ok: true };
  });
}

// Replaces the reserve of `ref` with the amount reported, once. An amount that is no number leaves the reserve standing.
export function settle({ authFile, ref, usd, now }) {
  if (!isAmount(usd)) return;
  locked(authFile, () => {
    const { text, rows } = readLedger(spendFile(authFile));
    if (rows.some((r) => r.kind === 'settle' && r.ref === ref)) return;
    const held = rows.find((r) => r.kind === 'reserve' && r.ref === ref);
    if (held) append(authFile, text, { at: now(), kind: 'settle', ref, entry: held.entry, command: held.command, usd });
  });
}
