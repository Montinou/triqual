// The session-start line about the evals improve loop. node: built-ins only. Reads at most the newest round report in
// <evals>/rounds/ and <evals>/revisions.jsonl; never throws, and returns null when there is nothing to say.
// evalsCheckout says whether a session's directory is in a checkout of this repository, the only place the line is for.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { slicesPaths } from './eval-slices-paths.mjs';
import { countNewDispatches, DUE_DISPATCHES, readState, roundDue } from './eval-slices-state.mjs';

const isStrings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

// The categories of `revise` that no revisions.jsonl line names for this round (the report's file name).
function pendingJudges(evals, round, revise) {
  const attempted = new Set();
  try {
    for (const line of readFileSync(join(evals, 'revisions.jsonl'), 'utf8').split('\n')) {
      try {
        const row = JSON.parse(line);
        if (row?.round === round && typeof row.category === 'string') attempted.add(row.category);
      } catch { /* a line that is not JSON names nothing */ }
    }
  } catch { /* no revisions file: nothing has been attempted */ }
  return revise.filter((id) => !attempted.has(id));
}

// `evals: ...` lines (failed steps first, then judges below the bar) for the newest round report, or null.
export function evalsNotice({ evals } = {}) {
  try {
    const name = readdirSync(join(evals, 'rounds')).filter((file) => file.endsWith('.json')).sort().pop();
    if (name === undefined) return null;
    const path = join(evals, 'rounds', name);
    const report = JSON.parse(readFileSync(path, 'utf8'));
    if (report === null || typeof report !== 'object') return null;
    const lines = [];
    if (isStrings(report.failed) && report.failed.length > 0) {
      lines.push(`evals: the last round had failed steps (${report.failed.join(', ')}): see ${path}`);
    }
    if (isStrings(report.revise)) {
      const pending = pendingJudges(evals, name, report.revise);
      if (pending.length > 0) lines.push(`evals: ${pending.length} judge(s) below the bar (${pending.join(', ')}): run methodology:improving-evals`);
    }
    return lines.length > 0 ? lines.join('\n') : null;
  } catch {
    return null;
  }
}

// The time of the newest report file name (<at>.json, `:` written as `-`), as an ISO string, or null.
function newestReportAt(reports) {
  const names = readdirSync(reports).filter((name) => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(\.\d+)?Z\.json$/.test(name)).sort();
  if (names.length === 0) return null;
  const at = names[names.length - 1].slice(0, -'.json'.length);
  return at.replace(/T(\d{2})-(\d{2})-(\d{2})/, 'T$1:$2:$3');
}

// The `evals: a slices round is due (...)` line, or null: null when `rolesFile` (slice-roles.json) is absent or unreadable, a
// state.json is there but corrupt, or nothing is due. `root` is the transcripts root, scanned only for transcripts newer than the
// last round and only when the report's age does not already make a round due. The scan is incremental (<evals>/slices/scan.json) and
// reads at most READ_BUDGET bytes per call (`readBudget`, `readRange`: injectable for tests); a call that runs out of budget before
// any role reaches 30 says nothing and the next call goes on. `now` is a Date or epoch ms. Never throws.
export function slicesNotice({ evals, rolesFile, root, now, readBudget, readRange } = {}) {
  try {
    const roles = Object.keys(JSON.parse(readFileSync(rolesFile, 'utf8')));
    const paths = slicesPaths({ TRIQUAL_EVALS_DIR: evals }, '');
    let lastReportAt = null;
    try {
      lastReportAt = newestReportAt(paths.reports);
    } catch { /* no reports directory: no report yet */ }
    let state = null;
    if (existsSync(paths.state)) {
      state = readState(paths.state);
      if (state === null) return null;
    }
    let due = roundDue({ state, lastReportAt, counts: {}, now });
    if (!due.due && roles.length > 0) {
      const counts = countNewDispatches({
        root, since: state?.lastRoundAt ?? lastReportAt, roles, limit: DUE_DISPATCHES, cacheFile: join(paths.root, 'scan.json'), readBudget, readRange,
      });
      due = roundDue({ state, lastReportAt, counts, now });
    }
    return due.due ? `evals: a slices round is due (${due.reason}): run triqual eval slices round` : null;
  } catch {
    return null;
  }
}

const JUDGES_DIR = join('plugins', 'methodology', 'evals', 'judges');

const realOr = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const inside = (path, parent) => path === parent || path.startsWith(parent.endsWith(sep) ? parent : parent + sep);

// The root of the checkout of this repository that `dir` is in, or null: the nearest of `dir` and its ancestors that
// holds plugins/methodology/evals/judges, unless that root is under a harness plugin directory of `home`
// (.claude/plugins, .codex): the plugin cache and the marketplace clones are copies the plugin manager owns, never a
// place to work. Real paths are compared, so a symlinked home does not defeat the exclusion. Never throws.
export function evalsCheckout(dir, home) {
  try {
    if (typeof dir !== 'string' || dir === '') return null;
    let current = realpathSync(dir);
    while (!isDirectory(join(current, JUDGES_DIR))) {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
    if (typeof home === 'string' && home !== '') {
      for (const base of new Set([home, realOr(home)])) {
        const owned = [join(base, '.claude', 'plugins'), join(base, '.codex')];
        for (const path of owned) if (inside(current, path) || inside(current, realOr(path))) return null;
      }
    }
    return current;
  } catch {
    return null;
  }
}
