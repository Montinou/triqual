// The OS sandbox of one replay unit. The agent runs with bypassPermissions, so what keeps it inside its unit is this
// `sandbox-exec` profile and an environment built from an allowlist, not anything the agent is asked to respect.
// The profile file belongs outside the unit root, where the sandboxed process cannot rewrite it.
// Known limit: a KERN_PROCARGS2 sysctl call inside the profile reads the environment of the user's other processes, a
// token exported there included. `process-info*` and `sysctl-read` deny rules did not stop it, so none is written.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// Services of the system that would act for the agent outside the profile: the keychain daemons, Apple events and the
// preferences daemon. The exec rules below only match names, and a renamed copy of a tool still has to reach these.
const SERVICES = [
  '(global-name "com.apple.SecurityServer")',
  '(global-name-regex #"^com\\.apple\\.securityd")',
  '(global-name "com.apple.secd")',
  '(global-name "com.apple.security.agent")',
  '(global-name "com.apple.security.authhost")',
  '(global-name "com.apple.coreservices.appleevents")',
  '(global-name-regex #"^com\\.apple\\.cfprefsd")',
];

const within = (path, dir) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

const realOrNull = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

// The directories of one unit under `root`. `clone` is only named: the clone step creates it.
export function unitDirs(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const at = realpathSync(root);
  const dirs = Object.fromEntries(['clone', 'home', 'config', 'tmp', 'bin'].map((name) => [name, join(at, name)]));
  for (const name of ['home', 'config', 'tmp', 'bin']) mkdirSync(dirs[name], { recursive: true, mode: 0o700 });
  writeFileSync(join(dirs.home, '.gitconfig'), '[user]\n\tname = replay\n\temail = replay@localhost\n', { mode: 0o600 });
  return { root: at, ...dirs };
}

// The profile text. Later rules win. Only file contents are denied for reading: node and npm need the metadata of paths
// under the home. An allowed path that holds the home or the run root would reopen them, so it is refused.
export function sandboxProfile({ home, runRoot, unitRoot, allowRead, denyRead }) {
  const closed = [realpathSync(home), realpathSync(runRoot)];
  const unit = realpathSync(unitRoot);
  const allowed = [unit, ...allowRead.map((path) => realpathSync(path))];
  for (const path of allowed) {
    if (closed.some((dir) => within(dir, path))) throw new Error(`allowing ${path} would open the home or the run root`);
  }
  const subpaths = (paths) => paths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ');
  const denied = denyRead.map((path) => realpathSync(path));
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-read-data ${subpaths(closed)})`,
    `(allow file-read-data ${subpaths(allowed)})`,
    // A filter-less deny would cover every file, so an empty list writes no rule.
    ...(denied.length ? [`(deny file-read-data ${subpaths(denied)})`] : []),
    '(deny file-write*)',
    `(allow file-write* ${subpaths([unit])} (subpath "/dev"))`,
    '(deny process-exec (literal "/usr/bin/security") (regex #"/git-credential-osxkeychain$"))',
    // cfprefsd writes ~/Library/Preferences for its caller, in the home of the user record, whatever HOME says.
    '(deny user-preference-read user-preference-write)',
    // A unit must not end another unit's processes, the runner's or the user's (`pkill node` in a task).
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    // A local server would act outside this profile. Name resolution and the unit's own sockets stay open.
    '(deny network-outbound (remote unix-socket))',
    '(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder"))'
      + ` (remote unix-socket ${subpaths([unit])}))`,
    '(deny network-outbound (remote ip "localhost:*"))',
    // A process started by launchd or LaunchServices would not inherit this profile.
    `(deny mach-lookup ${SERVICES.join(' ')})`,
    '(deny job-creation)',
    '(deny appleevent-send)',
    '(deny lsopen)',
    '',
  ].join('\n');
}

// What the agent must read from installations that may live under the home; an absent one is skipped.
export function installDirs({ claudeBin, execPath, pluginDir }) {
  const claude = claudeBin && realOrNull(claudeBin);
  const node = execPath && realOrNull(execPath);
  const plugin = pluginDir && realOrNull(pluginDir);
  return [claude && dirname(claude), node && dirname(dirname(node)), plugin].filter(Boolean);
}

// The unit's `bin`, the real node directory, then the caller's absolute entries outside the home: a `node` shim under
// the home cannot run inside the profile.
export function sandboxPath({ env, bin, home, execPath = process.execPath }) {
  const homes = [home, realpathSync(home)];
  const outside = (entry) => [entry, realOrNull(entry)]
    .every((path) => path === null || !homes.some((dir) => within(path, dir)));
  const caller = (env.PATH ?? '').split(delimiter).filter((entry) => isAbsolute(entry) && outside(entry));
  return [bin, dirname(realpathSync(execPath)), ...caller].join(delimiter);
}

// The whole environment of a sandboxed process. Without `token` (grading) there is no credential in it. zsh writes a
// here-document to a file named by TMPPREFIX (`/tmp/zsh` when unset), not by TMPDIR, and the profile denies `/tmp`.
export function agentEnv({ env, unit, token, home, execPath }) {
  return {
    PATH: sandboxPath({ env, bin: unit.bin, home, execPath }),
    LANG: env.LANG || 'en_US.UTF-8',
    ...(env.LC_ALL ? { LC_ALL: env.LC_ALL } : {}),
    ...(env.LC_CTYPE ? { LC_CTYPE: env.LC_CTYPE } : {}),
    HOME: unit.home,
    CLAUDE_CONFIG_DIR: unit.config,
    TMPDIR: unit.tmp,
    TMPPREFIX: join(unit.tmp, 'zsh'),
    CLAUDE_CODE_TMPDIR: unit.tmp,
    GIT_CONFIG_NOSYSTEM: '1',
    TRIQUAL_REPLAY: '1',
    ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
  };
}

export function sandboxed(argv, { profileFile }) {
  return [SANDBOX_EXEC, '-f', profileFile, ...argv];
}

export function sandboxAvailable(platform = process.platform) {
  return platform === 'darwin' && existsSync(SANDBOX_EXEC);
}
