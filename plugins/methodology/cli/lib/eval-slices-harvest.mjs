// Harvests the decision points of a role's subagent transcripts into slice cases: one <cases>/<agentId>-<kind>.json per decision
// point (cutIndex, Claude Code version, original model and effort, the normalized recorded turn). Transcripts are untrusted input:
// the agent id that names a case file is taken from the transcript's file name and must be hex, and the Claude Code version that
// names a template directory must be a plain version word. A dispatch is excluded, not written, when it has no readable transcript
// (no-transcript), when no template exists for its version (no-template), when no effort source answers (no-effort), and a slice
// when its prefix exceeds the model's context (context). no-transcript, no-template and no-effort count dispatches, context counts
// slices. An existing case is never rewritten; an unparsable (torn) one is written again. Reads transcripts and templates; writes only
// <cases> (directory 0700, files 0600, each through writeAtomic after the file exists). Nothing of a transcript is logged or returned.
// Files: this module. node: built-ins and the eval libraries only.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ensureDir } from './eval-paths.mjs';
import { findDispatches, planOf, taskOf } from './eval-role-transcripts.mjs';
import { KINDS, normalizeAction } from './eval-slices-action.mjs';
import { decisionPoints } from './eval-slices-decisions.mjs';
import { toMessages } from './eval-slices-messages.mjs';
import { writeAtomic } from './fsx.mjs';

export const EXCLUDE_REASONS = ['no-transcript', 'no-template', 'context', 'no-effort'];

const TRANSCRIPT_FILE = /^agent-([0-9a-f]+)\.jsonl$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHARS_PER_TOKEN = 3.5;

// The context window in tokens: 1 000 000 for a model id ending `[1m]`, else 200 000.
export function contextLimit(model) {
  return typeof model === 'string' && model.endsWith('[1m]') ? 1_000_000 : 200_000;
}

