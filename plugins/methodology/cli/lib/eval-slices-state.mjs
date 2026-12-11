// The slices round state and the due check. node: built-ins only.
// Files: <evals>/slices/state.json ({ v: 1, lastRoundAt, counts: { "<role>": <dispatches at that round> } }, mode 0600, replaced
// atomically), the optional scan cache of countNewDispatches (<evals>/slices/scan.json, same mode) and, read only, the main transcripts under the transcripts root (<root>/<project>/<session>.jsonl).
// readState and roundDue never throw; countNewDispatches skips what it cannot read. Output is counts only, never transcript text.
import { chmodSync, closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensureDir } from './eval-paths.mjs';
import { writeAtomic } from './fsx.mjs';

export const DUE_DAYS = 14;
export const DUE_DISPATCHES = 30;
const DAY_MS = 86_400_000;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const toMs = (value) => (typeof value === 'number' ? value : value instanceof Date ? value.getTime() : Date.parse(value));

// The state in `file`, or null when it is missing, not JSON or not shaped { v: 1, lastRoundAt: string, counts: {} }.
export function readState(file) {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(state) || state.v !== 1 || typeof state.lastRoundAt !== 'string' || !isObject(state.counts)) return null;
    return state;
  } catch {
    return null;
  }
}

// Replaces `file` with `text`, mode 0600 (the file is created private before the atomic replace keeps its mode).
function writePrivate(file, text) {
  ensureDir(dirname(file));
  if (!existsSync(file)) writeFileSync(file, '', { mode: 0o600 });
  chmodSync(file, 0o600);
  writeAtomic(file, text);
}

// Replaces `file` with `state` as JSON, mode 0600.
export function writeState(file, state) {
  writePrivate(file, `${JSON.stringify(state, null, 2)}\n`);
}

// Occurrences of `needle` in `text`.
function occurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n++;
  return n;
}

const listDir = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
};

// The most bytes one countNewDispatches call reads: it keeps the SessionStart check inside its 10 s hook timeout however much
// transcript has piled up (the rest is read by the next calls, from the progress saved in the scan cache).
export const READ_BUDGET = 64 * 1024 * 1024;

// `length` bytes of `file` from byte `start` (fewer at the end of the file).
function readRangeFrom(file, start, length) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

// The scan cache in `file` for `since`: { since, files: { <path>: { size, counts } } }. A missing or corrupt file, one of another
// `since` or of another shape is an empty cache (`reset` says a non-empty one was dropped, so the caller rewrites it).
function loadScan(file, since) {
  const empty = { since, files: {} };
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { cache: empty, reset: false };
  }
  try {
    const cache = JSON.parse(text);
    if (isObject(cache) && cache.since === since && isObject(cache.files)) return { cache, reset: false };
  } catch { /* corrupt: empty */ }
  return { cache: empty, reset: true };
}

// { [role]: n }: the occurrences of `"subagent_type":"roles:<role>"` in the raw text of the main transcripts under `root` whose
// mtime is after `since` (an ISO time; null or unparsable counts every transcript). Subagent transcripts live deeper and are not read.
// With a `limit` the scan stops as soon as any role reaches it and no count exceeds it (the session-start check needs only "30 or
// more", so it never reads on past that).
// With a `cacheFile` the scan is incremental: per transcript the cache keeps the size read so far (always the end of a complete line)
// and the counts up to it, so a call reads only the bytes appended since; a last line still being written is counted for this call
// and read again next time from its start. The cache is for one `since` (a different one starts over), is written 0600 atomically, and
// a corrupt one is an empty one. At most `readBudget` bytes are read per call; past it the remaining transcripts add only what the
// cache already holds, so the counts are low (never high) and the next call goes on from the saved progress. A line longer than the
// budget is cut at the budget, which could split one needle. `readRange(file, start, length) -> Buffer` is injectable for tests.
// Never throws.
export function countNewDispatches({ root, since, roles, limit = Infinity, cacheFile = null, readBudget = READ_BUDGET, readRange = readRangeFrom }) {
  const counts = Object.fromEntries(roles.map((role) => [role, 0]));
  const after = since == null ? -Infinity : toMs(since);
  const floor = Number.isNaN(after) ? -Infinity : after;
  const reached = () => roles.some((role) => counts[role] >= limit);
  const loaded = cacheFile === null ? null : loadScan(cacheFile, since == null ? null : String(since));
  const cache = loaded?.cache ?? null;
  let dirty = loaded?.reset ?? false;
  let budget = readBudget;
  let complete = true;
  const seen = new Set();
  const needles = roles.map((role) => [role, `"subagent_type":"roles:${role}"`]);
  const usable = (entry, size) => isObject(entry) && isCount(entry.size) && entry.size <= size && isObject(entry.counts) && roles.every((role) => isCount(entry.counts[role]));

  const finish = () => {
    if (cache !== null) {
      if (complete) for (const path of Object.keys(cache.files)) if (!seen.has(path)) { delete cache.files[path]; dirty = true; }
      if (dirty) {
        try { writePrivate(cacheFile, JSON.stringify(cache)); } catch { /* the cache is an optimisation */ }
      }
    }
    return counts;
  };

  for (const project of listDir(root)) {
    if (!project.isDirectory()) continue;
    for (const entry of listDir(join(root, project.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      if (reached()) return finish();
      try {
        const file = join(root, project.name, entry.name);
        const st = statSync(file);
        if (st.mtimeMs <= floor) continue;
        let known = cache !== null && usable(cache.files[file], st.size) ? cache.files[file] : { size: 0, counts: Object.fromEntries(roles.map((role) => [role, 0])) };
        let total = known.counts;
        if (st.size > known.size && budget > 0) {
          const want = Math.min(st.size - known.size, budget);
          const cut = want < st.size - known.size;
          const text = readRange(file, known.size, want).toString('latin1');
          budget -= text.length;
          const newline = text.lastIndexOf('\n');
          const upto = newline >= 0 ? newline + 1 : cut ? text.length : 0;
          const saved = Object.fromEntries(needles.map(([role, needle]) => [role, known.counts[role] + occurrences(text.slice(0, upto), needle)]));
          total = cut ? saved : Object.fromEntries(needles.map(([role, needle]) => [role, saved[role] + occurrences(text.slice(upto), needle)]));
          if (upto > 0 && cache !== null) {
            known = { size: known.size + upto, counts: saved };
            cache.files[file] = known;
            dirty = true;
          }
          if (cut) complete = false;
        } else if (st.size > known.size) {
          complete = false;
        }
        seen.add(file);
        for (const role of roles) counts[role] = Math.min(limit, counts[role] + total[role]);
      } catch { /* a transcript that vanished or cannot be read counts nothing */ }
    }
    if (reached()) return finish();
  }
  return finish();
}

// { due, reason }: due with no report, more than 14 days since `lastReportAt` (an ISO time), or a role with 30 or more new dispatches;
// `reason` lists every cause (empty when not due). `state` is accepted for the caller's symmetry; `counts` are the new dispatches.
export function roundDue({ state: _state, lastReportAt, counts = {}, now }) {
  if (lastReportAt == null) return { due: true, reason: 'no report yet' };
  const reasons = [];
  const age = toMs(now) - toMs(lastReportAt);
  if (age > DUE_DAYS * DAY_MS) reasons.push(`last report ${Math.floor(age / DAY_MS)} days ago`);
  for (const [role, n] of Object.entries(counts)) if (n >= DUE_DISPATCHES) reasons.push(`${n} new ${role} dispatches`);
  return { due: reasons.length > 0, reason: reasons.join(', ') };
}
