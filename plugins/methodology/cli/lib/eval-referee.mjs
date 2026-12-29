// The referee of the evals: where a category judge and the session's category label disagree, a model reads the session
// once more and rules; the ruling is kept in <evals>/rulings.jsonl and the label file follows it. A session under the
// taxonomy's judgeExclude is never sent. node: built-ins only.
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askModel, appendPrivate } from './eval-ask.mjs';
import * as api from './eval-api.mjs';
import { batchAnswer, collectBatch, jobFile, runBatch } from './eval-batch.mjs';
import { AuthError, ChainExhausted, childEnv, usableChain, withChain } from './eval-auth.mjs';
import { redactSecrets } from './eval-judge.mjs';
import { ensureDir } from './eval-paths.mjs';
import { replacePersonal } from './eval-personal.mjs';
import { personalNames, sessionRender, transcriptReadable } from './eval-renders.mjs';
import { readJsonl } from './eval-store.mjs';
import { loadLabelCategories, loadRulings } from './eval-taxonomy.mjs';
import { withStoreLock } from './role-eval.mjs';

const QUOTE_CHARS = 300;
const WHY_CHARS = 400;
const MISLEADING_CHARS = 500;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const REFEREE_SCHEMA = {
  type: 'object',
  properties: { present: { type: 'boolean' }, quote: { type: 'string' }, why: { type: 'string' }, misleading: { type: 'string' } },
  required: ['present', 'quote', 'why', 'misleading'],
  additionalProperties: false,
};

// The sessions (of `sessions`, in order) that are not excluded, have a line in `labelCategories` (Map sessionId ->
// [category]), have a pass or fail verdict of `category` under the judge `version` (a prompt hash), whose verdict
// contradicts the label (fail against a label without the category, pass against one with it) and that have no ruling
// in `rulings` (a Map from loadRulings) for the category. [{ session, judge: 'pass'|'fail' }].
export function disagreements({ category, sessions, labelCategories, judgments, version, rulings }) {
  const verdict = new Map();
  for (const j of judgments ?? []) {
    if (isObject(j) && j.promptHash === version && (j.category === undefined || j.category === category) && typeof j.sessionId === 'string'
      && (j.result === 'pass' || j.result === 'fail')) verdict.set(j.sessionId, j.result);
  }
  const out = [];
  for (const session of sessions) {
    if (session.excluded === true) continue;
    const labeled = labelCategories?.get(session.sessionId);
    const judge = verdict.get(session.sessionId);
    if (labeled === undefined || judge === undefined) continue;
    if ((judge === 'fail') === labeled.includes(category)) continue;
    if (rulings?.has(`${session.sessionId}\0${category}`)) continue;
    out.push({ session, judge });
  }
  return out;
}

// Rewrites <evals>/label-categories.jsonl through a temp file and a rename (mode 0600), under the store lock, so that on
// each existing line a category with a ruling in `rulings` (a Map from loadRulings) is present exactly when the ruling's
// `present` is true. A line with no ruling, the line order and every other category stay as they are; a changed line is
// written as JSON, an unchanged one byte for byte; no line is added. Returns the number of lines changed.
export function applyRulings({ evals, rulings }) {
  const file = join(evals, 'label-categories.jsonl');
  const bySession = new Map();
  for (const [key, r] of rulings) {
    const [sessionId, category] = key.split('\0');
    if (!bySession.has(sessionId)) bySession.set(sessionId, []);
    bySession.get(sessionId).push([category, r.present === true]);
  }
  if (bySession.size === 0) return 0;
  return withStoreLock(`${file}.lock`, () => {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { return 0; }
    let changed = 0;
    const out = text.split('\n').map((line) => {
      let row;
      try { row = JSON.parse(line); } catch { return line; }
      if (!isObject(row) || typeof row.sessionId !== 'string' || !Array.isArray(row.categories) || !row.categories.every((c) => typeof c === 'string')) return line;
      let categories = [...row.categories];
      for (const [category, present] of bySession.get(row.sessionId) ?? []) {
        const has = categories.includes(category);
        if (present && !has) categories = [...categories, category];
        else if (!present && has) categories = categories.filter((c) => c !== category);
      }
      if (categories.length === row.categories.length && categories.every((c, i) => c === row.categories[i])) return line;
      changed += 1;
      return JSON.stringify({ ...row, categories });
    });
    if (changed === 0) return 0;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, out.join('\n'), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    return changed;
  });
}

