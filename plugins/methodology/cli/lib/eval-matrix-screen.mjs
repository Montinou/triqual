// The screen of the replay cases: the oracle and null check of every case that has not passed it, then, for each checked case
// without `fair`, one question to a model outside the matrix: is the case fair (`INSTRUCTIONS`)? It is never given a run
// result or a path the repository excludes. node: built-ins only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendPrivate, askModel } from './eval-ask.mjs';
import { childEnv, withChain } from './eval-auth.mjs';
import { hasEmptyToken, methodologyPluginDir, subscriptionEntries } from './eval-matrix-agent.mjs';
import { readJsonl } from './eval-store.mjs';
import { loadCases, namesLostBrief, writeCaseJson } from './eval-matrix-cases.mjs';
import { changedByCleaning, cleanerOf } from './eval-matrix-clean.mjs';
import { existsAt } from './eval-matrix-git.mjs';
import { validateCase } from './eval-matrix-grade.mjs';
import { gitEnv, isExcluded, runShell, sourceRepo } from './eval-matrix-repos.mjs';
import { briefPaths } from './eval-matrix-text.mjs';
import { agentEnv, installDirs, sandboxAvailable, sandboxPath, sandboxProfile, sandboxed, unitDirs } from './eval-matrix-sandbox.mjs';

export const SCREEN_MODEL = 'claude-fable-5-2';
// A case whose diff (added plus removed lines, the excluded paths not counted) is larger than this is not asked: it is skipped.
export const SCREEN_MAX_CHANGED = 800;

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

// What the model reads, as { title, text }: the brief, with the tracked files it names as they are at base, the hidden tests,
// the original diff and the base version of the files it touches. git applies the exclude list as literal paths, as the clone
// did, so nothing at or under one of them is read.
// The git command and the revision range of a case's diff: what the model reads and what the size limit counts.
function diffArgs(kase, entry) {
  const diff = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
  const range = [kase.base, kase.original, '--', '.', ...(entry.exclude ?? []).map((p) => `:(exclude,literal)${p}`)];
  return { diff, range };
}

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

// Screens the role's cases and returns the ids per outcome: `checked` went through the oracle and null check, `failed` did not
// pass it or could not be asked, `skipped` has a diff over SCREEN_MAX_CHANGED lines, and `fair`, `unfair` and `unknown` are the
// model's answers of this call. Each answer is logged to <evals>/matrix/screen.jsonl, and an `unknown` logged for the same case,
// model and question is not asked again. Only subscription entries of `chain` are used; throws without one, without a sandbox,
// or (ChainExhausted) when all of them hit a limit.
export async function screenCases({ role, evals, repos, env, home, chain, spawn, sandbox = SANDBOX, now = () => new Date() }) {
  if (!sandbox.available()) throw new Error('no sandbox: /usr/bin/sandbox-exec is needed');
  const entries = subscriptionEntries(chain);
  if (entries.length === 0) throw new Error('the credential chain has no subscription entry (a paid entry is never used)');
  if (hasEmptyToken(entries, env.HOME || home)) throw new Error('a credential entry has an empty token');
  // What the model reads is cleaned as one text; a names list that cannot be read throws here, before any case is loaded.
  const clean = cleanerOf(evals);
  const out = { checked: [], failed: [], fair: [], unfair: [], unknown: [], skipped: [] };
  // A case whose brief is not there, or that cleaning would change, cannot be sent as it is: it is neither checked nor asked,
  // and stays as it was. A case file that cannot be read throws (the read error stops the screen).
  const pluginDir = methodologyPluginDir(env.HOME || home);
  const cases = loadCases(evals, { role }).filter((kase) => {
    const changed = changedByCleaning(kase, clean);
    if (!changed && !namesLostBrief(kase.prompt, pluginDir)) return true;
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

  const asker = withChain(entries, async (input, entry) => {
    const cwd = mkdtempSync(join(tmpdir(), 'eval-matrix-screen-ask-'));
    try {
      return await askModel({
        model: SCREEN_MODEL, input, schema: SCHEMA, spawn, cwd, env: childEnv(entry, env, { home: env.HOME || home }),
        bin: env.TRIQUAL_CLAUDE_BIN || 'claude',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  const logFile = join(evals, 'matrix', 'screen.jsonl');
  const logged = readJsonl(logFile).rows;
  const isLoggedUnknown = (kase, question) => logged.some((row) => row.compare === false && row.verdict === 'unknown'
    && row.case === kase.id && row.model === SCREEN_MODEL && row.question === question);
  for (const kase of cases.filter((c) => c.check === 'pass' && typeof c.fair !== 'boolean')) {
    let lines = null;
    try {
      const source = sourceOf(kase, repos);
      lines = source && changedLines(kase, source);
    } catch { /* counted as failed */ }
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
    if (isLoggedUnknown(kase, hash)) continue;
    const { result, entry } = await asker.run(question.input);
    const answer = result.answer;
    if (!answer) {
      out.failed.push(kase.id);
      continue;
    }
    const fair = fairness(answer, question.material);
    const verdict = fair === null ? 'unknown' : fair ? 'fair' : 'unfair';
    if (fair !== null) store(kase, { fair, fairWhy: String(answer.why ?? '') });
    out[verdict].push(kase.id);
    appendPrivate(logFile, {
      v: 1, at: now().toISOString(), role, case: kase.id, model: SCREEN_MODEL, verdict, question: hash, compare: false,
      usage: result.usage ?? null, usd: result.usd ?? null, auth: entry.name,
    });
  }
  return out;
}
