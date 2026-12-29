// The screen of the replay cases: the oracle and null check of every case that has not passed it, then, for each checked case
// without `fair`, one question to a model outside the matrix: is the case fair (`INSTRUCTIONS`)? It is never given a run
// result or a path the repository excludes. node: built-ins only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as api from './eval-api.mjs';
import { batchAnswer, collectBatch, jobFile, runBatch } from './eval-batch.mjs';
import { appendPrivate, askModel, NEVER_PAID_NOTE } from './eval-ask.mjs';
import { apiKeyEntry, childEnv, spendNote, usableChain, withChain } from './eval-auth.mjs';
import { hasEmptyToken, methodologyPluginDir, subscriptionEntries } from './eval-matrix-agent.mjs';
import { readJsonl } from './eval-store.mjs';
import { caseRole, loadCases, namesLostBrief, writeCaseJson } from './eval-matrix-cases.mjs';
import { changedByCleaning, cleanerOf } from './eval-matrix-clean.mjs';
import { existsAt } from './eval-matrix-git.mjs';
import { validateCase } from './eval-matrix-grade.mjs';
import { gitEnv, isExcluded, runShell, sourceRepo } from './eval-matrix-repos.mjs';
import { briefPaths } from './eval-matrix-text.mjs';
import { agentEnv, installDirs, sandboxAvailable, sandboxPath, sandboxProfile, sandboxed, unitDirs } from './eval-matrix-sandbox.mjs';
import { capLeft } from './eval-spend.mjs';

export const SCREEN_MODEL = 'claude-fable-5-2';
// A case whose diff (added plus removed lines, the excluded paths not counted) is larger than this is not asked: it is skipped.
export const SCREEN_MAX_CHANGED = 800;
// The output cap of one question on the batch path.
const BATCH_MAX_TOKENS = 8000;
const NO_API_KEY = 'no paid entry with an Anthropic API key';

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const SANDBOX = { available: sandboxAvailable, wrap: sandboxed };
// The check results that are a verdict on the case. Every other one but `pass` decides nothing and the case is left as it was.
const CHECK_WHY = {
  'passes-at-base': 'the hidden tests pass on the untouched base',
  'fails-at-original': 'the original change does not pass the hidden tests',
};
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'quotes', 'why'],
  properties: {
    verdict: { type: 'string', enum: ['fair', 'unfair', 'unknown'] },
    quotes: { type: 'array', items: { type: 'string' } },
    why: { type: 'string' },
  },
};
// The three ways a case is unfair. The copy is what a graded run gives its agent: a clone that holds one commit, after the
// repository's setup command, and a sandbox that opens, of the files under the home, the unit's copy of the brief files and
// the installed plugin, which the agent also loads (files outside the home stay readable; the model is told "only", which
// errs toward not held). The plugin's path changes with every version, so a brief that names a
// file there is served only until the next update. Nearly every harvested brief names the test lock of the plugin cache,
// which a run replaces by its own, so a helper command is said not to count. The model is not told which paths a
// repository's entry excludes: nothing of them is sent. The file the model names for an `unknown` is not stored (only the
// case id is kept): the clause stays because it makes the model look for the code it lacks before it answers; on the one
// case decided by files not shown it answered `fair` in 4 of 7 asks without the clause and in 2 of 7 with it, too few to prove.
const INSTRUCTIONS = [
  'You screen a coding task for an evaluation. A programmer gets only the brief and the repository at its base version, and the',
  'work is graded by the hidden tests. The programmer works in a copy that holds that one version and what its setup installs,',
  'such as its dependencies: no earlier commit or other git history. Of the rest of the machine the programmer has only the',
  'brief files shown below and a plugin named methodology, whose skills the programmer can use by name. A file named by a path',
  'into one version of that plugin is there only while that version is installed, so count it as not held. The original diff',
  'is one solution. The task is unfair in any of these three cases:',
  '1. The brief does not state everything those tests check (names, values, messages, formats, behaviors) that the programmer',
  '   could not tell from the base version.',
  '2. The brief or a brief file sends the programmer to something the copy does not hold, for rules that bind the work, for',
  '   requirements or for sources: an earlier version of a file, or a file elsewhere on the machine. A programmer who cannot',
  '   read what binds the work stops, whether or not the tests check it. A helper command the copy lacks, such as a wrapper',
  '   to run the tests through, is not such a case: the tests run without it.',
  '3. A hidden test would fail another solution that does what the brief asks, because it accepts only one of several ways',
  '   the brief and the base version leave open, such as one way of calling a dependency or one of several equivalent outputs.',
  '   Take the assertions on an exact text, call or structure one by one. For each, find every place where the base version',
  '   already does the same kind of thing (each declaration, call or message of that kind) and read what the words of the',
  '   brief allow. When those give more than one way and the brief does not choose between them, the assertion must accept',
  '   each one: that the original diff took the way the test accepts does not make it the only one.',
  'A step the tests do not check, such as a report or a progress entry, makes no task unfair by itself, also when the brief',
  'points outside the copy for how to do that step.',
  'Of the base version you are shown only the files the original diff changes. Answer verdict "fair", "unfair" or "unknown",',
  'and say why in a sentence or two. Answer "unknown" when the verdict rests on code of the base version that is not shown',
  'below, and name the file you would need. For "unfair", `quotes` holds exact text copied from the material below, character',
  'for character, that shows what the tests check and the brief does not state, what the brief sends the programmer to that',
  'the copy does not hold, or what a test accepts only one way of.',
].join('\n');

