// The run that doctor and triqual sync hand to their checks and steps: one command, no shell (on Windows a .cmd or .bat
// shim goes through cmd.exe, see resolveSpawn), a timeout. node: built-ins only.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

const { extname } = win32;

// Windows: Node's spawn without a shell neither searches PATHEXT nor may run a .cmd or .bat file, so an npm shim such
// as `codex.cmd` is ENOENT (and, given its full path, EINVAL). resolveSpawn finds the command on PATH with PATHEXT and
// returns how to spawn it: an .exe or .com directly, a .cmd or .bat through `cmd.exe /d /s /c` with every part quoted.
// Elsewhere, and when nothing is found, the command is returned unchanged (a spawn ENOENT still reads as 127).
export function resolveSpawn(cmd, args, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return { file: cmd, args };
  const pathOf = env.Path ?? env.PATH ?? '';
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasDir = cmd.includes('/') || cmd.includes('\\');
  const withExts = (base) => (extname(base) ? [base, ...exts.map((e) => base + e)] : exts.map((e) => base + e));
  const candidates = hasDir
    ? withExts(cmd)
    : pathOf.split(';').filter(Boolean).flatMap((dir) => withExts(win32.join(dir, cmd)));
  const found = candidates.find((c) => exists(c));
  if (!found) return { file: cmd, args };
  const ext = extname(found).toLowerCase();
  if (ext !== '.cmd' && ext !== '.bat') return { file: found, args };
  const line = [found, ...args].map(cmdQuote).join(' ');
  return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

// One argument for a cmd.exe command line: double-quoted, inner double quotes doubled.
export function cmdQuote(s) {
  return `"${String(s).replace(/"/g, '""')}"`;
}

// The CLI's run: spawns without a shell (in `cwd` when given) and resolves { code, stdout, stderr }. A spawn error
// (ENOENT) is code 127; a run past timeoutMs is killed and resolves code 124 at once, even while a grandchild still
// holds the pipes.
export function realRun(cmd, args, { timeoutMs, cwd }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const r = resolveSpawn(cmd, args);
    let child;
    try {
      child = spawn(r.file, r.args, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: r.windowsVerbatimArguments === true,
      });
    } catch (err) {
      resolve({ code: 127, stdout: '', stderr: err.message });
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      // 'close' waits for every holder of the pipes, so a grandchild would outlive the timeout: stop reading now.
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code: 124, stdout, stderr });
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.on('error', (err) => done({ code: 127, stdout, stderr: stderr || err.message }));
    child.on('close', (code) => done({ code: code ?? 1, stdout, stderr }));
  });
}
