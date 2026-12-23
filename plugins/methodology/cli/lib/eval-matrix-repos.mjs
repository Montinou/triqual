// Per-repository setup config (replay-repos.json), the shell runner for replay clones and the source repository of a replay case.
// node: built-ins only.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, posix } from 'node:path';
import { brandDir } from './brand.mjs';

const DEFAULT_TIMEOUT_SECONDS = 600;
const GIT_TIMEOUT_MS = 60_000;
const HEX = /^[0-9a-f]{4,64}$/i;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
// An exclusion is a relative path without a .. segment: it names a path inside the repository and nothing above it. The
// clone reads it literally, so a glob or a backslash would match nothing and the file would stay: they are refused.
const isExcludePath = (p) => typeof p === 'string' && p !== '' && p !== '.' && !isAbsolute(p) && !/[*?[\\]/.test(p)
  && !p.split('/').includes('..');

// Whether an exclude path is `path` (relative to the repository) or a directory above it.
export function isExcluded(path, exclude = []) {
  return exclude.map((ex) => posix.normalize(ex).replace(/\/$/, '')).some((ex) => path === ex || path.startsWith(`${ex}/`));
}

// The environment of every git call in the replay modules: the process env minus each GIT_* variable (GIT_DIR and the like would
// point git at another repository, and a hook or `git rebase --exec` exports them), then `extra` on top. GIT_CONFIG_NOSYSTEM stays:
// it only drops the system config, so a test can keep the machine's config out.
export function gitEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_') || key === 'GIT_CONFIG_NOSYSTEM') env[key] = value;
  }
  return { ...env, ...extra };
}

// brandDir($XDG_CONFIG_HOME or home/.config)/replay-repos.json (the directory of experiments.json).
export function replayReposPath(env, home) {
  return join(brandDir(env.XDG_CONFIG_HOME || join(home, '.config')), 'replay-repos.json');
}

// Loads replay-repos.json: missing file -> {}; unreadable/invalid JSON or invalid entry -> throws Error('replay-repos file: invalid <repoName>').
// An entry may give `path` (the repository, absolute) and `exclude` (relative paths the clone must not hold).
export function loadReplayRepos(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return {};
    throw new Error('replay-repos file: invalid unreadable');
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('replay-repos file: invalid unreadable');
  }
  if (!isObject(raw)) throw new Error('replay-repos file: invalid unreadable');
  const out = {};
  for (const [repoName, entry] of Object.entries(raw)) {
    if (!isObject(entry) || typeof entry.setup !== 'string' || entry.setup === '') {
      throw new Error(`replay-repos file: invalid ${repoName}`);
    }
    const timeoutSeconds = entry.timeoutSeconds === undefined ? DEFAULT_TIMEOUT_SECONDS : entry.timeoutSeconds;
    if (!isPositiveInt(timeoutSeconds)) {
      throw new Error(`replay-repos file: invalid ${repoName}`);
    }
    if (entry.path !== undefined && (typeof entry.path !== 'string' || !isAbsolute(entry.path))) {
      throw new Error(`replay-repos file: invalid ${repoName}`);
    }
    if (entry.exclude !== undefined && (!Array.isArray(entry.exclude) || !entry.exclude.every(isExcludePath))) {
      throw new Error(`replay-repos file: invalid ${repoName}`);
    }
    out[repoName] = { setup: entry.setup, timeoutSeconds };
    if (entry.path !== undefined) out[repoName].path = entry.path;
    if (entry.exclude !== undefined) out[repoName].exclude = entry.exclude;
  }
  return out;
}

// What runShell keeps of a command's output in `outputFile`: at most its last bytes.
export const OUTPUT_TAIL_BYTES = 1024 * 1024;
// How long the launcher goes on reading the output after the command has ended: a background process the command left behind can
// hold the output open for as long as it lives, and the result does not wait for it.
const OUTPUT_DRAIN_MS = 500;