function store(kase, changes) {
  Object.assign(kase, changes);
  writeCaseJson(kase.dir, kase);
}

// The entry and source repository of a case; null when its repository is not listed (it is never read then) or does not hold
// the case's commits.
function sourceOf(kase, repos) {
  const entry = Object.hasOwn(repos, kase.repoName) ? repos[kase.repoName] : null;
  const repo = entry && sourceRepo(kase, entry);
  return repo ? { repo, entry } : null;
}

// The oracle and null check of one case in a new unit under `runRoot`; the profile file is beside the unit root, not in it.
function checkCase(kase, { repo, entry }, { runRoot, name, evals, env, home, sandbox }) {
  const unit = unitDirs(join(runRoot, name));
  const profileFile = join(runRoot, `${name}.sb`);
  const allowRead = installDirs({ execPath: process.execPath });
  writeFileSync(profileFile, sandboxProfile({ home, runRoot, unitRoot: unit.root, allowRead, denyRead: [evals, repo] }), { mode: 0o600 });
  const unitEnv = { ...env, PATH: sandboxPath({ env, bin: unit.bin, home }) };
  // A profile that cannot be applied (inside another sandbox) fails every test run, which would read as a verdict on the case.
  if (!runShell(unit.root, 'true', { timeoutSeconds: 60, env: unitEnv, wrap: sandbox.wrap, profileFile }).ok) return 'launch-failed';
  // The test command runs as a graded run does, with the allowlist environment and no credential; setup keeps `unitEnv`.
  const allowed = Object.entries(agentEnv({ env, unit, home })).map(([key, value]) => `${key}=${value}`);
  const wrap = (argv, options) => sandbox.wrap(['/usr/bin/env', '-i', ...allowed, ...argv], options);
  return validateCase({ repo, kase, entry, env: unitEnv, unit, profileFile, wrap });
}

// git's stdout in `repo`. A failure throws, so a case is never sent in part.
function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { env: gitEnv(), encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
  if (r.status !== 0 || r.error) throw new Error('git failed');
  return r.stdout;
}

// The git command and the revision range of a case's diff: what the model reads and what the size limit counts.
function diffArgs(kase, entry) {
  const diff = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
  const range = [kase.base, kase.original, '--', '.', ...(entry.exclude ?? []).map((p) => `:(exclude,literal)${p}`)];
  return { diff, range };
}

