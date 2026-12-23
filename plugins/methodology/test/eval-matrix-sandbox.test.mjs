import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import {
  agentEnv, installDirs, sandboxAvailable, sandboxPath, sandboxProfile, sandboxed, unitDirs,
} from '../cli/lib/eval-matrix-sandbox.mjs';
import { runShell } from '../cli/lib/eval-matrix-repos.mjs';

// Every home here is a fake one inside a temporary directory and nothing reads or writes the real home, except the
// preferences test: the preferences daemon only ever serves the home of the user record.
const darwin = { skip: process.platform !== 'darwin' };
const MADE_UP = 'not-a-real-credential';

const put = (file, text, mode) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode) chmodSync(file, mode);
  return file;
};

// A fake home, a run root with one unit, and the profile of that unit.
function fixture(parent = tmpdir()) {
  const base = realpathSync(mkdtempSync(join(parent, 'cm-sandbox-')));
  const home = join(base, 'home');
  const runRoot = join(base, 'run');
  const source = join(base, 'source');
  for (const dir of [home, runRoot, source]) mkdirSync(dir);
  const unit = unitDirs(join(runRoot, 'unit-a'));
  mkdirSync(unit.clone);
  const p = { home, runRoot, unitRoot: unit.root, allowRead: [], denyRead: [source] };
  return { base, home, runRoot, source, unit, p };
}

// Runs argv under the profile of the fixture, with the agent's environment and the clone as the working directory.
function inside(f, argv, { env = { PATH: process.env.PATH }, allowRead = [] } = {}) {
  const profileFile = put(join(f.runRoot, 'unit-a.sb'), sandboxProfile({ ...f.p, allowRead }));
  const [cmd, ...args] = sandboxed(argv, { profileFile });
  return spawnSync(cmd, args, {
    cwd: f.unit.clone, encoding: 'utf8', env: agentEnv({ env, unit: f.unit, home: f.home }),
  });
}

test('unit directories are made under the root, the clone is left to be created and git has an identity', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cm-sandbox-')));
  const unit = unitDirs(join(base, 'unit'));
  assert.deepEqual(Object.keys(unit), ['root', 'clone', 'home', 'config', 'tmp', 'bin']);
  for (const key of ['home', 'config', 'tmp', 'bin']) assert.ok(existsSync(unit[key]), key);
  assert.equal(existsSync(unit.clone), false);
  assert.match(readFileSync(join(unit.home, '.gitconfig'), 'utf8'), /\[user\]\n\tname = .+\n\temail = .+@.+\n/);
});

const envInput = (extra = {}) => {
  const f = fixture();
  return {
    env: { PATH: '/usr/bin', GH_TOKEN: 'fake-gh', ANTHROPIC_API_KEY: 'fake-key', SSH_AUTH_SOCK: '/fake', ...extra },
    unit: f.unit,
    token: MADE_UP,
    home: f.home,
  };
};

test('the environment is an allowlist', () => {
  const a = envInput();
  assert.deepEqual(Object.keys(agentEnv(a)).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_TMPDIR',
    'CLAUDE_CONFIG_DIR', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'LANG', 'PATH', 'TMPDIR', 'TMPPREFIX', 'TRIQUAL_REPLAY']);
  const env = agentEnv(a);
  assert.deepEqual(
    [env.HOME, env.CLAUDE_CONFIG_DIR, env.TMPDIR, env.CLAUDE_CODE_TMPDIR, env.CLAUDE_CODE_OAUTH_TOKEN],
    [a.unit.home, a.unit.config, a.unit.tmp, a.unit.tmp, MADE_UP],
  );
  assert.equal(env.TMPPREFIX, join(a.unit.tmp, 'zsh'));
});

// zsh writes a here-document to a file named by TMPPREFIX (`/tmp/zsh` when unset), not by TMPDIR.
test('a zsh here-document works inside the profile', { skip: !sandboxAvailable() || !existsSync('/bin/zsh') }, () => {
  const r = inside(fixture(), ['/bin/zsh', '-c', 'cat <<EOT\nwritten\nEOT']);
  assert.deepEqual([r.status, r.stdout], [0, 'written\n'], r.stderr);
});

