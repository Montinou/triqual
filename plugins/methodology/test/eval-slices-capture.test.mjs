// Tests for cli/eval-slices-capture.mjs: `triqual eval slices capture`. The `claude` child is a fake node script written to a
// temp dir (never the real claude); env, home and the roles directory are injected, so nothing touches the real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SUMMARY, main } from '../cli/eval-slices-capture.mjs';

const BODY = 'You receive a findings list and fix what is real.';
const DUMMY = 'capture-dummy';
const HEADER_SECRET = 'sk-ant-api03-HEADERSECRETVALUE0123456789abcdef';
const PARENT_SECRETS = { ANTHROPIC_AUTH_TOKEN: 'parent-auth-token-value', CLAUDE_CODE_OAUTH_TOKEN: 'parent-oauth-token-value', ANTHROPIC_API_KEY: 'parent-api-key-value' };

// The fake claude. `--version` prints the version. Otherwise it records its env and argv to $FAKE_LOG, posts a streamed main
// request with an Agent tool, a side call, then (unless FAKE_MODE=never) a subagent request whose system holds the body of
// the role the recorder asked for (read from <--plugin-dir>/agents/<role>.md, front matter removed).
const FAKE = `#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({
  args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()),
  env: { AUTH: process.env.ANTHROPIC_AUTH_TOKEN, OAUTH: process.env.CLAUDE_CODE_OAUTH_TOKEN, KEY: process.env.ANTHROPIC_API_KEY,
    BASE: process.env.ANTHROPIC_BASE_URL, CONFIG: process.env.CLAUDE_CONFIG_DIR, MODE: process.env.FAKE_MODE },
}) + '\\n');
const base = new URL(process.env.ANTHROPIC_BASE_URL);
function post(body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({ host: base.hostname, port: base.port, path: '/v1/messages?beta=true', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'x-api-key': ${JSON.stringify(HEADER_SECRET)} } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve(text));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
(async () => {
  const agent = { name: 'Agent', description: 'dispatch', input_schema: { type: 'object' } };
  const sse = await post({ model: 'm', stream: true, system: 'main prompt', tools: [agent], messages: [] });
  const delta = sse.split('\\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((d) => d.delta && d.delta.partial_json);
  await post({ model: 'm', system: 'title generator', messages: [] });
  if (process.env.FAKE_MODE === 'never' || !delta) return;
  const role = JSON.parse(delta.delta.partial_json).subagent_type.replace(/^roles:/, '');
  const dir = args[args.indexOf('--plugin-dir') + 1];
  const text = fs.readFileSync(dir + '/agents/' + role + '.md', 'utf8').replace(/^---\\r?\\n[\\s\\S]*?\\r?\\n---\\r?\\n?/, '');
  const tools = [{ name: 'Read', description: 'read', input_schema: { type: 'object' } }];
  await post({ model: 'm', stream: true, system: [{ type: 'text', text: 'prefix ' }, { type: 'text', text: text.trim() }], tools, messages: [] });
})().catch(() => process.exit(3));
`;

function fixture(roles = { 'review-fixer': BODY }) {
  const root = mkdtempSync(join(tmpdir(), 'slices-capture-test-'));
  const plugin = join(root, 'roles');
  mkdirSync(join(plugin, 'agents'), { recursive: true });
  for (const [name, body] of Object.entries(roles)) {
    writeFileSync(join(plugin, 'agents', `${name}.md`), `---\nname: ${name}\nmodel: sonnet\n---\n\n${body}\n`);
  }
  const bin = join(root, 'claude');
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  const home = join(root, 'home');
  mkdirSync(home);
  const log = join(root, 'fake.log');
  const env = { PATH: process.env.PATH, FAKE_LOG: log, TRIQUAL_EVALS_DIR: join(root, 'evals'), ...PARENT_SECRETS };
  return { root, plugin, rolesDir: join(plugin, 'agents'), bin, home, log, env, evals: join(root, 'evals') };
}

const sink = () => { let text = ''; return { write: (s) => { text += s; return true; }, get text() { return text; } }; };
const logged = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

async function run(fx, argv, extra = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env: fx.env, home: fx.home, rolesDir: fx.rolesDir, stdout, stderr, now: () => new Date('2026-12-10T00:00:00Z'), ...extra });
  return { code, out: stdout.text, err: stderr.text };
}