// The checked ruling fields of an answer, or null when it fails the schema (done here, whatever the model was told).
function checked(answer) {
  if (!isObject(answer) || typeof answer.present !== 'boolean' || typeof answer.quote !== 'string'
    || typeof answer.why !== 'string' || typeof answer.misleading !== 'string') return null;
  return { present: answer.present, quote: answer.quote.slice(0, QUOTE_CHARS), why: answer.why.slice(0, WHY_CHARS), misleading: answer.misleading.slice(0, MISLEADING_CHARS) };
}

// The text a referee call is sent, on both paths: the prompt, the category ({ id, name, definition }), the judge's verdict
// word, the label, the reference quote (cleaned here: it may be cut from a text whose personal data was not replaced; null
// when there is none) and the rendered session.
export function refereeInput({ prompt, category, judge, labeled, quote, names, rendered }) {
  const cleaned = quote === null ? 'none' : replacePersonal(redactSecrets(quote).text, names, { excerpt: true });
  return `${prompt.body}\n\nFailure category: ${category.id} (${category.name})\nDefinition: ${category.definition}\nThe judge said: ${judge}\n`
    + `The label says: ${labeled ? 'present' : 'absent'}\nReference quote: ${cleaned}\n\n--- session transcript ---\n${rendered}`;
}

// The job of the referee's batches (<evals>/batch/referee.json) and the params of one of its requests: the model, the
// answer's size and schema (the effort only when the prompt names one) and the input as the one user message.
const JOB = 'referee';
const MAX_TOKENS = 8000;
const paramsOf = (prompt, input) => ({
  model: prompt.model,
  max_tokens: MAX_TOKENS,
  output_config: { format: { type: 'json_schema', schema: REFEREE_SCHEMA }, ...(prompt.effort ? { effort: prompt.effort } : {}) },
  messages: [{ role: 'user', content: input }],
});

// The category's quote on the session's (first) line of <evals>/review/reference.jsonl, or null.
function referenceQuotes(evals) {
  const out = new Map();
  for (const r of readJsonl(join(evals, 'review', 'reference.jsonl')).rows) {
    if (typeof r.sessionId === 'string' && !out.has(r.sessionId)) out.set(r.sessionId, r.categories);
  }
  return (sessionId, category) => {
    const q = out.get(sessionId)?.[category]?.quote;
    return typeof q === 'string' && q.trim() !== '' ? q : null;
  };
}

// A batch outcome counts its errors without naming their units, and does not say which units a new batch sent. This
// watches both, for `judge` and the referee: give `onResult` and `client` to the collect, then read failed() (the metas of
// the collected job's errored and unusable results) before the send, whose results go through the same client; give
// `client` to the send, then askedAgain() counts the failed metas among the units it sent (none without a batch id).
export function watchBatch(evals, name, onResult) {
  let job = [];
  try { job = JSON.parse(readFileSync(jobFile(evals, name), 'utf8')).units ?? []; } catch { /* no job, or one collectBatch reports */ }
  const errored = new Set();
  const unusable = [];
  let requests = 0;
  return {
    onResult: (meta, reply) => {
      const stored = onResult(meta, reply);
      if (stored !== true) unusable.push(meta);
      return stored;
    },
    client: {
      ...api,
      batchResults: async (...args) => {
        const answers = await api.batchResults(...args);
        for (const r of answers.results ?? []) if (r.type === 'errored') errored.add(r.id);
        return answers;
      },
      createBatch: async (list, ...args) => {
        const created = await api.createBatch(list, ...args);
        if (typeof created.id === 'string') requests = list.length;
        return created;
      },
    },
    failed: () => [...unusable, ...(errored.size === 0 ? [] : job.filter((u) => errored.has(u.id)).map((u) => u.meta))],
    // The units a send takes are the first ones of `units`.
    askedAgain: (failed, units, keyOf) => {
      const sent = new Set(units.slice(0, requests).map((u) => keyOf(u.meta)));
      return failed.filter((meta) => sent.has(keyOf(meta))).length;
    },
  };
}

