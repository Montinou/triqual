// `triqual roles [--harness <h>]`, `roles set <role> [--model <m>] [--effort <level>]` and `roles reset <role>|--all`: the
// per-role model and effort of this machine (spec U10). The settings live in config.json (lib/role-settings.mjs); a
// change is applied at once, to the installed roles plugin for Claude and to the generated agent files for Codex. An
// invalid or unknown entry written by hand is named on stderr and applied nowhere.
// Exit codes: 0 ok, 1 no shipped role names (list and set: roles not installed or without role-defaults.json) or a
// change that could not be saved or applied, 2 usage or an unknown harness, role, model or effort (nothing written).
// node: built-ins only. main() is exported for tests and runs only when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { codexRoleRouting } from './lib/agents.mjs';
import { applyCodexRoleAgents } from './lib/harness-sync.mjs';
import { harnessPaths } from './lib/harnesses.mjs';
import {
  applyClaudeRoles, dropRoleSetting, pendingClaudeRoles, readRoleSettings, rolesInstall, saveRoleSetting,
  settingError, shippedDefaults,
} from './lib/role-settings.mjs';
import { configPath, readMethodologyConfig } from './lib/settings.mjs';

const RELOAD = 'takes effect in the next session or after /reload-plugins';
const NO_DEFAULTS = 'roles is not installed, or the installed version has no role-defaults.json';

const USAGE = [
  'usage: triqual roles [--harness <h>]',
  '       triqual roles set <role> [--model <m>] [--effort <level>] [--harness <h>]',
  '       triqual roles reset <role>|--all [--harness <h>]',
  '      The model and effort of each role on this machine, shipped (`default`) or set by you (`yours`). --harness is',
  '      claude (default) or codex. A Claude model is sonnet, opus, haiku, fable or a claude- id; effort is low, medium,',
  '      high, xhigh or max (no max on Codex).',
  '',
].join('\n');

// role-defaults.json of the roles copy that applies to the cwd, or null.
const shipped = (home, cwd) => {
  const path = rolesInstall(home, cwd)?.path;
  return path === undefined ? null : shippedDefaults(path);
};

// The shipped role names, undefined without role-defaults.json: settingError then checks only a name's shape.
const roleNames = (home, cwd) => {
  const defaults = shipped(home, cwd);
  return defaults ? Object.keys(defaults) : undefined;
};

const refused = (error) => ({ code: 2, lines: [error] });
const failed = (err) => ({ code: 1, lines: [err.message] });

// Writes the Claude settings into the installed copy and says which files changed, or why none did.
function applyClaude(args) {
  const changed = pendingClaudeRoles(args);
  const { status, detail, path } = applyClaudeRoles(args);
  if (status !== 'done') return { code: status === 'failed' ? 1 : 0, lines: [`claude: ${detail}`] };
  const wrote = changed.map((role) => `claude: wrote ${join(path, 'agents', `${role}.md`)}`);
  return { code: 0, lines: [...wrote, `claude: ${RELOAD}`] };
}

// Regenerates the Codex agent files, only while config.json records Codex as set up.
async function applyCodex({ home, now }) {
  if (readMethodologyConfig(home).harnesses.codex?.enabled !== true) {
    return { code: 0, lines: ['codex: not set up: the change applies on triqual sync --harness codex'] };
  }
  const { status, detail } = await applyCodexRoleAgents({ home, now });
  if (status === 'failed') return { code: 1, lines: [`codex: ${detail}`] };
  const lines = [`codex: ${detail} in ${harnessPaths(home, 'codex').agents}`];
  if (status === 'done') lines.push('codex: takes effect in the next Codex session');
  return { code: 0, lines };
}

const APPLY = { claude: applyClaude, codex: applyCodex };

async function apply(harnesses, args) {
  const results = [];
  for (const harness of new Set(harnesses)) results.push(await APPLY[harness](args));
  return { code: Math.max(0, ...results.map((r) => r.code)), lines: results.flatMap((r) => r.lines) };
}

// Checks every change, then saves them all and applies. Returns { code, lines }.
export async function setRoles({ home, cwd, now = new Date(), changes }) {
  const roles = roleNames(home, cwd);
  const error = changes.map((change) => settingError({ ...change, roles })).find(Boolean);
  if (error) return refused(error);
  // A role name that cannot be checked is not saved.
  if (!roles) return { code: 1, lines: [NO_DEFAULTS] };
  try {
    for (const { harness, role, model, effort } of changes) await saveRoleSetting(home, harness, role, { model, effort });
  } catch (err) {
    return failed(err);
  }
  return apply(changes.map((change) => change.harness), { home, cwd, now });
}