// What the model reads, as { title, text }: the brief, with the tracked files it names as they are at base, the hidden tests,
// the original diff and the base version of the files it touches. git applies the exclude list as literal paths, as the clone
// did, so nothing at or under one of them is read.
function caseParts(kase, { repo, entry }) {
  const { diff, range } = diffArgs(kase, entry);
  const rows = git(repo, [...diff, '--name-status', '-z', ...range]).split('\0');
  const touched = new Map();
  for (let i = 0; i + 1 < rows.length; i += 2) touched.set(rows[i + 1], rows[i]);
  const files = join(kase.dir, 'files');
  const briefs = existsSync(files) ? readdirSync(files).sort() : [];
  const at = (sha, path) => git(repo, ['show', `${sha}:${path}`]);
  return [
    { title: 'Brief', text: String(kase.prompt ?? '') },
    ...briefs.map((name) => ({ title: `Brief file ${name}`, text: readFileSync(join(files, name), 'utf8') })),
    ...briefPaths(String(kase.prompt ?? '')).filter((p) => !isExcluded(p, entry.exclude) && existsAt(repo, kase.base, p))
      .map((p) => ({ title: `Brief file ${p}`, text: at(kase.base, p) })),
    ...(kase.hiddenTests ?? []).filter((p) => touched.has(p)).map((p) => ({ title: `Hidden test ${p}`, text: at(kase.original, p) })),
    { title: 'Original diff', text: git(repo, [...diff, ...range]) },
    ...[...touched].filter(([, status]) => status !== 'A').map(([p]) => ({ title: `Base version of ${p}`, text: at(kase.base, p) })),
  ];
}

// The added plus removed lines of a case's diff, with the range and excludes of caseParts; a binary file's `-` counts 0.
export function changedLines(kase, { repo, entry }) {
  const { diff, range } = diffArgs(kase, entry);
  return git(repo, [...diff, '--numstat', ...range]).split('\n').reduce((sum, row) => {
    const [added, removed] = row.split('\t');
    return sum + (Number(added) || 0) + (Number(removed) || 0);
  }, 0);
}

// The question of a case: its input (the instructions and the cleaned material, as sent) and the material; null when the case
// cannot be sent as stored (no listed repository, a git failure, or no material).
export function screenQuestion(kase, { repos, clean }) {
  let parts = null;
  try {
    const source = sourceOf(kase, repos);
    parts = source && caseParts(kase, source);
  } catch { /* counted as failed */ }
  const material = parts && clean(parts.map((p) => `## ${p.title}\n\n${p.text}`).join('\n\n'));
  return material ? { input: `${INSTRUCTIONS}\n\n${material}\n`, material } : null;
}