// Rules on every disagreement of `categories` ([{ category, judgments, version }] with the category's id, name and
// definition) over `sessions` (sampleSessions rows), then applies the rulings to the label file.
// { refereed, byEntry, errors, errorTypes, left, empty, applied, stop, note }: stop is null, 'limit' or 'auth', or the stop
// word of the batch (lib/eval-batch.mjs; its note is `note`); errorTypes holds one { type: count } per batch read. A batch
// collect or send that threw (a ruling that cannot be written) returns { failed: <its code> } alone. A ruling is
// appended only when the rulings file, re-read under the store lock, has none for the pair yet. The text of a session is its
// kept render when there is one (lib/eval-renders.mjs; never written here), else the rendering of its transcript. A pair whose
// session has nothing to judge (a readable transcript, or a kept render, with no text) is skipped: no model call, not an error,
// not in `left`; `empty` counts those pairs. A transcript that is gone with no kept render is an error and stays left. `left`
// counts the disagreements that still have no ruling, those skipped apart; a limit on every chain entry stops with 'limit', an
// unreadable credential source with 'auth'.
// `batch` ({ authFile, fetch, sleep }) sends the asks as one Message Batch (job "referee", lib/eval-batch.mjs) on the paid
// entry cleared for session text, the spend cap applied; a batch not yet ended stops 'pending' with its note. Without it the
// asks go one at a time through the chain's subscription entries (`chain` is the whole chain: paid entries are left out here).
export async function runReferee({ evals, sessions, categories, prompt, chain, spawn, env, home, cwd, bin, now = () => new Date(), batch }) {
  const file = join(evals, 'rulings.jsonl');
  ensureDir(dirname(file));
  const labels = loadLabelCategories(join(evals, 'label-categories.jsonl'));
  const quoteOf = referenceQuotes(evals);
  const names = personalNames(evals);
  const byEntry = {};
  let refereed = 0;
  let errors = 0;
  let stop = null;
  let note = null;
  const errorTypes = [];
  const record = (row) => withStoreLock(`${file}.lock`, () => {
    if (loadRulings(file).has(`${row.sessionId}\0${row.category}`)) return false;
    appendPrivate(file, row);
    return true;
  });
  const pending = (c) => disagreements({ category: c.id, sessions, labelCategories: labels, judgments: c.judgments, version: c.version, rulings: loadRulings(file) });
  // The input of a pair, or null when it has nothing to send (no text: not an error; a transcript that is gone: an error).
  const inputOf = (c, { session, judge }) => {
    const rendered = sessionRender(evals, session);
    if (rendered.trim() === '') {
      if (!transcriptReadable(session.file)) errors += 1;
      return null;
    }
    return refereeInput({ prompt, category: c, judge, labeled: labels.get(session.sessionId).includes(c.id), quote: quoteOf(session.sessionId, c.id), names, rendered });
  };

  if (batch) {
    // A ruling already there for the pair is the answer kept, not an error; a reply that fails the schema or stops early is one.
    const onResult = (meta, { message, usage, usd, model, entry, batchId }) => {
      const { ended, value } = batchAnswer(message);
      const fields = ended ? checked(value) : null;
      if (fields === null) return false;
      const written = record({
        sessionId: meta.sessionId, category: meta.category, present: fields.present, source: 'referee', judge: meta.judge,
        quote: fields.quote, why: fields.why, misleading: fields.misleading, promptHash: meta.promptHash, model, auth: entry,
        usage, usd, at: new Date(now()).toISOString(), batch: batchId,
      });
      if (written) {
        byEntry[entry] = (byEntry[entry] ?? 0) + 1;
        refereed += 1;
      }
      return true;
    };
    // The job of an earlier run is collected first; a run that stops there asks nothing new. A collect or send that
    // threw leaves its job there and is named by its code only.
    const threw = (err) => ({ failed: err?.code ?? err?.name ?? 'error' });
    const keyOf = (meta) => `${meta.sessionId}\0${meta.category}`;
    const watch = watchBatch(evals, JOB, onResult);
    let collected;
    try {
      collected = await collectBatch({ evals, name: JOB, chain, authFile: batch.authFile, onResult: watch.onResult, client: watch.client, fetch: batch.fetch, home, sleep: batch.sleep, now });
    } catch (err) {
      return threw(err);
    }
    const failed = watch.failed();
    if (collected !== null) {
      errors += collected.errors;
      errorTypes.push(collected.errorTypes);
      if (collected.stop !== null) { stop = collected.stop; note = collected.note; }
    }
    if (stop === null) {
      const units = [];
      for (const c of categories) {
        for (const pair of pending(c)) {
          const input = inputOf(c, pair);
          if (input !== null) units.push({ meta: { sessionId: pair.session.sessionId, category: c.id, judge: pair.judge, promptHash: prompt.hash }, params: paramsOf(prompt, input) });
        }
      }
      if (units.length > 0) {
        let sent;
        try {
          sent = await runBatch({ evals, name: JOB, command: 'referee', chain, sessions: true, authFile: batch.authFile, model: prompt.model, units, onResult, client: watch.client, fetch: batch.fetch, home, sleep: batch.sleep, now });
        } catch (err) {
          return threw(err);
        }
        // A pair that failed in the collected job and was sent again is counted by the new batch alone.
        errors += sent.errors - watch.askedAgain(failed, units, keyOf);
        errorTypes.push(sent.errorTypes);
        stop = sent.stop;
        note = sent.note;
      }
    }
  } else {
    const runner = withChain(usableChain(chain), async (input, entry) => askModel({
      model: prompt.model, input, schema: REFEREE_SCHEMA, spawn, env: childEnv(entry, env ?? {}, { home }), cwd, bin,
    }));
    for (const c of categories) {
      if (stop !== null) break;
      for (const pair of pending(c)) {
        const input = inputOf(c, pair);
        if (input === null) continue;
        let outcome;
        try {
          outcome = await runner.run(input);
        } catch (err) {
          if (err instanceof ChainExhausted) { stop = 'limit'; break; }
          if (err instanceof AuthError) { stop = 'auth'; break; }
          throw err;
        }
        const fields = outcome.result.answer === undefined ? null : checked(outcome.result.answer);
        if (fields === null) { errors += 1; continue; }
        const written = record({
          sessionId: pair.session.sessionId, category: c.id, present: fields.present, source: 'referee', judge: pair.judge, quote: fields.quote,
          why: fields.why, misleading: fields.misleading, promptHash: prompt.hash, model: prompt.model, auth: outcome.entry.name,
          usage: outcome.result.usage, usd: outcome.result.usd, at: new Date(now()).toISOString(),
        });
        if (!written) continue;
        byEntry[outcome.entry.name] = (byEntry[outcome.entry.name] ?? 0) + 1;
        refereed += 1;
      }
    }
  }
  const applied = applyRulings({ evals, rulings: loadRulings(file) });
  // A pair with no text is skipped, so it is counted in `empty` and not in `left`; a gone transcript stays left.
  const noText = (session) => sessionRender(evals, session).trim() === '' && transcriptReadable(session.file);
  let empty = 0;
  let left = 0;
  for (const c of categories) {
    for (const { session } of pending(c)) { if (noText(session)) empty += 1; else left += 1; }
  }
  return { refereed, byEntry, errors, errorTypes, left, empty, applied, stop, note };
}