// The parsed lines of a transcript: the non-empty raw lines in file order, the first string `version`, the first parsable
// timestamp, the first assistant model, and the count of lines that are not JSON objects. null when the file cannot be read.
function readTranscript(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  const lines = text.split('\n').filter((l) => l !== '');
  const t = { lines, recs: [], version: null, firstAt: null, firstModel: null, malformed: 0 };
  for (const raw of lines) {
    let rec;
    try { rec = JSON.parse(raw); } catch { rec = null; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { t.malformed += 1; t.recs.push(null); continue; }
    t.recs.push(rec);
    if (t.version === null && typeof rec.version === 'string') t.version = rec.version;
    if (t.firstAt === null && typeof rec.timestamp === 'string' && !Number.isNaN(Date.parse(rec.timestamp))) t.firstAt = rec.timestamp;
    if (t.firstModel === null && rec.type === 'assistant' && typeof rec.message?.model === 'string' && rec.message.model !== '<synthetic>') t.firstModel = rec.message.model;
  }
  return t;
}

// The model of the decision turn (its first line), else the first assistant model of the transcript; null when there is none.
function modelAt(t, cutIndex) {
  const m = t.recs[cutIndex]?.message?.model;
  return typeof m === 'string' && m !== '<synthetic>' ? m : t.firstModel;
}

// The template of a Claude Code version for the role, or null: the version is a plain word (never a path) and the file parses to an object.
function loadTemplate(paths, version, role) {
  if (typeof version !== 'string' || !VERSION.test(version)) return null;
  try {
    const tpl = JSON.parse(readFileSync(join(paths.templates, version, `${role}.json`), 'utf8'));
    return tpl && typeof tpl === 'object' && !Array.isArray(tpl) ? tpl : null;
  } catch {
    return null;
  }
}

// Whether the case file already holds a case of this slice (a missing, empty or torn file does not).
function hasCase(file, sliceId) {
  try { return JSON.parse(readFileSync(file, 'utf8'))?.sliceId === sliceId; } catch { return false; }
}

function writeCase(file, slice) {
  if (!existsSync(file)) writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  chmodSync(file, 0o600);
  writeAtomic(file, `${JSON.stringify(slice)}\n`);
}

// The time of the next dispatch after `d` of the same plan and task (the dispatches are of one role), else null.
function nextDispatchAt(dispatches, d, plan, task) {
  if (plan === null || task === null) return null;
  const from = Date.parse(d.dispatchedAt);
  let next = null;
  for (const e of dispatches) {
    const t = Date.parse(e.dispatchedAt);
    if (t <= from || (next !== null && t >= next)) continue;
    if (typeof e.prompt !== 'string' || typeof e.description !== 'string') continue;
    if (planOf(e.prompt) === plan && taskOf(e.description) === task) next = t;
  }
  return next === null ? null : new Date(next).toISOString();
}

// Harvests the slices of `role` from the dispatches under `root` (at or after `since`). `paths` is slicesPaths(env, home);
// `effortOf({ plan, task, dispatchedAt, until, role, firstAt }) -> { effort } | null` is asked once per dispatch, only when a slice needs
// it; `until` is the time of the next dispatch of the same role, plan and task (a retry), or null.
// Returns { transcripts (dispatches with a readable subagent transcript), byKind (written and existing slices per kind),
// excluded (per reason), written, existing, skippedLines (malformed transcript lines) }.
export function harvestRole({ role, root, since, paths, effortOf }) {
  if (!Object.hasOwn(KINDS, role)) throw new Error(`harvestRole: unknown role ${String(role).slice(0, 40)}`);
  const result = {
    transcripts: 0,
    byKind: Object.fromEntries(KINDS[role].map((k) => [k, 0])),
    excluded: Object.fromEntries(EXCLUDE_REASONS.map((r) => [r, 0])),
    written: 0,
    existing: 0,
    skippedLines: 0,
  };
  const agents = new Set();
  let casesReady = false;
  const dispatches = findDispatches(root, role, { since });
  for (const d of dispatches) {
    const agentId = d.subagentFile === null ? null : TRANSCRIPT_FILE.exec(basename(d.subagentFile))?.[1] ?? null;
    const t = agentId === null ? null : readTranscript(d.subagentFile);
    if (t === null) { result.excluded['no-transcript'] += 1; continue; }
    if (agents.has(agentId)) continue;
    agents.add(agentId);
    result.transcripts += 1;
    result.skippedLines += t.malformed;
    const template = loadTemplate(paths, t.version, role);
    if (template === null) { result.excluded['no-template'] += 1; continue; }

    let effort; // undefined: not asked yet; null: no source answers
    for (const point of decisionPoints(t.lines, role)) {
      const sliceId = `${agentId}-${point.kind}`;
      const file = join(paths.cases, `${sliceId}.json`);
      if (hasCase(file, sliceId)) { result.existing += 1; result.byKind[point.kind] += 1; continue; }
      const model = modelAt(t, point.cutIndex);
      const { messages } = toMessages(t.lines, point.cutIndex);
      if (model === null || messages.length === 0) { result.excluded['no-transcript'] += 1; continue; }
      const estimate = JSON.stringify({ system: template.system, tools: template.tools, messages }).length / CHARS_PER_TOKEN;
      if (estimate > contextLimit(model)) { result.excluded.context += 1; continue; }
      if (effort === undefined) {
        let found = null;
        try {
          const plan = typeof d.prompt === 'string' ? planOf(d.prompt) : null;
          const task = typeof d.description === 'string' ? taskOf(d.description) : null;
          found = effortOf({
            plan,
            task,
            dispatchedAt: d.dispatchedAt,
            until: nextDispatchAt(dispatches, d, plan, task),
            role,
            firstAt: t.firstAt ?? d.dispatchedAt,
          });
        } catch { /* a failing source is no source */ }
        effort = typeof found?.effort === 'string' && found.effort !== '' ? found.effort : null;
        if (effort === null) result.excluded['no-effort'] += 1;
      }
      if (effort === null) continue;
      if (!casesReady) { ensureDir(paths.cases); casesReady = true; }
      writeCase(file, {
        v: 1, sliceId, role, kind: point.kind, transcript: resolve(d.subagentFile), cutIndex: point.cutIndex, ccVersion: t.version,
        original: { model, effort }, originalTurn: normalizeAction(point.content, point.kind),
      });
      result.written += 1;
      result.byKind[point.kind] += 1;
    }
  }
  return result;
}