// Launcher run by node: starts the command argv[1] (a JSON array: program and arguments) as the leader of its own process group,
// and on timeout (argv[2] ms) SIGKILLs the whole group. Prints {code, timedOut} as JSON on stdout. With an output file (argv[3])
// it reads the command's stdout and stderr and writes the whole lines within their last argv[4] bytes there, mode 0600, with a
// first line that counts what was dropped; without one the output is discarded. A text to replace in what is kept arrives on the
// launcher's own stdin, followed by a newline: it is in no argument and no environment, the command never has it, and the file
// never holds it, whatever ends the caller. A caller that ended before it wrote that line said nothing about what to replace,
// so nothing is kept.
export const LAUNCHER = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [argv, ms, out, cap, drainMs] = [JSON.parse(process.argv[1]), Number(process.argv[2]), process.argv[3], Number(process.argv[4]), Number(process.argv[5])];
// latin1 holds every byte as one character, so the output is written back as it was read.
const told = out ? fs.readFileSync(0, 'latin1') : '';
const keeps = told.endsWith('\\n');
const mask = told.slice(0, -1);
const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: out ? ['ignore', 'pipe', 'pipe'] : 'ignore' });
const chunks = [];
let kept = 0;
let dropped = 0;
const keep = (chunk) => {
  chunks.push(chunk);
  kept += chunk.length;
  while (kept > cap) {
    const over = Math.min(kept - cap, chunks[0].length);
    chunks[0] = chunks[0].subarray(over);
    if (chunks[0].length === 0) chunks.shift();
    kept -= over;
    dropped += over;
  }
};
if (out) for (const stream of [child.stdout, child.stderr]) stream.on('data', keep);
let timedOut = false;
let result = null;
const timer = setTimeout(() => {
  timedOut = true;
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}, ms);
const finish = () => {
  if (result === null) return;
  const done = result;
  result = null;
  clearTimeout(timer);
  if (keeps) {
    let body = Buffer.concat(chunks);
    // A cut inside a line can leave the end of the text to replace, which no longer matches it: what is kept starts at a line.
    if (dropped > 0) {
      const newline = body.indexOf(10);
      const cut = newline < 0 ? body.length : newline + 1;
      dropped += cut;
      body = body.subarray(cut);
    }
    const note = dropped > 0 ? '[' + dropped + ' bytes of earlier output dropped]\\n' : '';
    const text = body.toString('latin1');
    // The file is for reading a result afterwards: a file that cannot be written never changes the result.
    try {
      fs.rmSync(out, { force: true });
      fs.writeFileSync(out, Buffer.from(note + (mask ? text.split(mask).join('[credential removed]') : text), 'latin1'), { mode: 0o600 });
    } catch {}
  }
  process.stdout.write(JSON.stringify(done), () => process.exit(0));
};
child.on('error', () => { result = { code: null, timedOut: false }; finish(); });
child.on('exit', (code) => {
  result = { code, timedOut };
  if (out) setTimeout(finish, drainMs);
  else finish();
});
child.on('close', finish);
`;

// Runs `/bin/sh -c command` in `dir` (in its own process group, killed whole on timeout) with a timeout in seconds. Its output is
// discarded, or with `outputFile` kept there: the whole lines within the last OUTPUT_TAIL_BYTES of stdout and stderr together, in a
// file of mode 0600 that replaces any earlier one (the directory is the caller's to create; a file that cannot be written leaves
// the result as it is). With `mask`, a text of one line, every occurrence of it is replaced before the file is written.
// With `wrap`, the command is wrap(['/bin/sh', '-c', command], { profileFile }) instead: the sandbox of a replay unit.
export function runShell(dir, command, { timeoutSeconds, env, wrap, profileFile, outputFile, mask }) {
  const argv = wrap ? wrap(['/bin/sh', '-c', command], { profileFile }) : ['/bin/sh', '-c', command];
  const start = Date.now();
  const launch = [JSON.stringify(argv), String(timeoutSeconds * 1000), outputFile ?? '', String(OUTPUT_TAIL_BYTES), String(OUTPUT_DRAIN_MS)];
  const r = spawnSync(process.execPath, ['-e', LAUNCHER, ...launch], {
    cwd: dir,
    env,
    input: `${mask ?? ''}\n`,
    stdio: ['pipe', 'pipe', 'ignore'],
    encoding: 'utf8',
  });
  const seconds = (Date.now() - start) / 1000;
  let result = { code: null, timedOut: false };
  try {
    result = JSON.parse(r.stdout);
  } catch {}
  const { code, timedOut } = result;
  return { ok: code === 0 && !timedOut && !r.error, code, timedOut, seconds };
}

// Runs `entry.setup` in `dir` with `REPLAY_REPO=<repo>` added to `env`.
export function runSetup(dir, entry, { repo, env }) {
  const { ok, seconds } = runShell(dir, entry.setup, {
    timeoutSeconds: entry.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
    env: { ...env, REPLAY_REPO: repo },
  });
  return { ok, seconds };
}

// The repository a replay case is cloned from: the case's own repo when that path still exists (a worktree may have been removed),
// else the configured `entry.path`. An unlisted repository (no entry) has no configured path. Returned only when that repository holds
// both the case's base and original commits; else null.
export function sourceRepo(kase, entry) {
  const repo = kase.repo && existsSync(kase.repo) ? kase.repo : entry?.path;
  if (!repo) return null;
  const hasCommit = (sha) => HEX.test(String(sha ?? ''))
    && spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`], { env: gitEnv(), timeout: GIT_TIMEOUT_MS }).status === 0;
  return hasCommit(kase.base) && hasCommit(kase.original) ? repo : null;
}
