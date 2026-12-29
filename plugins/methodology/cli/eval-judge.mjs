// `triqual eval judge --category <id> --sessions <file>`: runs the category's judge over the listed sessions and appends
// { sessionId, category, result, promptHash, model, auth, usage, usd, at } to <evals>/judgments/<category>.jsonl, once per
// (sessionId, promptHash). <file> is JSONL with `sessionId`, or one id per line. A session under a judgeExclude pattern
// of the taxonomy is recorded undecided/excluded and never spawned (the exclusion comes before any credential entry is
// chosen). A usage-limit or API-error outcome writes no line, so a later run judges that session. The sessions run one
// at a time through the credential chain (lib/eval-auth.mjs): a limit moves every later session to the next entry.
// A session with nothing to judge (a readable transcript, or a kept render, with no user or assistant text) is skipped:
// no model call, no line, not an error, not left. The text of a session is its kept render when there is one
// (lib/eval-renders.mjs, never written here), else the rendering of its transcript. A session whose transcript is gone with
// no kept render is counted gone: no model call, no line, not an error, not left.
// The last stdout line is `judged <n>: <entry> <k>[, ...]; errors <e>; left <m>; empty <k>; gone <g>`. It prints counts, ids and entry
// names, never transcript text or a secret. A chain entry marked paid is not used without --paid. With --paid the sessions go as
// one Message Batches job (judge-<category>, lib/eval-batch.mjs) on the paid API-key entry, cleared for session text and reserved
// against the weekly cap; a pending batch is collected by the next run of the same command. Exit codes: 0 every session got a
// line, had nothing to judge or is gone; 1 some were left (an error, a credential problem, every entry limited) or a batch
// stopped (pending included); 2 usage (a code category included).
// node: built-ins only. main() is exported for tests and runs only when this file is the entry point.
import { appendFileSync, chmodSync, openSync, closeSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AuthError, ChainExhausted, LIMIT_NOTE, PAID_NOTE, authPath, childEnv, loadChain, usableChain, withChain } from './lib/eval-auth.mjs';
import { batchAnswer, collectBatch, runBatch } from './lib/eval-batch.mjs';
import { ensureDir, evalsDir, transcriptsRoot } from './lib/eval-paths.mjs';
import { sessionRender, transcriptReadable } from './lib/eval-renders.mjs';
import { JudgePromptError, judgeInput, judgeParams, judgeSession, judgment, loadJudgePrompt, redactSecrets, spawnCapture } from './lib/eval-judge.mjs';
import { watchBatch } from './lib/eval-referee.mjs';
import { readJsonl } from './lib/eval-store.mjs';
import { TaxonomyError, judgeExcluded, loadLabelCategories, loadTaxonomy } from './lib/eval-taxonomy.mjs';
import { withStoreLock } from './lib/role-eval.mjs';

export const SUMMARY = 'run a category judge over sessions, recording pass/fail once per prompt (judge)';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_JUDGES = join(HERE, '..', 'evals', 'judges');
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CATEGORY = /^[a-z][a-z0-9-]{1,39}$/;

