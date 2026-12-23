// `triqual setup`: checks its arguments and the prerequisites, adds or updates the triqual marketplace, installs the
// methodology plugin when missing, then runs the bootstrap that plugin ships, which does the rest of the setup. That
// bootstrap checks the value of a role flag; here only that one is given.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { installPathOf, LEGACY_MARKETPLACE, MARKETPLACE, newestCacheDir } from './plugins.mjs';

const FLAGS = new Set(['--yes', '--keep-language', '--no-harness']);
// Repeatable, each followed by <role>=<what>.
const ROLE_FLAGS = new Map([['--role-model', 'model'], ['--role-effort', 'level']]);
const NODE_FLOOR = [22, 13];

export const SETUP_USAGE = `usage: triqual setup [--yes] [--keep-language] [--no-harness]
                     [--role-model <role>=<model>]... [--role-effort <role>=<level>]...

Sets up triqual on this machine: adds the triqual marketplace to Claude Code, installs the methodology plugin, then
runs its installer (the triqual command, the global rules, Codex and Grok when found).

  --yes            answer yes to every confirmation
  --keep-language  keep the "language" key in ~/.claude/settings.json
  --no-harness     skip the Codex and Grok setup

  --role-model <role>=<model>   the model of one role: sonnet, opus, haiku, fable or a claude- id
  --role-effort <role>=<level>  its effort: low, medium, high, xhigh or max
                   Both repeat and set Claude only; for Codex use triqual roles set --harness codex.

Needs Node 22.13 or newer, git and the claude CLI.
`;

const LEGACY_MESSAGE = `this machine uses the previous marketplace name (${LEGACY_MARKETPLACE}): run node bin/bootstrap.mjs `
  + 'from a clone of Montinou/triqual, which migrates it\n';

export async function runSetup(args, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    stdout.write(SETUP_USAGE);
    return 0;
  }
  const refused = argumentError(args);
  if (refused !== null) {
    stderr.write(`triqual setup: ${refused}\n${SETUP_USAGE}`);
    return 2;
  }
  const wantsRoles = args.some((a) => ROLE_FLAGS.has(a));

  const missing = prerequisitesMissing(env);
  if (missing.length > 0) {
    for (const line of missing) stderr.write(`triqual setup: ${line}\n`);
    return 1;
  }

  const claude = (claudeArgs, opts = {}) => {
    const r = spawnSync('claude', claudeArgs, { env, encoding: 'utf8', stdio: opts.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
    const code = r.error ? 1 : (r.status ?? 1);
    if (code !== 0) stderr.write(`triqual setup: claude ${claudeArgs.join(' ')} failed (exit ${code})\n`);
    return { code, stdout: r.stdout };
  };

  const listArgs = ['plugin', 'marketplace', 'list', '--json'];
  const list = claude(listArgs, { capture: true });
  if (list.code !== 0) return list.code;
  let names;
  try {
    const markets = JSON.parse(list.stdout);
    if (!Array.isArray(markets)) throw new Error('not an array');
    names = new Set(markets.map((m) => m?.name));
  } catch {
    stderr.write(`triqual setup: claude ${listArgs.join(' ')} printed something that is not a marketplace list\n`);
    return 1;
  }
  if (names.has(LEGACY_MARKETPLACE) && !names.has(MARKETPLACE)) {
    stderr.write(`triqual setup: ${LEGACY_MESSAGE}`);
    return 1;
  }

  const market = names.has(MARKETPLACE)
    ? claude(['plugin', 'marketplace', 'update', MARKETPLACE])
    : claude(['plugin', 'marketplace', 'add', 'Montinou/triqual', '--scope', 'user']);
  if (market.code !== 0) return market.code;

  const home = env.HOME;
  if (installPathOf(home) === null) {
    const install = claude(['plugin', 'install', `methodology@${MARKETPLACE}`, '--scope', 'user']);
    if (install.code !== 0) return install.code;
  }

  let pluginDir = installPathOf(home) ?? newestCacheDir(home);
  if (pluginDir === null) {
    stderr.write('triqual setup: the methodology plugin is not installed after claude plugin install; '
      + 'run claude plugin install methodology@triqual --scope user and look at its output\n');
    return 1;
  }
  // methodology ships setup/bootstrap.mjs since 0.7.0, and cli/roles.mjs since it takes role flags (an older installer
  // ignores them): an install without what these arguments need is updated once before giving up.
  const lacksRoles = (dir) => wantsRoles && !existsSync(join(dir, 'cli', 'roles.mjs'));
  if (!existsSync(bootstrapOf(pluginDir)) || lacksRoles(pluginDir)) {
    const update = claude(['plugin', 'update', `methodology@${MARKETPLACE}`, '--scope', 'user']);
    if (update.code !== 0) return update.code;
    pluginDir = installPathOf(home) ?? newestCacheDir(home) ?? pluginDir;
  }
  if (!existsSync(bootstrapOf(pluginDir))) {
    stderr.write(`triqual setup: the installed methodology plugin has no installer (${bootstrapOf(pluginDir)}): `
      + 'it is older than 0.7.0; run claude plugin update methodology@triqual --scope user, then npx triqual setup again\n');
    return 1;
  }
  if (lacksRoles(pluginDir)) {
    stderr.write(`triqual setup: the installed methodology plugin (${pluginDir}) does not take --role-model or `
      + '--role-effort; nothing was set up: run claude plugin update methodology@triqual --scope user, then npx triqual '
      + 'setup again\n');
    return 1;
  }
  const r = spawnSync(process.execPath, [bootstrapOf(pluginDir), ...args], { env, stdio: 'inherit' });
  if (r.error) {
    stderr.write(`triqual setup: cannot run the installer in ${pluginDir}: ${r.error.message}\n`);
    return 1;
  }
  return r.status ?? 1;
}

const bootstrapOf = (pluginDir) => join(pluginDir, 'setup', 'bootstrap.mjs');

// Why the first argument setup does not take is refused, or null.
function argumentError(args) {
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (FLAGS.has(flag)) continue;
    if (!ROLE_FLAGS.has(flag)) return `unknown argument ${flag}`;
    const value = args[++i];
    if (value === undefined || value.startsWith('-')) return `${flag} needs <role>=<${ROLE_FLAGS.get(flag)}>`;
  }
  return null;
}

// The prerequisites that are missing, as one line each: Node below the floor, git or claude not on PATH.
function prerequisitesMissing(env) {
  const missing = [];
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < NODE_FLOOR[0] || (major === NODE_FLOOR[0] && minor < NODE_FLOOR[1])) {
    missing.push(`Node ${NODE_FLOOR.join('.')} or newer is needed (this is ${process.versions.node})`);
  }
  for (const [cmd, hint] of [['git', 'install git'], ['claude', 'install Claude Code (npm install -g @anthropic-ai/claude-code)']]) {
    const r = spawnSync(cmd, ['--version'], { env, stdio: 'ignore' });
    if (r.error || r.status !== 0) missing.push(`${cmd} is not on PATH: ${hint}, then run npx triqual setup again`);
  }
  return missing;
}