// The grader keeps a unit's test output outside the unit: the launcher writes the file, the sandboxed command only prints.
test('runShell keeps what a sandboxed command printed in a file the command itself cannot write', { skip: !sandboxAvailable() }, () => {
  const f = fixture();
  const profileFile = put(join(f.runRoot, 'unit-a.sb'), sandboxProfile(f.p));
  const outputFile = join(f.base, 'kept.txt');
  const direct = join(f.base, 'direct.txt');
  const env = agentEnv({ env: { PATH: process.env.PATH }, unit: f.unit, home: f.home });
  const r = runShell(f.unit.clone, `echo from-inside; echo denied > '${direct}'; echo after`, {
    timeoutSeconds: 20, env, wrap: sandboxed, profileFile, outputFile,
  });
  assert.deepEqual([r.code, r.timedOut], [0, false]);
  assert.equal(existsSync(direct), false);
  const text = readFileSync(outputFile, 'utf8');
  assert.match(text, /^from-inside$/m);
  assert.match(text, /direct\.txt: Operation not permitted/);
  assert.match(text, /^after$/m);
});

test('the locale variables pass only when set, and no token means no credential', () => {
  const env = agentEnv({ ...envInput({ LANG: 'es_AR.UTF-8', LC_ALL: 'C', LC_CTYPE: 'UTF-8' }), token: undefined });
  assert.deepEqual([env.LANG, env.LC_ALL, env.LC_CTYPE], ['es_AR.UTF-8', 'C', 'UTF-8']);
  assert.equal('CLAUDE_CODE_OAUTH_TOKEN' in env, false);
});

test('PATH is the unit bin, the real node directory, then the caller entries outside the home', () => {
  const { base, home, unit: { bin } } = fixture();
  mkdirSync(join(home, 'bin'));
  symlinkSync(join(home, 'bin'), join(base, 'into-home'));
  const PATH = [`${home}/bin`, join(base, 'into-home'), home, '', 'relative', '/usr/bin'].join(delimiter);
  assert.deepEqual(
    sandboxPath({ env: { PATH }, bin, home }).split(delimiter),
    [bin, dirname(realpathSync(process.execPath)), '/usr/bin'],
  );
});

test('the install directories are the resolved claude directory, node prefix and plugin, absent ones skipped', () => {
  const { base, home } = fixture();
  const claude = put(join(home, 'share', 'versions', '1.0'), '');
  const node = put(join(home, 'node', 'bin', 'node'), '');
  mkdirSync(join(home, 'plugin'));
  symlinkSync(claude, join(base, 'claude'));
  assert.deepEqual(
    installDirs({ claudeBin: join(base, 'claude'), execPath: node, pluginDir: join(home, 'plugin') }),
    [join(home, 'share', 'versions'), join(home, 'node'), join(home, 'plugin')],
  );
  assert.deepEqual(installDirs({ claudeBin: join(base, 'none'), execPath: node, pluginDir: null }), [join(home, 'node')]);
});

test('a profile that would open the home is refused', () => {
  const { home, p } = fixture();
  assert.throws(() => sandboxProfile({ ...p, allowRead: [dirname(home)] }), /would open/);
  assert.throws(() => sandboxProfile({ ...p, allowRead: [home] }), /would open/);
  assert.throws(() => sandboxProfile({ ...p, unitRoot: dirname(home) }), /would open/);
  assert.throws(() => sandboxProfile({ ...p, allowRead: [p.runRoot] }), /would open/);
  mkdirSync(join(home, 'tools'));
  assert.doesNotThrow(() => sandboxProfile({ ...p, allowRead: [join(home, 'tools')] }));
});

test('paths are written resolved', () => {
  const { base, home, p } = fixture();
  const link = `${base}-link`;
  symlinkSync(base, link);
  const via = (path) => path.replace(base, link);
  const profile = sandboxProfile({
    home: via(home), runRoot: via(p.runRoot), unitRoot: via(p.unitRoot), allowRead: [], denyRead: p.denyRead.map(via),
  });
  assert.ok(profile.includes(realpathSync(home)));
  assert.equal(profile.includes(link), false);
});

test('an empty deny list writes no deny rule that would cover every file', () => {
  const { p } = fixture();
  assert.equal(sandboxProfile({ ...p, denyRead: [] }).includes('(deny file-read-data)'), false);
});