// `role` null drops every setting of the harness.
async function resetRoles({ home, cwd, now = new Date(), harness, role }) {
  const error = settingError(role === null ? { harness, role: 'all' } : { harness, role, roles: roleNames(home, cwd) });
  if (error) return refused(error);
  try {
    await dropRoleSetting(home, harness, role);
  } catch (err) {
    return failed(err);
  }
  return apply([harness], { home, cwd, now });
}

// One row per shipped role: its model and effort, each the user's (`yours`) or the shipped one (`default`).
function listRoles({ home, cwd, harness }) {
  const error = settingError({ harness, role: 'all' });
  if (error) return refused(error);
  const defaults = shipped(home, cwd);
  if (!defaults) return { code: 1, lines: [NO_DEFAULTS] };
  const settings = readRoleSettings(home)[harness];
  const names = Object.keys(defaults);
  const width = Math.max(...names.map((name) => name.length));
  const lines = names.map((role) => {
    const shippedEntry = harness === 'codex' ? codexRoleRouting(role) : defaults[role];
    const cell = (key, size) => `${(settings[role]?.[key] ?? shippedEntry?.[key] ?? '-').padEnd(size)}  `
      + `${(settings[role]?.[key] === undefined ? 'default' : 'yours').padEnd(7)}`;
    return `${role.padEnd(width)}  ${cell('model', 16)}  ${cell('effort', 6)}`.trimEnd();
  });
  return { code: 0, lines };
}

// What config.json holds that applies nowhere: invalid values, and well-formed names that no shipped role has.
function problems(home, cwd) {
  const settings = readRoleSettings(home);
  const names = roleNames(home, cwd);
  const unknown = names ? ['claude', 'codex'].flatMap((harness) => Object.keys(settings[harness])
    .filter((role) => !names.includes(role))
    .map((role) => `roles.${harness}.${role} in ${configPath(home)}: not a shipped role, so nothing applies it`)) : [];
  return [...settings.problems, ...unknown];
}

// The parsed command line, or { error }.
function parse(argv) {
  const opts = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = /^--(harness|model|effort)$/.exec(argv[i])?.[1];
    if (!flag) {
      words.push(argv[i]);
      continue;
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) return { error: `--${flag} needs a value` };
    opts[flag] = value;
  }
  const [command, ...rest] = words;
  const unknown = words.find((word) => word.startsWith('-') && !(command === 'reset' && word === '--all'));
  if (unknown !== undefined || ![undefined, 'set', 'reset'].includes(command)) {
    return { error: `unknown argument ${(unknown ?? command).slice(0, 40)}` };
  }
  const setOnly = ['model', 'effort'].find((key) => opts[key] !== undefined);
  if (command !== 'set' && setOnly) return { error: `--${setOnly} is only for set` };
  if (command === 'set' && rest.length !== 1) return { error: 'set takes one role' };
  if (command === 'set' && !setOnly) return { error: 'set needs --model or --effort' };
  if (command === 'reset' && rest.length !== 1) return { error: 'reset takes one role or --all' };
  return { command, role: rest[0] === '--all' ? null : rest[0], harness: 'claude', ...opts };
}

export async function main(argv, {
  env = process.env, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), now,
} = {}) {
  if (argv.includes('--help') || argv.includes('-h')) {
    stdout.write(USAGE);
    return 0;
  }
  const home = env.HOME || homedir();
  const say = (messages) => stderr.write(messages.map((message) => `triqual roles: ${message}\n`).join(''));
  const { error, command, harness, role, model, effort } = parse(argv);
  let result;
  if (error) result = refused(error);
  else if (command === 'set') result = await setRoles({ home, cwd, now, changes: [{ harness, role, model, effort }] });
  else if (command === 'reset') result = await resetRoles({ home, cwd, now, harness, role });
  else result = listRoles({ home, cwd, harness });
  const { code, lines } = result;
  if (code === 0) stdout.write(`${lines.join('\n')}\n`);
  else say(lines);
  // A config that cannot be read is both why a change failed and a problem: said once.
  if (code !== 2) say(problems(home, cwd).filter((problem) => !lines.includes(problem)));
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
