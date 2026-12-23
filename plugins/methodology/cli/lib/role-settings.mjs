// Per-role model and effort on this machine (spec U10): `roles.<harness>.<role> = { model?, effort? }` in config.json.
// The file is hand-editable, so every value is checked before it can reach a role file or a Codex agent file. With no
// setting every role keeps its shipped model and effort. For Claude a setting is applied by rewriting the role files of
// the installed roles plugin. node: built-ins only.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pluginId } from './brand.mjs';
import { backupDirFor, backupFile, writeAtomic } from './fsx.mjs';
import { withLock } from './lock.mjs';
import { resolvePlugin } from './resolve.mjs';
import { configPath } from './settings.mjs';

const HARNESSES = ['claude', 'codex'];
const EFFORTS = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh'],
};
// An alias or a full id. A Codex model is any other plain token.
const CLAUDE_MODEL = /^(sonnet|opus|haiku|fable|claude-[A-Za-z0-9][A-Za-z0-9._-]*)$/;
const CODEX_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CLAUDE_NAME = /^(sonnet|opus|haiku|fable)$|^claude-/;
const ROLE_NAME = /^[A-Za-z0-9_-]+$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// A config key as a problem names it, quoted when it could break the line.
const label = (key) => (ROLE_NAME.test(key) ? key : JSON.stringify(key));
const validModel = (harness, model) => typeof model === 'string'
  && (harness === 'claude' ? CLAUDE_MODEL.test(model) : CODEX_MODEL.test(model) && !CLAUDE_NAME.test(model));

// Why this setting is not valid, or null. `roles` are the shipped role names; without them (the plugin is not installed
// yet) only the shape of the name is checked. An undefined model or effort is not checked.
export function settingError({ harness, role, model, effort, roles }) {
  if (!HARNESSES.includes(harness)) return `unknown harness ${JSON.stringify(harness)}: use ${HARNESSES.join(' or ')}`;
  if (roles ? !roles.includes(role) : !ROLE_NAME.test(role)) {
    return `unknown role ${JSON.stringify(role)}${roles ? `: use one of ${roles.join(', ')}` : ''}`;
  }
  if (model !== undefined && !validModel(harness, model)) {
    const want = harness === 'claude' ? 'sonnet, opus, haiku, fable or a claude- id' : 'a model name that is not a Claude one';
    return `unknown ${harness} model ${JSON.stringify(model)}: use ${want}`;
  }
  if (effort !== undefined && !EFFORTS[harness].includes(effort)) {
    return `unknown ${harness} effort ${JSON.stringify(effort)}: use ${EFFORTS[harness].join(', ')}`;
  }
  return null;
}

// config.json as an object, `{}` when it is missing. Throws when it cannot be read or is not a JSON object.
function readConfig(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`cannot read ${path}: ${err.message}`);
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  if (!isObject(config)) throw new Error(`${path} is not a JSON object`);
  return config;
}

// The valid settings, `{ claude: { <role>: { model?, effort? } }, codex, problems }`. An invalid value (or an entry
// that is not an object) is left out and named in `problems`. Never throws.
export function readRoleSettings(home) {
  const problems = [];
  const path = configPath(home);
  let roles = {};
  try {
    roles = readConfig(path).roles ?? {};
  } catch (err) {
    problems.push(err.message);
  }
  const objectAt = (value, name) => {
    if (isObject(value)) return value;
    problems.push(`${name} in ${path} is not an object`);
    return {};
  };
  const all = objectAt(roles, 'roles');
  for (const key of Object.keys(all)) {
    if (!HARNESSES.includes(key)) problems.push(`roles.${label(key)} in ${path}: unknown harness`);
  }
  const read = (harness) => Object.fromEntries(Object.entries(objectAt(all[harness] ?? {}, `roles.${harness}`))
    .map(([role, raw]) => {
      const name = `roles.${harness}.${label(role)}`;
      const given = objectAt(raw, name);
      const entry = {};
      for (const key of ['model', 'effort']) {
        if (given[key] === undefined) continue;
        const error = settingError({ harness, role, [key]: given[key] });
        if (error === null) entry[key] = given[key];
        else problems.push(`${name} in ${path}: ${error}`);
      }
      return [role, entry];
    })
    .filter(([, entry]) => Object.keys(entry).length > 0));
  return { claude: read('claude'), codex: read('codex'), problems };
}

// Rewrites config.roles under the config lock, keeping every other key; writes only when it changed.
async function editRoles(home, edit) {
  const path = configPath(home);
  const { locked } = await withLock(path, () => {
    const config = readConfig(path);
    const before = isObject(config.roles) ? config.roles : {};
    const roles = edit(before);
    if (JSON.stringify(roles) === JSON.stringify(before)) return;
    writeAtomic(path, `${JSON.stringify({ ...config, roles }, null, 2)}\n`);
  });
  if (!locked) throw new Error(`${path} is locked by another triqual: run it again`);
}

const entriesOf = (roles, harness) => (isObject(roles[harness]) ? roles[harness] : {});