const USAGE = [
  'usage:',
  '  triqual eval judge --category <id> --sessions <file> [--paid]',
  '      Judges each session of <file> (JSONL with sessionId, or one id per line) with the judge prompt of the',
  '      category (plugins/methodology/evals/judges/<id>.md, front matter model: <full model id>) and appends',
  '      { sessionId, category, result, promptHash, model, auth, usage, usd, at } to <evals>/judgments/<id>.jsonl, once per',
  '      session and prompt hash. A session under a judgeExclude pattern of the taxonomy (<evals>/taxonomy.json) is',
  '      recorded undecided/excluded and never sent to a model. Transcript text is redacted for secrets before it is',
  '      sent. The model credentials come from the chain in TRIQUAL_EVAL_AUTH_FILE,',
  '      else ~/.config/triqual/eval-auth.json (no file: the ambient login). A usage limit or an API error writes no',
  '      line; the session is judged by a later run. Only category checks of kind "judge" are accepted.',
  '      A chain entry marked "paid": true in that file (it spends money) is left out of the subscription run.',
  '      --paid sends the sessions as one Message Batches job on the paid API-key entry (ANTHROPIC_API_KEY, no',
  '      ANTHROPIC_BASE_URL), which needs "sessions": true on that entry (cleared for session text) and "paidWeeklyCapUsd"',
  '      in that file: each job is reserved against the cap before it is sent. A pending batch prints its id; run the same',
  '      command again to collect it, and its sessions count as left until then.',
  '      A session whose transcript (or kept render, <evals>/review/renders/<id>.txt) holds no user or assistant text is',
  '      skipped: no model call, not an error, not left. A kept render is judged in place of a deleted transcript; a',
  '      session with neither is gone: no model call, not an error, not left.',
  '      Last line: judged <n>: <entry> <k>[, ...]; errors <e>; left <m>; empty <k>; gone <g>. Exit 0 when every session',
  '      got a line, had nothing to judge or is gone and no batch stopped, else 1.',
  '  triqual eval judge --help',
  '',
].join('\n');

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--paid') { opts.paid = true; continue; }
    const m = /^--(category|sessions)(?:=(.*))?$/s.exec(argv[i]);
    if (!m) return { error: `unknown argument ${clip(argv[i])}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return { opts };
}

// The session ids of the list file, in order, without duplicates.
function readIds(file) {
  const ids = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    let id = line;
    if (line.startsWith('{')) {
      try { id = JSON.parse(line)?.sessionId; } catch { id = undefined; }
    }
    if (typeof id === 'string' && ID.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function appendLine(file, row) {
  appendFileSync(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export async function main(argv, {
  env = process.env, stdout = process.stdout, stderr = process.stderr, now = () => new Date(), spawn = spawnCapture,
  judgesDir = DEFAULT_JUDGES, platform = process.platform, fetch, sleep,
} = {}) {
  const usage = (m) => { stderr.write(`triqual eval judge: ${m}\n${USAGE}`); return 2; };
  const fail = (m) => { stderr.write(`triqual eval judge: ${m}\n`); return 1; };
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const { opts, error } = parseArgs(argv);
  if (error) return usage(error);
  if (!opts.category || !opts.sessions) return usage('--category and --sessions are both needed');
  if (!CATEGORY.test(opts.category)) return usage('--category is not a category id');

  const home = env.HOME || homedir();
  const evals = evalsDir(env, home);
  let taxonomy;
  try {
    taxonomy = loadTaxonomy(join(evals, 'taxonomy.json'), { labels: loadLabelCategories(join(evals, 'label-categories.jsonl')) });
  } catch (err) {
    if (err instanceof TaxonomyError) return fail(err.message);
    throw err;
  }
  const category = taxonomy.categories.find((c) => c.id === opts.category);
  if (!category) return usage('unknown category');
  if (category.check !== 'judge') return usage('this category is checked by code, not by a judge');

  let prompt;
  try { prompt = loadJudgePrompt(join(judgesDir, `${opts.category}.md`)); } catch (err) {
    if (err instanceof JudgePromptError) return fail(err.message);
    throw err;
  }
  const authFile = authPath(env, home);
  let chain;
  try { chain = loadChain(authFile); } catch (err) {
    if (err instanceof AuthError) return fail(err.message);
    throw err;
  }
  let ids;
  try { ids = readIds(opts.sessions); } catch { return fail('the sessions file is unreadable'); }

  const store = new Map(readJsonl(join(evals, 'sessions.jsonl')).rows.filter((r) => typeof r.sessionId === 'string').map((r) => [r.sessionId, r]));
  const root = transcriptsRoot(env, home);
  const dir = join(evals, 'judgments');
  ensureDir(dir);
  const file = join(dir, `${opts.category}.jsonl`);
  const cwd = join(evals, 'judge-cwd');
  ensureDir(cwd);
  const bin = env.TRIQUAL_CLAUDE_BIN || 'claude';
  closeSync(openSync(file, 'a', 0o600));

  const keyOf = (id, hash = prompt.hash) => `${id}\0${hash}`;
  const done = new Set(readJsonl(file).rows.filter((r) => r.promptHash === prompt.hash).map((r) => keyOf(r.sessionId)));
  // Appends one line unless one for (session, prompt hash) is there already (re-read under the lock: two runs never duplicate).
  // fields.promptHash and fields.model are the prompt and the model the answer came from.
  const record = (id, fields) => withStoreLock(`${file}.lock`, () => {
    if (readJsonl(file).rows.some((r) => r.sessionId === id && r.promptHash === fields.promptHash)) { done.add(keyOf(id, fields.promptHash)); return false; }
    appendLine(file, {
      sessionId: id, category: opts.category, result: fields.result, ...(fields.reason === undefined ? {} : { reason: fields.reason }),
      promptHash: fields.promptHash, model: fields.model, ...(fields.auth === undefined ? {} : { auth: fields.auth }),
      ...(fields.usage === undefined ? {} : { usage: fields.usage, usd: fields.usd }),
      ...(fields.batch === undefined ? {} : { batch: fields.batch }), at: new Date(now()).toISOString(),
    });
    done.add(keyOf(id, fields.promptHash));
    return true;
  });

  const byEntry = new Map();
  let excluded = 0;
  let errors = 0;
  let judged = 0;
  const usable = usableChain(chain);
  const paidOnly = chain.length > 0 && usable.length === 0;
  const fileOf = (id) => join(root, store.get(id).projectDir, `${id}.jsonl`);
  const chainRun = withChain(usable, async ({ id, text }, entry) => judgeSession({
    category: opts.category, prompt, session: fileOf(id), render: text, spawn,
    env: childEnv(entry, env, { home }), cwd, bin,
  }));
  const nothing = new Set();
  const gone = new Set();
  let stop = null;
  const batchName = `judge-${opts.category}`;
  const units = [];
  // A unit's answer, as the CLI path writes it, under the hash the unit was submitted with. true when the answer is in place (written
  // now, or a row for that hash is there already); false is an error. A failed write throws: the job stays for the next run, which
  // collects it without a new request, and record keeps a second row out.
  const onBatchResult = (meta, { message, usage, usd, model, batchId, entry: auth }) => {
    const answer = batchAnswer(message);
    if (!answer.ended) return false;
    const j = judgment(answer.value);
    const written = record(meta.sessionId, {
      result: j.result, ...(j.result === 'undecided' ? { reason: j.reason } : {}), promptHash: meta.promptHash, model, auth, usage, usd, batch: batchId,
    });
    if (written) {
      judged += 1;
      byEntry.set(auth, (byEntry.get(auth) ?? 0) + 1);
    }
    return true;
  };
  // A batch that threw (a row that could not be written, a lock timeout): the job is still there, named by its error code only.
  const batchFailed = (err) => {
    stderr.write(`triqual eval judge: batch ${batchName} failed: ${err?.code ?? err?.name ?? 'error'}; run the same command again\n`);
    return 1;
  };
  // One line for a batch's error types and their counts, when it has any.
  const batchErrors = (types) => {
    const counts = Object.entries(types).map(([type, n]) => `${type} ${n}`);
    if (counts.length > 0) stderr.write(`triqual eval judge: batch errors: ${counts.join(', ')}\n`);
  };
  let watch = null;
  let failed = []; // the metas of the collected job's failed units
  // --paid: the job of an earlier run is collected first; a stop ends the sessions' asking, and the loop still makes its present decisions.
  if (opts.paid) {
    watch = watchBatch(evals, batchName, onBatchResult);
    let got;
    try {
      got = await collectBatch({ evals, name: batchName, chain, authFile, onResult: watch.onResult, client: watch.client, fetch, home, sleep, now });
    } catch (err) {
      return batchFailed(err);
    }
    failed = watch.failed();
    if (got !== null) {
      errors += got.errors;
      if (got.note !== null) stderr.write(`triqual eval judge: ${got.note}\n`);
      batchErrors(got.errorTypes);
      stop = got.stop;
    }
  }

  for (const id of ids) {
    if (done.has(keyOf(id))) continue;
    const s = store.get(id);
    if (s === undefined || typeof s.projectDir !== 'string') {
      errors += 1;
      stderr.write(`triqual eval judge: ${id}: not in the sessions store; run "triqual eval review sample" first\n`);
      continue;
    }
    if (judgeExcluded(s.project ?? null, taxonomy.judgeExclude, { home, platform })) {
      if (record(id, { result: 'undecided', reason: 'excluded', promptHash: prompt.hash, model: prompt.model })) excluded += 1;
      continue;
    }
    const text = sessionRender(evals, { sessionId: id, file: fileOf(id) });
    if (text.trim() === '') { (transcriptReadable(fileOf(id)) ? nothing : gone).add(id); continue; }
    if (stop !== null) continue;
    if (opts.paid) {
      units.push({ meta: { sessionId: id, promptHash: prompt.hash }, params: judgeParams(prompt, judgeInput({ category: opts.category, prompt, session: fileOf(id), render: text })) });
      continue;
    }
    let ran;
    try {
      ran = await chainRun.run({ id, text });
    } catch (err) {
      if (err instanceof ChainExhausted) {
        stderr.write(paidOnly ? `triqual eval judge: ${PAID_NOTE}\n` : `triqual eval judge: ${LIMIT_NOTE} (tried: ${err.tried.join(', ')})\n`);
        stop = 'limit';
        continue;
      }
      if (err instanceof AuthError) { stderr.write(`triqual eval judge: ${err.message}\n`); stop = 'auth'; continue; }
      throw err;
    }
    const { result: out, entry } = ran;
    if (out.error !== undefined) {
      errors += 1;
      stderr.write(`triqual eval judge: ${id}: ${redactSecrets(out.error).text}\n`);
      continue;
    }
    const fields = { result: out.result, ...(out.result === 'undecided' ? { reason: out.reason } : {}), auth: entry.name, usage: out.usage, usd: out.usd };
    if (record(id, { ...fields, promptHash: prompt.hash, model: prompt.model })) { judged += 1; byEntry.set(entry.name, (byEntry.get(entry.name) ?? 0) + 1); }
  }
  if (units.length > 0) {
    let sent;
    try {
      sent = await runBatch({ evals, name: batchName, command: 'judge', chain, sessions: true, authFile, model: prompt.model, units, onResult: onBatchResult, client: watch.client, fetch, home, sleep, now });
    } catch (err) {
      return batchFailed(err);
    }
    // A session that failed in the collected job and was sent again is counted by the new batch alone.
    errors += sent.errors - watch.askedAgain(failed, units, (meta) => meta.sessionId);
    if (sent.note !== null) stderr.write(`triqual eval judge: ${sent.note}\n`);
    batchErrors(sent.errorTypes);
    stop = sent.stop;
  }

  const left = ids.filter((id) => !done.has(keyOf(id)) && !nothing.has(id) && !gone.has(id)).length;
  if (excluded > 0) stdout.write(`excluded ${excluded}\n`);
  const pairs = [...byEntry].map(([name, k]) => `${name} ${k}`).join(', ');
  stdout.write(`judged ${judged}: ${pairs === '' ? 'none' : pairs}; errors ${errors}; left ${left}; empty ${nothing.size}; gone ${gone.size}\n`);
  return left > 0 || stop !== null ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
