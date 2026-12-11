// The slices round state and the due check. node: built-ins only.
// Files: <evals>/slices/state.json ({ v: 1, lastRoundAt, counts: { "<role>": <dispatches at that round> } }, mode 0600, replaced
// atomically) and, read only, the main transcripts under the transcripts root (<root>/<project>/<session>.jsonl).
// readState and roundDue never throw; countNewDispatches skips what it cannot read. Output is counts only, never transcript text.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync } from 'node:fs';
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

// Replaces `file` with `state` as JSON, mode 0600 (the file is created private before the atomic replace keeps its mode).
export function writeState(file, state) {
  ensureDir(dirname(file));
  if (!existsSync(file)) writeFileSync(file, '', { mode: 0o600 });
  chmodSync(file, 0o600);
  writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
}

// Occurrences of `needle` in `text`.
function occurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n++;
  return n;
}

const listDir = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

// { [role]: n }: the occurrences of `"subagent_type":"roles:<role>"` in the raw text of the main transcripts under `root` whose
// mtime is after `since` (an ISO time; null or unparsable counts every transcript). Subagent transcripts live deeper and are not read.
// With a `limit` the scan stops as soon as any role reaches it and no count exceeds it (the session-start check needs only "30 or
// more", so it never reads on past that). `read` is the file reader (injectable for tests).
export function countNewDispatches({ root, since, roles, limit = Infinity, read = readFileSync }) {
  const counts = Object.fromEntries(roles.map((role) => [role, 0]));
  const after = since == null ? -Infinity : toMs(since);
  const floor = Number.isNaN(after) ? -Infinity : after;
  const reached = () => roles.some((role) => counts[role] >= limit);
  for (const project of listDir(root)) {
    if (!project.isDirectory()) continue;
    for (const entry of listDir(join(root, project.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      if (reached()) return counts;
      try {
        const file = join(root, project.name, entry.name);
        if (statSync(file).mtimeMs <= floor) continue;
        const text = read(file, 'utf8');
        for (const role of roles) counts[role] = Math.min(limit, counts[role] + occurrences(text, `"subagent_type":"roles:${role}"`));
      } catch { /* a transcript that vanished or cannot be read counts nothing */ }
    }
    if (reached()) return counts;
  }
  return counts;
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
