// The original effort of a role dispatch: the `effort` of the tasks activity row recorded for the dispatch's role and task after the dispatch,
// else the `effort:` of the role file at the last commit before the dispatch session began. git and the triqual spawn are
// injected; a failure of either is a null or empty answer, never a throw. Files: this module (read by the slice harvest).
// node: built-ins only.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_NAME } from './role-eval.mjs';

const roleFile = (role) => `plugins/roles/agents/${role}.md`;

function run(git, dir, args) {
  try {
    const r = git(dir, args);
    return r && r.status === 0 && typeof r.stdout === 'string' ? r.stdout : null;
  } catch {
    return null;
  }
}

// The git toplevel of `here`, else of `cwd`, that holds plugins/roles/agents; null when neither does.
export function roleCheckout({ here, cwd, git }) {
  for (const dir of [here, cwd]) {
    if (!dir) continue;
    const top = (run(git, dir, ['rev-parse', '--show-toplevel']) || '').trim();
    if (top && existsSync(join(top, 'plugins', 'roles', 'agents'))) return top;
  }
  return null;
}

// The effort of the latest row of this role and task recorded after the dispatch (`at`), before the next dispatch of the same
// role and task (`until`, exclusive; no upper bound when it is absent or not a date); null when there is none. Rows are written
// after the dispatch (task-close and stack `done` record them when the task or phase closes), never before it.
export function activityEffort({ rows, role, task, at, until }) {
  if (!Array.isArray(rows)) return null;
  const from = Date.parse(at);
  const to = typeof until === 'string' && !Number.isNaN(Date.parse(until)) ? Date.parse(until) : Infinity;
  let best = null;
  let bestAt = -Infinity;
  for (const row of rows) {
    if (!row || row.role !== role || row.task_key !== task || typeof row.effort !== 'string' || row.effort === '') continue;
    const t = Date.parse(row.at);
    if (Number.isNaN(t) || Number.isNaN(from) || t < from || t >= to || t < bestAt) continue;
    best = row.effort;
    bestAt = t;
  }
  return best;
}

// The activity rows of a plan from `triqual tasks activities --plan <plan> --json`; [] on any failure.
export function loadActivities(plan, { spawn }) {
  try {
    const r = spawn('triqual', ['tasks', 'activities', '--plan', plan, '--json']);
    if (!r || r.code !== 0) return [];
    const rows = JSON.parse(r.stdout);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

// The `effort:` of the frontmatter of the role file at the last commit before `before`; null when there is none.
export function fileEffort({ checkout, role, before, git }) {
  if (typeof role !== 'string' || !ROLE_NAME.test(role) || !checkout) return null;
  const sha = (run(git, checkout, ['log', '-1', `--before=${before}`, '--format=%H', '--', roleFile(role)]) || '').trim();
  if (!sha) return null;
  const text = run(git, checkout, ['show', `${sha}:${roleFile(role)}`]);
  const front = text === null ? null : /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = front ? /^effort:[ \t]*(\S+)[ \t]*$/m.exec(front[1]) : null;
  return line ? line[1].replace(/^["']|["']$/g, '') : null;
}

// { effort, source } from the activity record, else the role file, else null. `plan` is a string or null (no activities);
// `until` is the time of the next dispatch of the same role and task, or absent.
export function originalEffort({ plan, task, dispatchedAt, until, role, firstAt, checkout, spawn, git }) {
  const rows = typeof plan === 'string' && plan !== '' ? loadActivities(plan, { spawn }) : [];
  const fromActivity = activityEffort({ rows, role, task, at: dispatchedAt, until });
  if (fromActivity) return { effort: fromActivity, source: 'activity' };
  const fromFile = fileEffort({ checkout, role, before: firstAt, git });
  return fromFile ? { effort: fromFile, source: 'role-file' } : null;
}