// true (fair), false (unfair) or null (`fair` stays unset). `unfair` needs a quote, and every quote must be in the material the
// model read (cleaned, as sent).
function fairness({ verdict, quotes }, material) {
  if (verdict === 'fair') return true;
  const found = (q) => typeof q === 'string' && q.trim() !== '' && material.includes(q);
  return verdict === 'unfair' && Array.isArray(quotes) && quotes.length > 0 && quotes.every(found) ? false : null;
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// An answer in the schema's shape: a verdict of the enum, quotes that are strings and a why.
const isAnswer = (a) => isObject(a) && SCHEMA.properties.verdict.enum.includes(a.verdict)
  && Array.isArray(a.quotes) && a.quotes.every((q) => typeof q === 'string') && typeof a.why === 'string';
// A case that is sent as stored: its brief is there and cleaning leaves it as it is.
const sendable = (kase, clean, pluginDir) => !changedByCleaning(kase, clean) && !namesLostBrief(kase.prompt, pluginDir);

// The added plus removed lines of a case, or null when its diff cannot be read.
function linesOf(kase, repos) {
  try {
    const source = sourceOf(kase, repos);
    return source ? changedLines(kase, source) : null;
  } catch {
    return null;
  }
}

// The request of one question on the batch path: the model, the schema as the output format, the question as the message.
const paramsOf = (model, input) => ({
  model, max_tokens: BATCH_MAX_TOKENS, output_config: { format: { type: 'json_schema', schema: SCHEMA } },
  messages: [{ role: 'user', content: input }],
});

// The subscription entries a call may use; throws without one (a paid entry is never asked) or with an empty token.
function subscriptionsOf(chain, env, home) {
  const entries = subscriptionEntries(chain);
  if (entries.length === 0) throw new Error(NEVER_PAID_NOTE);
  if (hasEmptyToken(entries, env.HOME || home)) throw new Error('a credential entry has an empty token');
  return entries;
}

// What the paid path needs before a check or a question: a weekly cap, and a paid entry that may call the API.
function paidPreflight(chain, authFile, now) {
  if (capLeft({ authFile, now }).cap === null) throw new Error(spendNote({ reason: 'no-cap' }, authFile));
  if (apiKeyEntry(usableChain(chain, { paid: true, sessions: false })) === null) throw new Error(NO_API_KEY);
}

// One call of the model per question on the subscription entries; a limit moves to the next entry (withChain).
function askerOf(entries, { model, spawn, env, home }) {
  return withChain(entries, async (input, entry) => {
    const cwd = mkdtempSync(join(tmpdir(), 'eval-matrix-screen-ask-'));
    try {
      return await askModel({
        model, input, schema: SCHEMA, spawn, cwd, env: childEnv(entry, env, { home: env.HOME || home }),
        bin: env.TRIQUAL_CLAUDE_BIN || 'claude',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

// The fields a command reports after its answers: the answers with no usable output, the units not answered, the batch's stop
// and note, and on the paid path the cap and the spend after the run (null otherwise).
function tailOf({ errors = 0, left = 0, stop = null, note = null }, { paid, authFile, now }) {
  const { cap, spent } = paid ? capLeft({ authFile, now }) : { cap: null, spent: null };
  return { errors, left, stop, note, cap, spent };
}

// Stores one answer of a case: its label (`fair`, `fairWhy`, unless `compare`) when the verdict is decided and the case has
// none (one set while a batch waited stays), and one log line. Returns the verdict.
function record(kase, { answer, material, question, role, model, logFile, now, compare, batch, usage, usd, auth }) {
  const fair = fairness(answer, material);
  const verdict = fair === null ? 'unknown' : fair ? 'fair' : 'unfair';
  if (!compare && fair !== null && typeof kase.fair !== 'boolean') store(kase, { fair, fairWhy: String(answer.why ?? '') });
  appendPrivate(logFile, {
    v: 1, at: now().toISOString(), role, case: kase.id, model, verdict, question, compare,
    ...(compare ? { stored: kase.fair } : {}), usage, usd, auth, ...(batch === undefined ? {} : { batch }),
  });
  return verdict;
}

// The onResult of the batch library. The case is read from disk when its answer comes in, since the batch may have waited for
// an hour: a unit's answer is stored only when its case still holds the question the batch was sent with, and a case already
// logged for this batch is not written again. It never throws: a failure is an unusable answer, and a case that cannot be
// read or stored is recorded in `failed`.
function batchHandler({ out, evals, repos, clean, role, model, logFile, now, compare }) {
  const logged = new Map(readJsonl(logFile).rows.filter((r) => typeof r.batch === 'string').map((r) => [`${r.case}|${r.batch}`, r.verdict]));
  const failed = (id) => {
    out.failed.push(id);
    return false;
  };
  return (meta, got) => {
    try {
      const kase = loadCases(evals, { role }).find((c) => c.id === meta.case);
      const question = kase ? screenQuestion(kase, { repos, clean }) : null;
      if (question === null || sha256(question.input) !== meta.question) return failed(meta.case);
      const key = `${meta.case}|${got.batchId}`;
      if (!logged.has(key)) {
        const { ended, value } = batchAnswer(got.message);
        if (!ended || !isAnswer(value)) return failed(meta.case);
        logged.set(key, record(kase, {
          answer: value, material: question.material, question: meta.question, role, model, logFile, now, compare,
          batch: got.batchId, usage: got.usage, usd: got.usd, auth: got.entry,
        }));
      }
      out[logged.get(key)].push(meta.case);
      return true;
    } catch {
      out.failed.push(meta.case);
      return false;
    }
  };
}

// The paid path's start, shared by both commands: the job of `name` is collected first. Its stop is the command's outcome
// (`{ stopped }`); otherwise the paid entry and the cap are checked, and the collect's errors are returned with `unusable`,
// the case of each of them (an errored result, or an answer `onResult` did not take). The units the collect left unanswered
// are not counted here: a command asks them again in its own batch, whose `left` counts them.
async function collectFirst({ evals, name, chain, authFile, onResult, fetch, home, sleep, now }) {
  // The units are read before the collect moves the job: a result names its unit's id only.
  let units = [];
  try {
    ({ units } = JSON.parse(readFileSync(jobFile(evals, name), 'utf8')));
  } catch { /* no job, or one the collect reports */ }
  const errored = new Set();
  const refused = new Set();
  const client = {
    ...api,
    batchResults: async (...args) => {
      const got = await api.batchResults(...args);
      for (const r of got.results ?? []) if (r.type === 'errored') errored.add(r.id);
      return got;
    },
  };
  const take = (meta, got) => {
    const taken = onResult(meta, got);
    if (!taken) refused.add(meta.case);
    return taken;
  };
  const job = await collectBatch({ evals, name, chain, authFile, onResult: take, fetch, home, sleep, now, client });
  if (job !== null && job.stop !== null) return { stopped: tailOf(job, { paid: true, authFile, now }) };
  paidPreflight(chain, authFile, now);
  const unusable = units.filter((u) => errored.has(u.id) || refused.has(u.meta.case)).map((u) => u.meta.case);
  return { errors: job?.errors ?? 0, unusable };
}

// Screens the role's cases and returns the ids per outcome: `checked` went through the oracle and null check, `failed` did not
// pass it or could not be asked, `skipped` has a diff over SCREEN_MAX_CHANGED lines, and `fair`, `unfair` and `unknown` are the
// model's answers of this call. Each answer is logged to <evals>/matrix/screen.jsonl, and an `unknown` logged for the same case,
// model and question is not asked again. Without `paid` the questions go one call each on a subscription entry of `chain`
// (throws without one, without a sandbox, or with ChainExhausted when all of them hit a limit). With `paid` they go as one batch
// of the paid entry, named by the case store's role and the model; the batch is collected first, and a stop ends the command
// there. A failed answer of the collected batch whose case is asked again is left to the new batch to count.
export async function screenCases({ role, model = SCREEN_MODEL, evals, repos, env, home, chain, spawn, sandbox = SANDBOX, now = () => new Date(), paid = false, authFile, fetch, sleep }) {
  if (!sandbox.available()) throw new Error('no sandbox: /usr/bin/sandbox-exec is needed');
  const entries = paid ? [] : subscriptionsOf(chain, env, home);
  // What the model reads is cleaned as one text; a names list that cannot be read throws here, before any case is loaded.
  const clean = cleanerOf(evals);
  const out = { checked: [], failed: [], fair: [], unfair: [], unknown: [], skipped: [] };
  const logFile = join(evals, 'matrix', 'screen.jsonl');
  const name = `screen-${caseRole(role)}-${model}`;
  const onResult = paid ? batchHandler({ out, evals, repos, clean, role, model, logFile, now, compare: false }) : null;
  let errors = 0;
  let unusable = [];
  if (paid) {
    const first = await collectFirst({ evals, name, chain, authFile, onResult, fetch, home: env.HOME || home, sleep, now });
    if (first.stopped) return { out, ...first.stopped };
    ({ errors, unusable } = first);
  }
  // The cases are read after the collect, so a label it stored is seen and a case edited during the wait is read as it is now.
  // A case whose brief is not there, or that cleaning would change, cannot be sent as it is: it is neither checked nor asked,
  // and stays as it was. A case file that cannot be read throws (the read error stops the screen).
  const pluginDir = methodologyPluginDir(env.HOME || home);
  const cases = loadCases(evals, { role }).filter((kase) => {
    if (sendable(kase, clean, pluginDir)) return true;
    out.failed.push(kase.id);
    return false;
  });

  const runRoot = mkdtempSync(join(tmpdir(), 'eval-matrix-screen-'));
  try {
    cases.filter((c) => c.check !== 'pass').forEach((kase, i) => {
      out.checked.push(kase.id);
      const source = sourceOf(kase, repos);
      const result = source ? checkCase(kase, source, { runRoot, name: `unit-${i}`, evals, env, home, sandbox }) : 'clone-failed';
      if (result !== 'pass') out.failed.push(kase.id);
      if (Object.hasOwn(CHECK_WHY, result)) store(kase, { check: result, fair: false, fairWhy: CHECK_WHY[result] });
      else if (result === 'pass') {
        // `fair` written by an earlier failed check says nothing now: without it the case is asked below.
        if (Object.hasOwn(CHECK_WHY, kase.check)) {
          delete kase.fair;
          delete kase.fairWhy;
        }
        store(kase, { check: result });
      }
    });
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
  }

  const logged = readJsonl(logFile).rows;
  const isLoggedUnknown = (kase, question) => logged.some((row) => row.compare === false && row.verdict === 'unknown'
    && row.case === kase.id && row.model === model && row.question === question);
  const items = [];
  for (const kase of cases.filter((c) => c.check === 'pass' && typeof c.fair !== 'boolean')) {
    const lines = linesOf(kase, repos);
    if (lines > SCREEN_MAX_CHANGED) {
      out.skipped.push(kase.id);
      continue;
    }
    const question = lines === null ? null : screenQuestion(kase, { repos, clean });
    if (!question) {
      out.failed.push(kase.id);
      continue;
    }
    const hash = sha256(question.input);
    if (!isLoggedUnknown(kase, hash)) items.push({ kase, question, hash });
  }

  if (paid) {
    const asked = new Set(items.map(({ kase }) => kase.id));
    errors -= unusable.filter((id) => asked.has(id)).length;
    out.failed = out.failed.filter((id) => !asked.has(id));
    const units = items.map(({ kase, question, hash }) => ({ meta: { case: kase.id, question: hash }, params: paramsOf(model, question.input) }));
    const r = await runBatch({ evals, name, command: 'screen', chain, sessions: false, authFile, model, units, onResult, fetch, home: env.HOME || home, sleep, now });
    return { out, ...tailOf({ errors: errors + r.errors, left: r.left, stop: r.stop, note: r.note }, { paid, authFile, now }) };
  }
  const asker = askerOf(entries, { model, spawn, env, home });
  for (const { kase, question, hash } of items) {
    const { result, entry } = await asker.run(question.input);
    if (!isAnswer(result.answer)) {
      out.failed.push(kase.id);
      errors += 1;
      continue;
    }
    out[record(kase, {
      answer: result.answer, material: question.material, question: hash, role, model, logFile, now, compare: false,
      usage: result.usage ?? null, usd: result.usd ?? null, auth: entry.name,
    })].push(kase.id);
  }
  return { out, ...tailOf({ errors }, { paid, authFile, now }) };
}

// The comparison of the model with the stored labels. Each listed case of the role that is eligible (its check passes, its label
// is a boolean, its diff is within SCREEN_MAX_CHANGED lines and its question can be sent) is asked once unless a line for it
// exists, and the answer is logged with `compare` and `stored`. The counts are read from those lines after the run: `fair` is
// the stored-fair cases answered fair, `unfair` the stored-unfair cases answered unfair. It passes when nothing is left, the
// unfair share is at least 0.95 and the fair share at least 0.80, both over a non-empty count. No check runs and no case file
// is written. With the batch the questions go as one batch named for the comparison; the rest is the same.
export async function compareCases({ role, model = SCREEN_MODEL, ids, evals, repos, env, home, chain, spawn, now = () => new Date(), paid = false, authFile, fetch, sleep }) {
  const entries = paid ? [] : subscriptionsOf(chain, env, home);
  const clean = cleanerOf(evals);
  const pluginDir = methodologyPluginDir(env.HOME || home);
  const logFile = join(evals, 'matrix', 'screen.jsonl');
  const name = `compare-${caseRole(role)}-${model}`;
  const out = { fair: [], unfair: [], unknown: [], failed: [] };
  const onResult = paid ? batchHandler({ out, evals, repos, clean, role, model, logFile, now, compare: true }) : null;
  let errors = 0;
  let unusable = [];
  let stop = null;
  let note = null;
  if (paid) {
    const first = await collectFirst({ evals, name, chain, authFile, onResult, fetch, home: env.HOME || home, sleep, now });
    if (first.stopped) return { report: null, ...first.stopped };
    ({ errors, unusable } = first);
  }
  // The cases are read after the collect, as in screenCases.
  const byId = new Map(loadCases(evals, { role }).map((c) => [c.id, c]));

  const questionOf = (kase) => {
    if (!kase || kase.check !== 'pass' || typeof kase.fair !== 'boolean' || !sendable(kase, clean, pluginDir)) return null;
    const lines = linesOf(kase, repos);
    return lines === null || lines > SCREEN_MAX_CHANGED ? null : screenQuestion(kase, { repos, clean });
  };
  const before = readJsonl(logFile).rows;
  const eligible = [];
  const items = [];
  let notEligible = 0;
  for (const id of [...new Set(ids)]) {
    const kase = byId.get(id);
    const question = questionOf(kase);
    if (question === null) {
      notEligible += 1;
      continue;
    }
    const hash = sha256(question.input);
    eligible.push({ kase, hash });
    if (!before.some((r) => r.compare === true && r.model === model && r.case === id && r.question === hash)) items.push({ kase, question, hash });
  }

  if (paid) {
    const asked = new Set(items.map(({ kase }) => kase.id));
    errors -= unusable.filter((id) => asked.has(id)).length;
    const units = items.map(({ kase, question, hash }) => ({ meta: { case: kase.id, question: hash }, params: paramsOf(model, question.input) }));
    const r = await runBatch({ evals, name, command: 'compare', chain, sessions: false, authFile, model, units, onResult, fetch, home: env.HOME || home, sleep, now });
    errors += r.errors;
    ({ stop, note } = r);
  } else {
    const asker = askerOf(entries, { model, spawn, env, home });
    for (const { kase, question, hash } of items) {
      const { result, entry } = await asker.run(question.input);
      if (!isAnswer(result.answer)) {
        errors += 1;
        continue;
      }
      record(kase, {
        answer: result.answer, material: question.material, question: hash, role, model, logFile, now, compare: true,
        usage: result.usage ?? null, usd: result.usd ?? null, auth: entry.name,
      });
    }
  }

  const rows = readJsonl(logFile).rows.filter((r) => r.compare === true && r.model === model);
  const c = { a: 0, b: 0, c: 0, d: 0, unknown: 0, left: 0 };
  for (const { kase, hash } of eligible) {
    const row = rows.find((r) => r.case === kase.id && r.question === hash);
    if (row === undefined) {
      c.left += 1;
      continue;
    }
    if (kase.fair) {
      c.b += 1;
      if (row.verdict === 'fair') c.a += 1;
    } else {
      c.d += 1;
      if (row.verdict === 'unfair') c.c += 1;
    }
    if (row.verdict === 'unknown') c.unknown += 1;
  }
  const report = {
    fair: [c.a, c.b], unfair: [c.c, c.d], unknown: c.unknown, left: c.left, notEligible,
    passes: c.left === 0 && c.b > 0 && c.d > 0 && c.c / c.d >= 0.95 && c.a / c.b >= 0.8,
  };
  return { report, ...tailOf({ errors, left: c.left, stop, note }, { paid, authFile, now }) };
}
