// What the executing-plans scripts need to behave the same on Windows, and the worktree install they share. Plain Node, node: built-ins
// only. Everything platform-specific here is a no-op off Windows, so the scripts behave as before there.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// On Windows npm, npx, pnpm and yarn are .cmd shims, which spawn runs only through a shell. The command is then one string, not an
// args array (an array with `shell: true` is Node's DEP0190 deprecation). `{ command, args, options }` is what to pass to spawn.
const SHIMS = /^(npx|npm|pnpm|yarn)$/i;
const SIMPLE = /^[\w@%+=:,./\\-]+$/;
const quote = (arg) => (SIMPLE.test(arg) ? arg : `"${String(arg).replaceAll('"', '""')}"`);
export function forPlatform(command, args = [], options = {}, platform = process.platform) {
  if (platform !== 'win32' || !SHIMS.test(command)) return { command, args, options };
  return { command: [command, ...args].map(quote).join(' '), args: [], options: { ...options, shell: true, windowsHide: true } };
}

// Whether two paths name the same place. git prints worktree paths with forward slashes and join() builds them with backslashes, and
// Windows paths differ in case only: compare resolved paths, case-insensitively on Windows.
export function samePath(a, b, platform = process.platform) {
  const [x, y] = [resolve(a), resolve(b)];
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

// Removes every node_modules directory in `dir` (down to `depth` levels, never inside one) with Node's rmSync, which unlinks a
// symlink or a Windows junction instead of entering it. `git worktree remove --force` follows junctions on Windows and deletes
// what they point at (a workspace package, another checkout's node_modules). Returns how many it removed.
export function removeNodeModules(dir, depth = 4) {
  let removed = 0;
  const walk = (current, level) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const path = join(current, entry.name);
      if (entry.name === 'node_modules') {
        rmSync(path, { recursive: true, force: true });
        removed += 1;
      } else if (entry.isDirectory() && level < depth) {
        walk(path, level + 1);
      }
    }
  };
  walk(dir, 0);
  return removed;
}

// How a worktree installs its dependencies: TRIQUAL_WORKTREE_INSTALL (a shell command run in the worktree; empty means no install),
// else by its lockfile. `{ label, shell }` for the command, `{ label, command, args }` for a lockfile, null for no install.
export const LOCKFILES = [
  ['package-lock.json', ['npm', 'ci']],
  ['pnpm-lock.yaml', ['pnpm', 'install', '--frozen-lockfile']],
  ['yarn.lock', ['yarn', 'install', '--frozen-lockfile']],
];
export function installPlan(dir, env = process.env) {
  const custom = env.TRIQUAL_WORKTREE_INSTALL;
  if (custom !== undefined) return custom.trim() === '' ? null : { label: custom.trim(), shell: custom.trim() };
  const found = LOCKFILES.find(([name]) => existsSync(join(dir, name)));
  return found ? { label: found[1].join(' '), command: found[1][0], args: found[1].slice(1) } : null;
}

// Runs the install of `plan` in `cwd`: { ok: true } or { ok: false, cause } (the first line of what went wrong).
export function runInstall(plan, cwd) {
  const base = { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };
  let res;
  if (plan.shell !== undefined) {
    res = spawnSync(plan.shell, { ...base, shell: true });
  } else {
    const run = forPlatform(plan.command, plan.args, base);
    res = spawnSync(run.command, run.args, run.options);
  }
  if (!res.error && res.status === 0) return { ok: true };
  const text = res.error ? res.error.message : res.stderr;
  const first = String(text ?? '').split('\n').map((l) => l.trim()).find((l) => l !== '');
  return { ok: false, cause: first ?? `exited ${res.status}` };
}