// Sets the given model and effort of one role, keeping the value not given.
export async function saveRoleSetting(home, harness, role, { model, effort }) {
  await editRoles(home, (roles) => {
    const entries = entriesOf(roles, harness);
    const entry = { ...(isObject(entries[role]) ? entries[role] : {}) };
    if (model !== undefined) entry.model = model;
    if (effort !== undefined) entry.effort = effort;
    return { ...roles, [harness]: { ...entries, [role]: entry } };
  });
}

// Removes one role's setting, or every setting of the harness when `role` is null.
export async function dropRoleSetting(home, harness, role) {
  await editRoles(home, (roles) => {
    const entries = { ...entriesOf(roles, harness) };
    if (role !== null) delete entries[role];
    const next = { ...roles };
    if (role === null || Object.keys(entries).length === 0) delete next[harness];
    else next[harness] = entries;
    return next;
  });
}

// ---- Claude: the installed roles plugin ----

// The roles install that applies to the cwd, `{ path, version }`, or null.
export function rolesInstall(home, cwd) {
  const id = pluginId(home, 'roles');
  const path = resolvePlugin(home, id, cwd);
  if (path === null) return null;
  const installed = JSON.parse(readFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
  const version = installed.plugins[id].find((e) => e?.installPath === path)?.version;
  return { path, version: typeof version === 'string' ? version : null };
}

// role-defaults.json of the roles plugin at `rolesPath` (what its agent files ship with), or null.
export function shippedDefaults(rolesPath) {
  try {
    const defaults = JSON.parse(readFileSync(join(rolesPath, 'role-defaults.json'), 'utf8'));
    return isObject(defaults) ? defaults : null;
  } catch {
    return null;
  }
}

// A role file with the given `model:` and `effort:` in its frontmatter; every other byte, and the line endings, kept.
export function rewriteRoleText(text, values) {
  const front = /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/.exec(text)?.[0];
  if (front === undefined) return text;
  let next = front;
  for (const key of ['model', 'effort']) {
    if (values[key] === undefined) continue;
    next = next.replace(new RegExp(`^${key}:[^\\r\\n]*`, 'm'), () => `${key}: ${values[key]}`);
  }
  return next + text.slice(front.length);
}

// Whether `path`, with every link followed, lies in the Claude plugin cache.
function inPluginCache(home, path) {
  const cache = join(home, '.claude', 'plugins', 'cache');
  return existsSync(cache) && realpathSync(path).startsWith(realpathSync(cache) + sep);
}

// What applying the settings would write, `{ path, changes: [{ role, file, text }], count }`, or the
// `{ status, detail, path }` of why nothing is written. Only files under the Claude plugin cache are rewritten: a
// plugin loaded from a directory or a checkout is left alone.
function claudePlan(home, cwd) {
  const path = rolesInstall(home, cwd)?.path;
  if (path === undefined) return { status: 'skipped', detail: 'roles is not installed', path: null };
  const skipped = (why) => ({ status: 'skipped', detail: `${why}: left alone`, path });
  const outside = (at) => skipped(`${at} is not under the Claude plugin cache`);
  if (!inPluginCache(home, path)) return outside(path);
  const defaults = shippedDefaults(path);
  if (!defaults) return skipped(`roles at ${path} has no role-defaults.json`);
  // A config that cannot be read must not restore the defaults over settings applied before.
  try {
    readConfig(configPath(home));
  } catch (err) {
    return { status: 'failed', detail: err.message, path };
  }
  const settings = readRoleSettings(home).claude;
  const changes = [];
  for (const [role, shipped] of Object.entries(defaults)) {
    const file = join(path, 'agents', `${role}.md`);
    if (!inPluginCache(home, file)) return outside(file);
    const current = readFileSync(file, 'utf8');
    const text = rewriteRoleText(current, { ...shipped, ...settings[role] });
    if (text !== current) changes.push({ role, file, text });
  }
  return { path, changes, count: Object.keys(defaults).length };
}

// The roles whose installed file differs from the settings; [] when nothing would be written. Never throws.
export function pendingClaudeRoles({ home, cwd }) {
  try {
    return (claudePlan(home, cwd).changes ?? []).map((change) => change.role);
  } catch {
    return [];
  }
}

// Writes each shipped role's model and effort, the setting else the default, into the installed roles plugin, after a
// backup. Returns `{ status: 'done'|'already'|'skipped'|'failed', detail, path }`. Never throws.
export function applyClaudeRoles({ home, cwd, now = new Date() }) {
  let path = null;
  try {
    const plan = claudePlan(home, cwd);
    if (plan.status) return plan;
    path = plan.path;
    const backupDir = join(backupDirFor(home, now), 'roles');
    for (const { file, text } of plan.changes) {
      backupFile(file, backupDir);
      writeAtomic(file, text);
    }
    if (plan.changes.length === 0) return { status: 'already', detail: `${plan.count} roles current in ${path}`, path };
    return { status: 'done', detail: `wrote ${plan.changes.map((c) => c.role).join(', ')} in ${path}`, path };
  } catch (err) {
    return { status: 'failed', detail: String(err?.message ?? err), path };
  }
}