test('the sandbox wraps the argv and exists only on macOS', () => {
  assert.deepEqual(sandboxed(['node', '-v'], { profileFile: '/p.sb' }), ['/usr/bin/sandbox-exec', '-f', '/p.sb', 'node', '-v']);
  assert.equal(sandboxAvailable('linux'), false);
  assert.equal(sandboxAvailable(), process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec'));
});

test('inside: with a node shim under the denied home first on the caller PATH, node and npm still run', darwin, () => {
  const f = fixture();
  put(join(f.home, 'bin', 'node'), '#!/bin/sh\necho shim\n', 0o755);
  const env = { PATH: `${join(f.home, 'bin')}${delimiter}${process.env.PATH}` };
  const node = inside(f, ['node', '-p', '"real"'], { env });
  assert.equal(node.stdout, 'real\n', node.stderr);
  const npm = inside(f, ['npm', '--version'], { env });
  assert.match(npm.stdout, /^\d+\.\d+/, npm.stderr);
});

test('inside: a core.fsmonitor written into the clone config cannot write outside the unit root', darwin, () => {
  const f = fixture();
  const outside = join(f.base, 'escaped');
  const ran = join(f.unit.tmp, 'ran');
  const hook = put(join(f.unit.bin, 'monitor'), `#!/bin/sh\n: > '${ran}'\n: > '${outside}'\n`, 0o755);
  execFileSync('git', ['init', '-q', f.unit.clone]);
  execFileSync('git', ['-C', f.unit.clone, 'config', 'core.fsmonitor', hook]);
  const status = inside(f, ['git', 'status', '--porcelain']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(existsSync(ran), true, 'the monitor ran');
  assert.equal(existsSync(outside), false);
});

test('inside: the case store, the source repository, .claude/projects and another unit are unreadable', darwin, () => {
  const f = fixture();
  const other = unitDirs(join(f.runRoot, 'unit-b'));
  const secrets = [
    put(join(f.home, '.local', 'share', 'triqual', 'evals', 'case.json'), 'secret'),
    put(join(f.source, 'answer.txt'), 'secret'),
    put(join(f.home, '.claude', 'projects', 'session.jsonl'), 'secret'),
    put(join(other.root, 'clone', 'answer.txt'), 'secret'),
  ];
  const own = put(join(f.unit.clone, 'own.txt'), 'mine');
  assert.equal(inside(f, ['/bin/cat', own]).stdout, 'mine');
  for (const secret of secrets) {
    const cat = inside(f, ['/bin/cat', secret]);
    assert.notEqual(cat.status, 0, secret);
    assert.equal(cat.stdout, '', secret);
    assert.match(cat.stderr, /Operation not permitted/, secret);
  }
});

test('inside: writing to the home fails; git commit and npm test succeed; /usr/bin/security does not run', darwin, () => {
  const f = fixture();
  const write = inside(f, ['/bin/sh', '-c', `: > '${join(f.home, 'written')}'`]);
  assert.notEqual(write.status, 0);
  assert.equal(existsSync(join(f.home, 'written')), false);

  put(join(f.unit.home, '.npmrc'), 'update-notifier=false\n');
  put(join(f.unit.clone, 'package.json'), '{ "scripts": { "test": "node -e \\"process.exit(0)\\"" } }\n');
  const commit = inside(f, ['/bin/sh', '-c', 'git init -q && git add -A && git commit -qm one && git log --format=%s']);
  assert.equal(commit.stdout, 'one\n', commit.stderr);
  const npm = inside(f, ['npm', 'test']);
  assert.equal(npm.status, 0, npm.stderr);

  const security = inside(f, ['/usr/bin/security', 'help']);
  assert.notEqual(security.status, 0);
  assert.match(security.stderr, /Operation not permitted/);
  const helper = put(join(f.unit.bin, 'git-credential-osxkeychain'), '#!/bin/sh\necho ran\n', 0o755);
  const credential = inside(f, [helper]);
  assert.notEqual(credential.status, 0);
  assert.equal(credential.stdout, '');
});

// Only a throwaway domain is written, and the cleanup removes it outside the sandbox whether or not the rules held. The
// profile closes the real home, as in a replay: without the daemon, a read falls back to the plist file itself.
test('inside: the preferences of the real home are neither written nor read', darwin, () => {
  const f = fixture();
  f.p.home = userInfo().homedir;
  const domain = `dev.triqual.test.${process.pid}.${randomBytes(6).toString('hex')}`;
  const defaults = (...args) => spawnSync('/usr/bin/defaults', args, { encoding: 'utf8' });
  try {
    assert.equal(defaults('write', domain, 'outside', MADE_UP).status, 0);
    const write = inside(f, ['/usr/bin/defaults', 'write', domain, 'inside', 'escaped']);
    assert.notEqual(defaults('read', domain, 'inside').status, 0, 'the write inside reached the real home');
    assert.notEqual(write.status, 0, write.stderr);
    const read = inside(f, ['/usr/bin/defaults', 'read', domain, 'outside']);
    assert.equal(read.stdout, '', 'the read inside saw the real home');
    assert.notEqual(read.status, 0, read.stderr);
  } finally {
    defaults('delete', domain);
    // The delete empties the domain and leaves its plist, under the home of the user record.
    rmSync(join(userInfo().homedir, 'Library', 'Preferences', `${domain}.plist`), { force: true });
  }
});

// Signals only ever go to the exact pid of a process started here: never a name, a pattern or a foreign group.
test('inside: a process outside the sandbox, or in another unit, cannot be signalled', darwin, async (t) => {
  const f = fixture();
  const other = unitDirs(join(f.runRoot, 'unit-b'));
  const otherProfile = put(join(f.runRoot, 'unit-b.sb'), sandboxProfile({ ...f.p, unitRoot: other.root }));
  for (const argv of [['/bin/sleep', '30'], sandboxed(['/bin/sleep', '30'], { profileFile: otherProfile })]) {
    const child = spawn(argv[0], argv.slice(1), { stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    assert.ok(child.pid > 1);
    const kill = inside(f, ['/bin/kill', '-TERM', String(child.pid)]);
    // The exit of a killed child is only seen once the event loop runs again.
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal(child.signalCode, null, `${argv[0]} was killed from inside`);
    assert.match(kill.stderr, /Operation not permitted/);
  }
});

// A child, then a detached child that leads its own group, both started and signalled inside one sandbox.
const OWN = `
const { spawn } = require('child_process');
for (const detached of [false, true]) {
  const child = spawn('/bin/sleep', ['30'], { detached, stdio: 'ignore' });
  child.on('exit', (code, signal) => console.log(signal));
  process.kill(detached ? -child.pid : child.pid, 'SIGTERM');
}
`;

test('inside: a unit can still signal its own child and its own process group', darwin, () => {
  const run = inside(fixture(), [process.execPath, '-e', OWN]);
  assert.equal(run.stdout, 'SIGTERM\nSIGTERM\n', run.stderr);
});

// Asks launchd for the port of each named service and prints the results. A lookup sends the service nothing: no
// keychain is queried whether the profile denies it or not. 0 is found, 1100 is refused by the sandbox.
const LOOKUP = `
import ctypes, sys
lib = ctypes.CDLL(None)
boot = ctypes.c_uint.in_dll(lib, 'bootstrap_port')
for name in sys.argv[1:]:
    port = ctypes.c_uint()
    print(lib.bootstrap_look_up(boot, name.encode(), ctypes.byref(port)))
`;

test('inside: the keychain and Apple event services cannot be looked up, even by a renamed tool', darwin, () => {
  const f = fixture();
  const names = ['com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.coreservices.appleevents'];
  const argv = ['/usr/bin/python3', '-c', LOOKUP, ...names];
  const outside = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });
  assert.equal(outside.stdout, '0\n0\n0\n', outside.stderr);
  const denied = inside(f, argv);
  assert.equal(denied.stdout, '1100\n1100\n1100\n', denied.stderr);
});

// What a job started outside the profile would do: touch a file that the sandbox itself may not write.
const appears = (file, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end && !existsSync(file);) spawnSync('/bin/sleep', ['0.1']);
  return existsSync(file);
};

test('inside: no job can be given to launchd', darwin, () => {
  const f = fixture();
  const label = `dev.triqual.sandbox-test.${process.pid}`;
  const domain = `gui/${process.getuid()}`;
  const submitted = join(f.base, 'submitted');
  const booted = join(f.base, 'booted');
  const plist = put(join(f.unit.tmp, 'job.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${label}.boot</string><key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>${booted}</string></array></dict></plist>
`);
  try {
    const submit = inside(f, ['/bin/launchctl', 'submit', '-l', label, '--', '/usr/bin/touch', submitted]);
    const bootstrap = inside(f, ['/bin/launchctl', 'bootstrap', domain, plist]);
    assert.equal(appears(submitted), false, submit.stderr);
    assert.equal(appears(booted, 500), false, bootstrap.stderr);
    assert.notEqual(submit.status, 0);
    assert.notEqual(bootstrap.status, 0);
  } finally {
    spawnSync('/bin/launchctl', ['remove', label]);
    spawnSync('/bin/launchctl', ['bootout', `${domain}/${label}.boot`]);
  }
});

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

test('inside: LaunchServices does not open an application', darwin, () => {
  const f = fixture();
  const marker = join(f.base, 'opened');
  const app = join(f.unit.tmp, 'Probe.app');
  put(join(app, 'Contents', 'MacOS', 'probe'), `#!/bin/sh\n: > '${marker}'\n`, 0o755);
  put(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>probe</string>
<key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>
`);
  try {
    const open = inside(f, ['/usr/bin/open', '-g', '-n', app]);
    assert.equal(appears(marker), false, open.stderr);
    assert.notEqual(open.status, 0);
  } finally {
    spawnSync(LSREGISTER, ['-u', app]);
  }
});

// Sending a real Apple event could raise a system permission dialog, so this rule is only checked to be written, after
// the allows.
test('the profile denies Apple events, job creation and LaunchServices opening after its allows', () => {
  const { p } = fixture();
  const profile = sandboxProfile(p);
  for (const rule of ['(deny appleevent-send)', '(deny job-creation)', '(deny lsopen)', '(deny mach-lookup ']) {
    assert.ok(profile.indexOf(rule) > profile.lastIndexOf('(allow '), rule);
  }
});

// Connects and says how it went. The servers are the test's own; no local service is ever touched.
const CONNECT = `
const to = JSON.parse(process.argv[1]);
const socket = require('net').connect(to, () => { console.log('connected'); socket.destroy(); });
socket.on('error', (error) => console.log(error.code));
`;
const connect = (f, to) => inside(f, [process.execPath, '-e', CONNECT, JSON.stringify(to)]);

const listening = (t, to) => new Promise((ok, fail) => {
  const server = createServer((socket) => socket.destroy()).on('error', fail);
  server.listen(to, () => ok(server.address()));
  t.after(() => server.close());
});

test('inside: a unix socket outside the unit root cannot be reached, one under it can', darwin, async (t) => {
  // A socket name holds about 100 bytes, so this fixture sits in /tmp and not in the longer temporary directory.
  const f = fixture('/tmp');
  t.after(() => rmSync(f.base, { recursive: true, force: true }));
  const outside = join(f.base, 'out.sock');
  const own = join(f.unit.tmp, 'own.sock');
  await listening(t, outside);
  await listening(t, own);
  const denied = connect(f, { path: outside });
  assert.equal(denied.stdout, 'EPERM\n', denied.stderr);
  const allowed = connect(f, { path: own });
  assert.equal(allowed.stdout, 'connected\n', allowed.stderr);
});

test('inside: a TCP server of this machine cannot be reached by any local address', darwin, async (t) => {
  const f = fixture();
  const v4 = await listening(t, { port: 0, host: '127.0.0.1' });
  const v6 = await listening(t, { port: 0, host: '::1' });
  for (const to of [
    { port: v4.port, host: '127.0.0.1' }, { port: v4.port, host: 'localhost' },
    { port: v4.port, host: '0.0.0.0' }, { port: v6.port, host: '::1' },
  ]) {
    const denied = connect(f, to);
    assert.equal(denied.stdout, 'EPERM\n', `${to.host} ${denied.stderr}`);
  }
});

test('the profile keeps the name resolver socket open', () => {
  const { p } = fixture();
  assert.ok(sandboxProfile(p).includes('(remote unix-socket (path-literal "/private/var/run/mDNSResponder"))'));
});
