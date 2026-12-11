// Issue #119: on Windows `triqual sync` could not start the codex npm shim (spawn ENOENT) and could not repoint an
// existing skill link (EPERM on the rename). The Windows decisions are pure and injectable, so they run on every OS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdQuote, realRun, resolveSpawn } from '../cli/lib/run.mjs';
import { placeLink, replaceAt } from '../cli/lib/harness-links.mjs';

const WIN_ENV = { Path: 'C:\\Windows\\System32;E:\\npm\\global', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
const has = (...files) => (p) => files.some((f) => f.toLowerCase() === p.toLowerCase());

test('resolveSpawn leaves the command alone off Windows', () => {
  assert.deepEqual(resolveSpawn('codex', ['--version'], { platform: 'linux', env: {}, exists: () => true }),
    { file: 'codex', args: ['--version'] });
});

test('resolveSpawn runs an npm .cmd shim found on PATH through cmd.exe', () => {
  const r = resolveSpawn('codex', ['plugin', 'list', '--json'],
    { platform: 'win32', env: WIN_ENV, exists: has('E:\\npm\\global\\codex.cmd') });
  assert.equal(r.file, 'C:\\Windows\\System32\\cmd.exe');
  // PATHEXT is upper case and the Windows file system ignores case, so the found name is compared case-insensitively.
  assert.deepEqual(r.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(r.args[3].toLowerCase(), '""e:\\npm\\global\\codex.cmd" "plugin" "list" "--json""');
  assert.equal(r.windowsVerbatimArguments, true);
});

test('resolveSpawn prefers PATHEXT order and runs an .exe directly', () => {
  const r = resolveSpawn('git', ['status'],
    { platform: 'win32', env: WIN_ENV, exists: has('E:\\npm\\global\\git.exe', 'E:\\npm\\global\\git.cmd') });
  assert.equal(r.file.toLowerCase(), 'e:\\npm\\global\\git.exe');
  assert.deepEqual(r.args, ['status']);
  assert.equal(r.windowsVerbatimArguments, undefined);
});

test('resolveSpawn keeps an unknown command unchanged, so a missing binary still reads as 127', () => {
  assert.deepEqual(resolveSpawn('nope', ['x'], { platform: 'win32', env: WIN_ENV, exists: () => false }),
    { file: 'nope', args: ['x'] });
});

test('resolveSpawn resolves a given path with no extension', () => {
  const r = resolveSpawn('C:\\tools\\codex', [], { platform: 'win32', env: WIN_ENV, exists: has('C:\\tools\\codex.cmd') });
  assert.equal(r.args[3].toLowerCase(), '""c:\\tools\\codex.cmd""');
});

test('cmdQuote quotes spaces and doubles inner quotes', () => {
  assert.equal(cmdQuote('C:\\Users\\a b\\clone'), '"C:\\Users\\a b\\clone"');
  assert.equal(cmdQuote('say "hi"'), '"say ""hi"""');
});

const fakeFs = (log, { renameFailsOnce = 'EPERM', isLink = true, unlinkCode = null } = {}) => {
  let renames = 0;
  return {
    renameSync: (a, b) => {
      renames += 1;
      log.push(`rename ${a} -> ${b}`);
      if (renames === 1 && renameFailsOnce) throw Object.assign(new Error(renameFailsOnce), { code: renameFailsOnce });
    },
    lstatSync: () => ({ isSymbolicLink: () => isLink }),
    unlinkSync: (p) => {
      log.push(`unlink ${p}`);
      if (unlinkCode) throw Object.assign(new Error(unlinkCode), { code: unlinkCode });
    },
    rmdirSync: (p) => log.push(`rmdir ${p}`),
  };
};

test('replaceAt removes an existing link and renames again when Windows refuses the rename (EPERM)', () => {
  const log = [];
  replaceAt('tmp', 'link', fakeFs(log));
  assert.deepEqual(log, ['rename tmp -> link', 'unlink link', 'rename tmp -> link']);
});

test('replaceAt removes a directory link with rmdir when unlink is refused', () => {
  const log = [];
  replaceAt('tmp', 'link', fakeFs(log, { unlinkCode: 'EPERM' }));
  assert.deepEqual(log, ['rename tmp -> link', 'unlink link', 'rmdir link', 'rename tmp -> link']);
});

test('replaceAt never removes something that is not a link', () => {
  const log = [];
  assert.throws(() => replaceAt('tmp', 'dir', fakeFs(log, { isLink: false })), { code: 'EPERM' });
  assert.deepEqual(log, ['rename tmp -> dir']);
});

test('replaceAt rethrows other errors untouched', () => {
  const log = [];
  assert.throws(() => replaceAt('tmp', 'link', fakeFs(log, { renameFailsOnce: 'EACCES' })), { code: 'EACCES' });
  assert.deepEqual(log, ['rename tmp -> link']);
});

test('placeLink repoints an existing directory link', () => {
  const root = mkdtempSync(join(tmpdir(), 'tq119-'));
  try {
    const a = join(root, 'a');
    const b = join(root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    const link = join(root, 'skill');
    symlinkSync(a, link, 'dir');
    placeLink(b, link);
    assert.equal(readlinkSync(link), b);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('realRun starts a .cmd shim from PATH on Windows', { skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tq119-'));
  const saved = process.env.Path ?? process.env.PATH;
  try {
    writeFileSync(join(root, 'tqfake.cmd'), '@echo off\r\necho ok %*\r\n');
    process.env.Path = `${root};${saved}`;
    const r = await realRun('tqfake', ['plugin', 'a b'], { timeoutMs: 20000 });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /ok "plugin" "a b"/);
  } finally {
    process.env.Path = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
