// What `triqual tasks activity` records: one row per dispatch of a role, with the model and reasoning effort it ran under.
// Pure validation plus the lookup of a role's own settings; no database here (lib/store.mjs writes the rows).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// What a dispatch did, one word each. The executing-plans skill names which dispatch gets which.
export const ACTIVITIES = Object.freeze([
  'brief', 'implement', 'safety-review', 'spec-review', 'fix', 're-review',
  'phase-review', 'seams-review', 'orchestrate', 'plan',
]);
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

const UNIT = /^(?:[TP]\d+|plan)$/;
const ROLE = /^[a-z][a-z-]*$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const ARM = /^[a-z0-9-]+\/[a-z0-9-]+$/;

export class ActivityError extends Error {}

// The fields of a recorded activity, validated: { unit, activity, role, round, model, effort, arm }. `role` is the bare
// role name (`tdd-implementer`, not `roles:tdd-implementer`). Throws ActivityError naming the field, never its value.
export function checkActivity({ unit, activity, role, round, model, effort, arm }) {
  if (!UNIT.test(unit ?? '')) throw new ActivityError('the unit is T<N>, P<N> or plan');
  if (!ACTIVITIES.includes(activity)) throw new ActivityError(`--activity is one of ${ACTIVITIES.join(', ')}`);
  const bare = String(role ?? '').replace(/^roles:/, '');
  if (!ROLE.test(bare)) throw new ActivityError('--role is a role name such as tdd-implementer');
  let r = null;
  if (round !== undefined && round !== null) {
    if (!/^[1-9]\d*$/.test(String(round))) throw new ActivityError('--round is a positive whole number');
    r = Number(round);
  }
  if (!MODEL.test(model ?? '')) throw new ActivityError('--model is a model name such as sonnet or claude-haiku-5-5');
  if (!EFFORTS.includes(effort)) throw new ActivityError(`--effort is one of ${EFFORTS.join(', ')}`);
  if (arm !== undefined && arm !== null && !ARM.test(arm)) throw new ActivityError('--arm is <experiment>/<arm>');
  return { unit, activity, role: bare, round: r, model, effort, arm: arm ?? null };
}

// The model and effort a role's own definition pins: the `model:` and `effort:` lines of agents/<role>.md in the newest
// installed `roles` plugin (installed_plugins.json under `home`). { model, effort }, or null when the plugin, the file or
// a line is missing.
export function roleSettings(home, role) {
  const bare = String(role).replace(/^roles:/, '');
  if (!ROLE.test(bare)) return null;
  try {
    const plugins = JSON.parse(readFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {};
    const installs = Object.entries(plugins).filter(([key]) => key.startsWith('roles@')).flatMap(([, list]) => list ?? [])
      .filter((entry) => typeof entry?.installPath === 'string')
      .sort((a, b) => String(b.lastUpdated ?? '').localeCompare(String(a.lastUpdated ?? '')));
    if (installs.length === 0) return null;
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(installs[0].installPath, 'agents', `${bare}.md`), 'utf8'));
    if (!front) return null;
    const line = (key) => {
      const m = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm').exec(front[1]);
      return m ? m[1].replace(/^(["'])(.*)\1$/, '$2') : null;
    };
    const model = line('model');
    const effort = line('effort');
    return model && effort ? { model, effort } : null;
  } catch {
    return null;
  }
}
