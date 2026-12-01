// scripts/lib/platform.mjs: what the executing-plans scripts share to behave the same on Windows, and the worktree install.
// Everything Windows-specific is a pure function of the platform it is given, so it is tested here on any platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forPlatform, installPlan, removeNodeModules, runInstall, samePath } from '../skills/executing-plans/scripts/lib/platform.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'platform-'));
const withTmp = (fn) => {
  const dir = tmp();
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('forPlatform: on Windows a .cmd shim becomes one shell command string, never an args array with shell: true', () => {
  const run = forPlatform('npm', ['ci'], { cwd: 'x' }, 'win32');
  assert.deepEqual(run, { command: 'npm ci', args: [], options: { cwd: 'x', shell: true, windowsHide: true } });
  assert.equal(forPlatform('npx', ['vitest', 'run', 'a b/c.test.ts'], {}, 'win32').command, 'npx vitest run "a b/c.test.ts"');
  assert.equal(forPlatform('pnpm', ['install', '--frozen-lockfile'], {}, 'win32').command, 'pnpm install --frozen-lockfile');
  assert.equal(forPlatform('yarn', ['say "hi"'], {}, 'win32').command, 'yarn "say ""hi"""');
});

test('forPlatform: anything but a shim on Windows, and every command elsewhere, is untouched', () => {
  const options = { stdio: 'inherit' };
  for (const [command, platform] of [['node', 'win32'], ['git', 'win32'], ['npm', 'linux'], ['npm', 'darwin'], ['npx', 'linux']]) {
    const run = forPlatform(command, ['a', 'b'], options, platform);
    assert.equal(run.command, command);
    assert.deepEqual(run.args, ['a', 'b']);
    assert.equal(run.options, options);
  }
});

test('samePath: trailing slashes and .. are resolved, case counts except on Windows', () => {
  assert.equal(samePath('/a/b/../c/', '/a/c'), true);
  assert.equal(samePath('/A/c', '/a/c', 'linux'), false);
  assert.equal(samePath('/A/c', '/a/c', 'win32'), true);
  assert.equal(samePath('/a/c', '/a/d', 'win32'), false);
});

test('removeNodeModules: removes every node_modules, unlinks a link and never touches its target, leaves .git and sources alone', () => withTmp((dir) => {
  const outside = join(dir, 'outside');
  const root = join(dir, 'checkout');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'keep\n');
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), '\n');
  symlinkSync(outside, join(root, 'node_modules', 'link'), 'junction');
  mkdirSync(join(root, 'packages', 'a', 'node_modules', 'x'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'ok.txt'), 'ok\n');
  mkdirSync(join(root, '.git', 'node_modules'), { recursive: true });

  assert.equal(removeNodeModules(root), 2);
  assert.equal(existsSync(join(root, 'node_modules')), false);
  assert.equal(existsSync(join(root, 'packages', 'a', 'node_modules')), false);
  assert.equal(existsSync(join(outside, 'keep.txt')), true, 'the target of a link was deleted');
  assert.equal(existsSync(join(root, 'src', 'ok.txt')), true);
  assert.equal(existsSync(join(root, '.git', 'node_modules')), true, '.git was entered');
  assert.equal(removeNodeModules(root), 0, 'a second call found something');
  assert.equal(removeNodeModules(join(dir, 'missing')), 0);
}));

test('installPlan: TRIQUAL_WORKTREE_INSTALL wins, empty means no install, else the lockfile decides', () => withTmp((dir) => {
  assert.equal(installPlan(dir, {}), null);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '\n');
  assert.deepEqual(installPlan(dir, {}), { label: 'pnpm install --frozen-lockfile', command: 'pnpm', args: ['install', '--frozen-lockfile'] });
  writeFileSync(join(dir, 'package-lock.json'), '{}\n');
  assert.equal(installPlan(dir, {}).label, 'npm ci', 'npm comes first when both lockfiles exist');
  assert.deepEqual(installPlan(dir, { TRIQUAL_WORKTREE_INSTALL: ' ln -s x y ' }), { label: 'ln -s x y', shell: 'ln -s x y' });
  assert.equal(installPlan(dir, { TRIQUAL_WORKTREE_INSTALL: '' }), null);
  assert.equal(installPlan(dir, { TRIQUAL_WORKTREE_INSTALL: '   ' }), null);
}));

test('runInstall: a command that succeeds, one that fails with stderr, one that exits without a word, and one that is missing', () => withTmp((dir) => {
  assert.deepEqual(runInstall({ label: 'ok', shell: 'node -e "process.exit(0)"' }, dir), { ok: true });
  assert.deepEqual(runInstall({ label: 'bad', shell: 'node -e "console.error(\'boom\');process.exit(1)"' }, dir), { ok: false, cause: 'boom' });
  assert.deepEqual(runInstall({ label: 'quiet', shell: 'node -e "process.exit(3)"' }, dir), { ok: false, cause: 'exited 3' });
  const missing = runInstall({ label: 'x', command: 'definitely-not-a-command-xyz', args: ['ci'] }, dir);
  assert.equal(missing.ok, false);
  assert.match(missing.cause, /ENOENT/);
}));

test('runInstall runs in the given directory', () => withTmp((dir) => {
  const done = runInstall({ label: 'mark', shell: 'node -e "require(\'fs\').writeFileSync(\'ran.txt\', \'x\')"' }, dir);
  assert.deepEqual(done, { ok: true });
  assert.equal(existsSync(join(dir, 'ran.txt')), true);
}));