test('exports a one-line SUMMARY', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('a role is captured: the template holds the subagent system and tools and no header value or dummy key', async () => {
  const fx = fixture();
  try {
    const r = await run(fx, ['--role', 'review-fixer', '--bin', fx.bin]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, 'review-fixer 9.9.9 captured\ncaptured 1 of 1\n');
    const file = join(fx.evals, 'slices', 'templates', '9.9.9', 'review-fixer.json');
    const text = readFileSync(file, 'utf8');
    const t = JSON.parse(text);
    assert.equal(t.v, 1);
    assert.equal(t.ccVersion, '9.9.9');
    assert.equal(t.role, 'review-fixer');
    assert.equal(t.capturedAt, '2026-12-10T00:00:00.000Z');
    assert.deepEqual(t.system, [{ type: 'text', text: 'prefix ' }, { type: 'text', text: BODY }]);
    assert.deepEqual(t.tools, [{ name: 'Read', description: 'read', input_schema: { type: 'object' } }]);
    for (const secret of [DUMMY, HEADER_SECRET, ...Object.values(PARENT_SECRETS)]) assert.ok(!text.includes(secret), 'template must not hold a secret');
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('the child gets the dummy key and the recorder url, not the parent credentials; its dirs are empty temp dirs, removed after', async () => {
  const fx = fixture();
  try {
    const r = await run(fx, ['--role', 'review-fixer', '--bin', fx.bin]);
    assert.equal(r.code, 0, r.err);
    const [call] = logged(fx.log);
    assert.equal(call.env.AUTH, undefined);
    assert.equal(call.env.OAUTH, undefined);
    assert.equal(call.env.KEY, DUMMY);
    assert.match(call.env.BASE, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(call.env.CONFIG && call.env.CONFIG !== fx.home);
    assert.ok(call.cwd && call.cwd !== process.cwd());
    assert.deepEqual(call.cwdEntries, []);
    assert.equal(call.args[0], '-p');
    assert.ok(call.args[1].length > 0 && !call.args[1].startsWith('--'));
    assert.ok(call.args.includes('--exclude-dynamic-system-prompt-sections'));
    assert.equal(call.args[call.args.indexOf('--plugin-dir') + 1], fx.plugin);
    assert.ok(!existsSync(call.cwd), 'cwd temp dir removed');
    assert.ok(!existsSync(call.env.CONFIG), 'config temp dir removed');
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('a fake that never sends the subagent request is missed: exit 1, no template, no prompt text on stdout', async () => {
  const fx = fixture();
  fx.env.FAKE_MODE = 'never';
  try {
    const r = await run(fx, ['--role', 'review-fixer', '--bin', fx.bin]);
    assert.equal(r.code, 1);
    assert.equal(r.out, 'review-fixer 9.9.9 missed\ncaptured 0 of 1\n');
    assert.ok(!r.out.includes(BODY));
    assert.ok(!existsSync(join(fx.evals, 'slices', 'templates', '9.9.9', 'review-fixer.json')));
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('without --role every *.md of the roles directory is captured, in name order', async () => {
  const fx = fixture({ 'safety-reviewer': 'Check style and canaries.', 'review-fixer': BODY });
  writeFileSync(join(fx.rolesDir, 'notes.txt'), 'not a role');
  try {
    const r = await run(fx, ['--bin', fx.bin]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, 'review-fixer 9.9.9 captured\nsafety-reviewer 9.9.9 captured\ncaptured 2 of 2\n');
    assert.deepEqual(readdirSync(join(fx.evals, 'slices', 'templates', '9.9.9')).sort(), ['review-fixer.json', 'safety-reviewer.json']);
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('the spawn is called with the timeout dep and the version is read first; an unreadable version exits 1 without spawning a capture', async () => {
  const fx = fixture();
  try {
    const calls = [];
    const spawn = async (bin, args, opts) => { calls.push({ bin, args, opts }); return { code: 0, stdout: args.includes('--version') ? 'no version here' : '', stderr: '' }; };
    const r = await run(fx, ['--role', 'review-fixer', '--bin', '/x/claude'], { spawn, captureTimeoutMs: 1234 });
    assert.equal(r.code, 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ['--version']);
    assert.equal(r.out, '');
    const ok = [];
    const spawn2 = async (bin, args, opts) => { ok.push({ bin, args, opts }); return { code: 0, stdout: args.includes('--version') ? '1.2.3 (Claude Code)' : '', stderr: '' }; };
    const r2 = await run(fx, ['--role=review-fixer', '--bin=/x/claude'], { spawn: spawn2, captureTimeoutMs: 1234 });
    assert.equal(r2.code, 1);
    assert.equal(r2.out, 'review-fixer 1.2.3 missed\ncaptured 0 of 1\n');
    assert.equal(ok[1].bin, '/x/claude');
    assert.equal(ok[1].opts.timeoutMs, 1234);
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('usage errors exit 2: unknown argument, unknown role, invalid role name, missing value', async () => {
  const fx = fixture();
  try {
    for (const argv of [['--nope'], ['--role', 'ghost'], ['--role', '../x'], ['--role'], ['--bin']]) {
      const r = await run(fx, argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.equal(r.out, '');
    }
    const help = await run(fx, ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.out, /eval slices capture/);
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('the capture child keeps the loopback recorder out of the proxy: NO_PROXY and no_proxy hold 127.0.0.1 and localhost beside an existing entry', async () => {
  for (const [label, parent, expectUpper, expectLower] of [
    ['with an existing entry', { HTTPS_PROXY: 'http://proxy.invalid:3128', NO_PROXY: 'corp.example,127.0.0.1', no_proxy: 'other.example' }, 'corp.example,127.0.0.1,localhost', 'other.example,127.0.0.1,localhost'],
    ['with none', { HTTPS_PROXY: 'http://proxy.invalid:3128' }, '127.0.0.1,localhost', '127.0.0.1,localhost'],
  ]) {
    const fx = fixture();
    try {
      fx.env = { ...fx.env, ...parent };
      const calls = [];
      const spawn = async (bin, args, opts) => { calls.push({ args, env: opts.env }); return { stdout: args.includes('--version') ? '9.9.9 (Claude Code)' : '' }; };
      const r = await run(fx, ['--bin', fx.bin], { spawn });
      assert.equal(r.code, 1, 'the fake child records nothing, so the role is missed');
      const child = calls.find((c) => !c.args.includes('--version'));
      assert.equal(child.env.NO_PROXY, expectUpper, label);
      assert.equal(child.env.no_proxy, expectLower, label);
      assert.equal(child.env.HTTPS_PROXY, 'http://proxy.invalid:3128', 'the proxy variables themselves are kept');
      assert.match(child.env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
  }
});
