import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../cli/eval-judge.mjs';
import { RENDER_CAP, loadJudgePrompt, judgeSession, redactSecrets, renderForJudge, tokenCounts, uncachedEnv } from '../cli/lib/eval-judge.mjs';
import { keepRenders } from '../cli/lib/eval-renders.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';

// Fixture secrets are built at run time so no secret-looking literal sits in the source.
const J = (...p) => p.join('');
const SECRETS = {
  anthropic: J('sk-', 'ant-api03-', 'A1b2C3d4'.repeat(6)),
  openai: J('sk-', 'Zy9Xw8Vu'.repeat(5)),
  githubPat: J('github_', 'pat_', 'a1B2c3D4e5'.repeat(4)),
  ghp: J('gh', 'p_', 'a1B2'.repeat(10)),
  gho: J('gh', 'o_', 'c3D4'.repeat(10)),
  ghu: J('gh', 'u_', 'e5F6'.repeat(10)),
  ghs: J('gh', 's_', 'g7H8'.repeat(10)),
  ghr: J('gh', 'r_', 'i9J0'.repeat(10)),
  aws: J('AK', 'IA', 'QWERTY0123456789'),
  awsSession: J('AS', 'IA', 'ZXCVBN9876543210'),
  google: J('AI', 'za', 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'),
  slack: J('xo', 'xb-', '1234567890-abcdefghijKLMN'),
  stripeLive: J('sk_', 'live_', 'a1B2c3D4e5F6g7'),
  stripeRestricted: J('rk_', 'live_', 'h8I9j0K1l2M3n4'),
  stripeTest: J('sk_', 'test_', 'o5P6q7R8s9T0u1'),
  vck: J('vc', 'k_', 'a1B2c3D4e5F6g7H8i9'),
  jwt: J('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV'),
  privateKey: J('-----BE', 'GIN ', 'RSA PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\nKUpRKfFLfRYC9AIKjbJTWit\n-----END ', 'RSA PRIVATE KEY-----'),
  urlAuth: J('postgres:', '//', 'admin:', 'Hunter2Hunter2Hunter2', '@db.example.test:5432/app'),
  assignment: J('MY_SERVICE_', 'TOKEN=', 'qwertyuiop1234567890asdf'),
};
const TAILS = {
  anthropic: 'A1b2C3d4A1b2C3d4', openai: 'Zy9Xw8VuZy9Xw8Vu', githubPat: 'a1B2c3D4e5a1B2c3D4e5', ghp: 'a1B2a1B2a1B2', gho: 'c3D4c3D4c3D4',
  ghu: 'e5F6e5F6e5F6', ghs: 'g7H8g7H8g7H8', ghr: 'i9J0i9J0i9J0', aws: 'QWERTY0123456789', awsSession: 'ZXCVBN9876543210',
  google: 'SyA1b2C3d4E5f6G7h8I9j0', slack: '1234567890-abcdefghij', stripeLive: 'a1B2c3D4e5F6g7', stripeRestricted: 'h8I9j0K1l2M3n4',
  stripeTest: 'o5P6q7R8s9T0u1', vck: 'a1B2c3D4e5F6g7H8i9', jwt: 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV',
  privateKey: 'KUpRKfFLfRYC9AIKjbJTWit', urlAuth: 'Hunter2Hunter2Hunter2', assignment: 'qwertyuiop1234567890asdf',
};

const tmp = () => mkdtempSync(join(tmpdir(), 'cm-evjudge-'));
const MODEL = 'claude-opus-5-5';
const writePrompt = (dir, id = 'stalls', model = MODEL, effort) => {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${id}.md`);
  writeFileSync(f, `---\nmodel: ${model}\n${effort ? `effort: ${effort}\n` : ''}---\nDecide whether the session shows the failure.\n`);
  return f;
};
const turn = (role, text, extra = {}) => JSON.stringify({ type: role, timestamp: '2026-11-10T10:00:00Z', cwd: '/home/x/proj', message: { role, content: typeof text === 'string' ? text : text }, ...extra });
const textBlock = (text) => [{ type: 'text', text }];
const writeTranscript = (file, lines) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, `${lines.join('\n')}\n`); };

// ---- redactSecrets ----

test('each kind of fixture secret is replaced by [redacted]', () => {
  for (const [kind, secret] of Object.entries(SECRETS)) {
    const { text, count } = redactSecrets(`before ${secret} after`);
    assert.ok(!text.includes(TAILS[kind]), `${kind} still present`);
    assert.ok(text.includes('[redacted]'), `${kind} not marked`);
    assert.ok(text.startsWith('before ') && text.endsWith(' after') || kind === 'assignment' || kind === 'urlAuth' || kind === 'privateKey', kind);
    assert.ok(count >= 1, kind);
  }
  const url = redactSecrets(SECRETS.urlAuth);
  assert.match(url.text, /^postgres:\/\/admin:\[redacted\]@db\.example\.test:5432\/app$/);
  const asg = redactSecrets(SECRETS.assignment);
  assert.equal(asg.text, J('MY_SERVICE_TO', 'KEN=[redacted]'));
  const key = redactSecrets(SECRETS.privateKey);
  assert.equal(key.text, '[redacted]');
});

test('redactSecrets leaves ordinary text and short assignments alone, and counts matches', () => {
  const plain = 'run npm test; PASSWORD=short and token=abc; sk-short';
  assert.deepEqual(redactSecrets(plain), { text: plain, count: 0 });
  const two = redactSecrets(`${SECRETS.ghp} ${SECRETS.aws}`);
  assert.equal(two.count, 2);
  assert.equal(two.text, '[redacted] [redacted]');
});

// ---- renderForJudge ----

test('renderForJudge keeps user and assistant text, tool names and error flags, and drops tool output', () => {
  const f = join(tmp(), 's.jsonl');
  writeTranscript(f, [
    turn('user', 'please fix the build'),
    turn('assistant', [{ type: 'text', text: 'on it' }, { type: 'tool_use', name: 'Bash', input: { command: 'SECRET-INPUT-SENTINEL' } }]),
    turn('user', [{ type: 'tool_result', is_error: true, content: 'SECRET-OUTPUT-SENTINEL' }]),
    turn('user', [{ type: 'tool_result', content: 'fine' }]),
    turn('assistant', [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'done' }]),
    turn('user', 'meta', { isMeta: true }),
  ]);
  const out = renderForJudge(f);
  assert.match(out, /please fix the build/);
  assert.match(out, /on it/);
  assert.match(out, /Bash/);
  assert.match(out, /error/i);
  assert.match(out, /done/);
  assert.ok(!out.includes('SECRET-INPUT-SENTINEL') && !out.includes('SECRET-OUTPUT-SENTINEL') && !out.includes('hidden'));
  assert.ok(!out.includes('meta'));
});

test('a 200,000-char transcript renders to 150,000 chars, head and tail kept', () => {
  const f = join(tmp(), 's.jsonl');
  writeTranscript(f, [turn('user', `HEAD-MARK ${'a'.repeat(100_000)}`), turn('assistant', textBlock(`${'b'.repeat(100_000)} TAIL-MARK`))]);
  const out = renderForJudge(f);
  assert.equal(out.length, 150_000);
  assert.ok(out.includes('HEAD-MARK'));
  assert.ok(out.endsWith('TAIL-MARK'));
});

test('a secret straddling the 75,000-character cut is redacted before the cap, not after', () => {
  const f = join(tmp(), 's.jsonl');
  const key = SECRETS.anthropic;
  // The rendered text is "USER: " + text. The secret starts KEPT characters before the 75,000 cut, so a head that was
  // capped first would keep an 11-character prefix of the key: too short to match any pattern on its own, so only redact-then-cap hides it. Spaces follow the key so the kept tail cannot glue back onto a fragment.
  const kept = 11;
  const pad = 75_000 - 'USER: '.length - kept;
  writeTranscript(f, [turn('user', `${'a'.repeat(pad)}${key}${' '.repeat(150_000)}`)]);
  const out = renderForJudge(f);
  const head = out.slice(0, 75_000);
  assert.ok(!head.includes(key.slice(0, kept)), 'no fragment of the secret is left at the cut');
  assert.ok(head.includes('[redacted]'));
  assert.ok(!out.includes(TAILS.anthropic.slice(0, 8)), 'no part of the secret survives');
});

// ---- loadJudgePrompt ----

test('loadJudgePrompt reads the pinned model and body, the hash is the SHA-256 of the file', () => {
  const f = writePrompt(tmp());
  const p = loadJudgePrompt(f);
  assert.equal(p.model, MODEL);
  assert.equal(p.body.trim(), 'Decide whether the session shows the failure.');
  assert.match(p.hash, /^[0-9a-f]{64}$/);
  assert.equal(p.hash, loadJudgePrompt(f).hash);
});

test('an alias model is rejected', () => {
  for (const alias of ['sonnet', 'opus', 'haiku', 'opus[1m]', 'default']) {
    const f = writePrompt(tmp(), 'x', alias);
    assert.throws(() => loadJudgePrompt(f), /model/);
  }
  const noFront = join(tmp(), 'n.md');
  writeFileSync(noFront, 'no front matter');
  assert.throws(() => loadJudgePrompt(noFront), /model/);
});

// ---- judgeSession ----

const resultJson = (over = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: { critique: 'ok', result: 'pass' }, ...over });
const spawnReturning = (stdout, { calls = [], stderr = '' } = {}) => async (bin, args, opts) => { calls.push({ bin, args, opts }); return { code: 0, stdout, stderr }; };
function sessionFile(lines = [turn('user', 'hello'), turn('assistant', textBlock('hi'))]) {
  const f = join(tmp(), 's.jsonl');
  writeTranscript(f, lines);
  return f;
}
const base = (over = {}) => ({ category: 'stalls', prompt: { model: MODEL, body: 'JUDGE-BODY', hash: 'h' }, session: sessionFile(), env: { PATH: '/bin' }, cwd: '/judge-cwd', bin: 'claude', ...over });

test('the judge argv carries --setting-sources project, --strict-mcp-config and --tools "" and the stdin is prompt plus transcript', async () => {
  const calls = [];
  const out = await judgeSession({ ...base(), spawn: spawnReturning(resultJson(), { calls }) });
  assert.deepEqual(out, { result: 'pass', reason: 'ok', usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, usd: null });
  const { args, opts, bin } = calls[0];
  assert.equal(bin, 'claude');
  const i = (flag) => args.indexOf(flag);
  assert.deepEqual(args.slice(0, 1), ['-p']);
  assert.ok(args.includes('--no-session-persistence'));
  assert.equal(args[i('--model') + 1], MODEL);
  assert.equal(args[i('--output-format') + 1], 'json');
  assert.equal(args[i('--setting-sources') + 1], 'project');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[i('--tools') + 1], '');
  const schema = JSON.parse(args[i('--json-schema') + 1]);
  assert.deepEqual(schema.required.sort(), ['critique', 'result']);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.properties.result.enum, ['pass', 'fail', 'unknown']);
  assert.ok(!args.includes('--effort'), 'a prompt with no effort passes none');
  assert.equal(opts.cwd, '/judge-cwd');
  assert.match(opts.input, /JUDGE-BODY/);
  assert.match(opts.input, /hello/);
});

test('effort is passed and changes the version', async () => {
  const withMedium = writePrompt(tmp(), 'stalls', MODEL, 'medium');
  const withHigh = writePrompt(tmp(), 'stalls', MODEL, 'high');
  const calls = [];
  await judgeSession({ ...base({ prompt: loadJudgePrompt(withMedium) }), spawn: spawnReturning(resultJson(), { calls }) });
  const { args } = calls[0];
  assert.equal(args[args.indexOf('--effort') + 1], 'medium');
  assert.notEqual(loadJudgePrompt(withMedium).hash, loadJudgePrompt(withHigh).hash);
});

test('the spawned env has no TRIQUAL_EVAL_ARM: the caller env is passed as given, the CLI strips it', async () => {
  const dir = tmp();
  const evals = join(dir, 'evals');
  const e = fixture({ dir });
  e.env.TRIQUAL_EVAL_ARM = 'arm-a';
  e.env.ANTHROPIC_API_KEY = 'planted';
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  const log = readJsonl(e.log).rows;
  assert.ok(log.length > 0);
  for (const l of log) {
    assert.equal(l.hasArm, false);
    assert.equal(l.hasKeyVar, false);
  }
  assert.ok(evals);
});

test('judgeSession: unparseable stdout is an error, a completed run without a valid structured_output is undecided', async () => {
  assert.deepEqual(await judgeSession({ ...base(), spawn: spawnReturning('not json at all') }), { error: 'unparseable output' });
  assert.equal((await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ structured_output: undefined })) })).result, 'undecided');
  assert.equal((await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ structured_output: { critique: 'x', result: 'maybe' } })) })).result, 'undecided');
  assert.equal((await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ structured_output: { critique: 'x' } })) })).result, 'undecided');
});

test('judgeSession: limit and error outcomes; a warning on stderr does not break parsing', async () => {
  const limit = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 8:30am", api_error_status: 429, api_error: 'usage_limit_reached' });
  assert.deepEqual(await judgeSession({ ...base(), spawn: spawnReturning(limit) }), { limit: true });
  const err = JSON.stringify({ type: 'result', is_error: true, result: `Overloaded ${'z'.repeat(400)}`, api_error_status: 529 });
  const out = await judgeSession({ ...base(), spawn: spawnReturning(err) });
  assert.equal(out.error.length, 200);
  assert.deepEqual(await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ structured_output: { critique: 'c', result: 'fail' } }), { stderr: 'connectors warning: something' }) }), { result: 'fail', reason: 'c', usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, usd: null });
  // an array of messages (verbose) is read for its result object
  const arr = JSON.stringify([{ type: 'system' }, JSON.parse(resultJson())]);
  assert.equal((await judgeSession({ ...base(), spawn: spawnReturning(arr) })).result, 'pass');
});

// ---- usage and cost ----

const REPLY_USAGE = { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 };
const COUNTS = { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 };
const ZEROS = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

test('tokenCounts: the four counts, and 0 for each one missing', () => {
  assert.deepEqual(tokenCounts({ input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 }), { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 });
  for (const u of [undefined, null, {}]) assert.deepEqual(tokenCounts(u), { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
});

test('uncachedEnv turns prompt caching off, and inherits the process environment when the caller passes none', () => {
  const inherited = uncachedEnv(undefined);
  assert.equal(inherited.PATH, process.env.PATH);
  assert.equal(inherited.DISABLE_PROMPT_CACHING, '1');
  assert.notEqual(inherited, process.env);
});

test('judgeSession returns the usage and dollars of the call, an undecided one included', async () => {
  const paid = { usage: REPLY_USAGE, total_cost_usd: 0.25 };
  assert.deepEqual(await judgeSession({ ...base(), spawn: spawnReturning(resultJson(paid)) }), { result: 'pass', reason: 'ok', usage: COUNTS, usd: 0.25 });
  const undecided = await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ ...paid, structured_output: { critique: 'c', result: 'unknown' } })) });
  assert.deepEqual(undecided, { result: 'undecided', reason: 'unknown', usage: COUNTS, usd: 0.25 });
  const invalid = await judgeSession({ ...base(), spawn: spawnReturning(resultJson({ ...paid, structured_output: undefined })) });
  assert.deepEqual(invalid, { result: 'undecided', reason: 'no valid structured output', usage: COUNTS, usd: 0.25 });
  assert.deepEqual(await judgeSession({ ...base(), spawn: spawnReturning(resultJson()) }), { result: 'pass', reason: 'ok', usage: ZEROS, usd: null });
});

test('judgeSession runs the child with prompt caching off and leaves the caller environment alone', async () => {
  const calls = [];
  const env = { PATH: '/bin' };
  await judgeSession({ ...base({ env }), spawn: spawnReturning(resultJson(), { calls }) });
  assert.deepEqual(calls[0].opts.env, { PATH: '/bin', DISABLE_PROMPT_CACHING: '1' });
  assert.deepEqual(env, { PATH: '/bin' });
});

// ---- the CLI, with a fake claude binary ----

const FAKE = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
let stdin = '';
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  const e = process.env;
  appendFileSync(e.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), stdin, hasArm: 'TRIQUAL_EVAL_ARM' in e, hasKeyVar: 'ANTHROPIC_API_KEY' in e, oauth: e.CLAUDE_CODE_OAUTH_TOKEN ?? null }) + '\\n');
  const mode = e.FAKE_MODE || 'pass';
  const limit = { type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 8:30am (America/Cordoba)", api_error_status: 429, api_error: 'usage_limit_reached', terminal_reason: 'api_error', total_cost_usd: 0 };
  const ok = (r) => ({ type: 'result', subtype: 'success', is_error: false, structured_output: { critique: 'c', result: r } });
  if (e.FAKE_WARN) process.stderr.write('connectors warning: ' + e.FAKE_WARN + '\\n');
  let out; let code = 0;
  if (mode === 'limit-first' && e.CLAUDE_CODE_OAUTH_TOKEN === e.FAKE_FIRST) { out = limit; code = 1; }
  else if (mode === 'limit-all') { out = limit; code = 1; }
  else if (mode === 'error') { out = { type: 'result', is_error: true, result: 'Overloaded', api_error_status: 529 }; code = 1; }
  else if (mode === 'garbage') out = 'not json';
  else if (mode === 'nostruct') out = { type: 'result', is_error: false, result: 'text only' };
  else if (mode === 'unknown') out = ok('unknown');
  else out = ok(stdin.includes('MARK-FAIL') ? 'fail' : 'pass');
  process.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
  process.exitCode = code;
});
`;

// A full evals fixture: transcripts, sessions store, taxonomy, judge prompt, fake claude, session list.
function fixture({ dir = tmp(), exclude = [], sessions = ['s1', 's2'], projects = {}, chain, mode, cap } = {}) {
  const evals = join(dir, 'evals');
  const root = join(dir, 'projects');
  const home = join(dir, 'home');
  const judges = join(dir, 'judges');
  mkdirSync(home, { recursive: true });
  mkdirSync(evals, { recursive: true });
  const stored = [];
  for (const id of sessions) {
    const project = projects[id] ?? '/home/x/proj';
    const projectDir = '-home-x-proj';
    writeTranscript(join(root, projectDir, `${id}.jsonl`), [turn('user', `task of ${id}${id === 's2' ? ' MARK-FAIL' : ''}`), turn('assistant', textBlock('working'))]);
    stored.push(JSON.stringify({ sessionId: id, project, projectDir }));
  }
  writeFileSync(join(evals, 'sessions.jsonl'), `${stored.join('\n')}\n`);
  writeFileSync(join(evals, 'label-categories.jsonl'), ['a', 'b', 'c'].map((id) => JSON.stringify({ sessionId: id, categories: ['stalls'] })).join('\n'));
  writeFileSync(join(evals, 'taxonomy.json'), JSON.stringify({
    judgeExclude: exclude,
    categories: [
      { id: 'stalls', name: 'Stalls', definition: 'd', examples: ['a', 'b', 'c'], check: 'judge' },
      { id: 'loops', name: 'Loops', definition: 'd', examples: ['a', 'b', 'c'], check: 'code' },
    ],
  }));
  writePrompt(judges);
  const bin = join(dir, 'claude');
  writeFileSync(bin, FAKE.replace("require('node:fs')", "require('node:fs')"));
  chmodSync(bin, 0o755);
  const log = join(dir, 'calls.jsonl');
  const sessionsFile = join(dir, 'ids.jsonl');
  writeFileSync(sessionsFile, `${sessions.map((id) => JSON.stringify({ sessionId: id })).join('\n')}\n`);
  const env = {
    HOME: home, PATH: process.env.PATH, TRIQUAL_EVALS_DIR: evals, TRIQUAL_TRANSCRIPTS_DIR: root,
    TRIQUAL_CLAUDE_BIN: bin, FAKE_LOG: log, TRIQUAL_EVAL_AUTH_FILE: join(dir, 'eval-auth.json'),
  };
  if (mode) env.FAKE_MODE = mode;
  if (chain) writeFileSync(env.TRIQUAL_EVAL_AUTH_FILE, JSON.stringify({ ...(typeof cap === 'number' ? { paidWeeklyCapUsd: cap } : {}), chain }));
  return { dir, evals, env, judges, log, sessionsFile, judgments: join(evals, 'judgments', 'stalls.jsonl') };
}
async function run(e, argv, over = {}) {
  let out = '';
  let err = '';
  const code = await main(argv, { ...over, env: e.env, judgesDir: e.judges, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, platform: 'linux' });
  return { code, out, err, lines: out.trim().split('\n') };
}
const calls = (e) => readJsonl(e.log).rows;
const lines = (e) => readJsonl(e.judgments).rows;

test('pass and fail are recorded once per prompt hash', async () => {
  const e = fixture();
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 2: ambient 2; errors 0; left 0; empty 0; gone 0');
  const rows = lines(e);
  assert.deepEqual(rows.map((x) => [x.sessionId, x.result]), [['s1', 'pass'], ['s2', 'fail']]);
  const hash = loadJudgePrompt(join(e.judges, 'stalls.md')).hash;
  for (const x of rows) {
    assert.equal(x.category, 'stalls');
    assert.equal(x.promptHash, hash);
    assert.equal(x.model, MODEL);
    assert.equal(x.auth, 'ambient');
    assert.match(x.at, /^\d{4}-\d{2}-\d{2}T/);
  }
  const r2 = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r2.code, 0, r2.err);
  assert.equal(r2.lines.at(-1), 'judged 0: none; errors 0; left 0; empty 0; gone 0');
  assert.equal(lines(e).length, 2);
  assert.equal(calls(e).length, 2);
  // a changed prompt is a new hash: judged again
  writeFileSync(join(e.judges, 'stalls.md'), `---\nmodel: ${MODEL}\n---\nAnother wording.\n`);
  await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(lines(e).length, 4);
});

test('a judgment row holds the usage and dollars of its call; an excluded row has neither', async () => {
  const e = fixture({ exclude: ['/home/x/Client'], projects: { s1: '/home/x/Client/app', s2: '/home/x/proj' } });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile], { spawn: spawnReturning(resultJson({ usage: REPLY_USAGE, total_cost_usd: 0.25 })) });
  assert.equal(r.code, 0, r.err);
  const [a, b] = lines(e);
  assert.equal(a.reason, 'excluded');
  assert.equal(Object.hasOwn(a, 'usage'), false);
  assert.equal(Object.hasOwn(a, 'usd'), false);
  assert.deepEqual([b.sessionId, b.usage, b.usd], ['s2', COUNTS, 0.25]);
});

test('unknown is stored as undecided with reason unknown', async () => {
  const e = fixture({ sessions: ['s1'], mode: 'unknown' });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  const [line] = lines(e);
  assert.equal(line.result, 'undecided');
  assert.equal(line.reason, 'unknown');
});

test('the taxonomy is read from <evals>/taxonomy.json, not from the config dir', async () => {
  const e = fixture();
  // a decoy under the temp HOME's config dir that would make the category a code check if it were read
  const decoyDir = join(e.env.HOME, '.config', 'triqual');
  mkdirSync(decoyDir, { recursive: true });
  writeFileSync(join(decoyDir, 'taxonomy.json'), JSON.stringify({
    judgeExclude: [],
    categories: [{ id: 'stalls', name: 'Stalls', definition: 'd', examples: ['a', 'b', 'c'], check: 'code' }],
  }));
  assert.ok(!('TRIQUAL_TAXONOMY_FILE' in e.env));
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 2: ambient 2; errors 0; left 0; empty 0; gone 0');
});

test('the judge runs in an empty directory under the evals dir with the lean flags', async () => {
  const e = fixture();
  await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  const c = calls(e)[0];
  assert.equal(realpathSync(c.cwd), realpathSync(join(e.evals, 'judge-cwd')));
  assert.ok(c.argv.includes('--strict-mcp-config'));
  assert.equal(c.argv[c.argv.indexOf('--setting-sources') + 1], 'project');
  assert.equal(c.argv[c.argv.indexOf('--tools') + 1], '');
});

test('a session under a judgeExclude pattern is never passed to a judge', async () => {
  const e = fixture({ exclude: ['/home/x/Client'], projects: { s1: '/home/x/Client/app', s2: '/home/x/proj' } });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(calls(e).length, 1, 'only the non-excluded session was spawned');
  assert.ok(!calls(e)[0].stdin.includes('task of s1'));
  const [a, b] = lines(e);
  assert.equal(a.sessionId, 's1');
  assert.equal(a.result, 'undecided');
  assert.equal(a.reason, 'excluded');
  assert.equal(Object.hasOwn(a, 'auth'), false);
  assert.equal(b.sessionId, 's2');
  assert.equal(r.lines.at(-1), 'judged 1: ambient 1; errors 0; left 0; empty 0; gone 0');
});

test('an unknown project counts as excluded when a pattern is set; a session missing from the store is not spawned, gets no line and is an error', async () => {
  const e = fixture({ exclude: ['/home/x/Client'], sessions: ['s1'], projects: { s1: '' } });
  writeFileSync(e.sessionsFile, `${JSON.stringify({ sessionId: 's1' })}\n${JSON.stringify({ sessionId: 'ghost' })}\n`);
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(calls(e).length, 0);
  assert.deepEqual(lines(e).map((x) => [x.sessionId, x.reason]), [['s1', 'excluded']]);
  assert.match(r.err, /ghost: not in the sessions store/);
  assert.equal(r.code, 1);
});

test('a session with neither transcript nor kept render is gone', async () => {
  const e = fixture({ sessions: ['s1'] });
  const file = join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl');
  rmSync(file);
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(calls(e).length, 0);
  assert.match(r.out, /judged 0: none; errors 0; left 0; empty 0; gone 1\n$/);
  assert.deepEqual(lines(e), [], 'no verdict line');
  assert.equal(r.err, '');
});

test('a kept verdict stays when its transcript is deleted: the session is not counted as gone', async () => {
  const e = fixture({ sessions: ['s1'] });
  await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  const before = readFileSync(e.judgments, 'utf8');
  rmSync(join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl'));
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 0; left 0; empty 0; gone 0');
  assert.equal(readFileSync(e.judgments, 'utf8'), before);
});

test('a readable transcript with no text is skipped: no spawn, no line, not an error, not left, exit 0, counted in empty', async () => {
  const e = fixture({ sessions: ['s1', 's2', 's3'] });
  const dir = join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj');
  writeFileSync(join(dir, 's2.jsonl'), '');
  writeTranscript(join(dir, 's3.jsonl'), [JSON.stringify({ type: 'summary', summary: 'no turns' })]);
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(calls(e).length, 1, 'only the session with text was spawned');
  assert.deepEqual(lines(e).map((x) => x.sessionId), ['s1']);
  assert.equal(r.lines.at(-1), 'judged 1: ambient 1; errors 0; left 0; empty 2; gone 0');
  assert.ok(!/s2|s3/.test(r.err), r.err);
  // alone, the only session: exit 0, nothing judged
  const o = fixture({ sessions: ['s1'] });
  writeFileSync(join(o.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl'), '');
  const only = await run(o, ['--category', 'stalls', '--sessions', o.sessionsFile]);
  assert.equal(only.code, 0, only.err);
  assert.equal(calls(o).length, 0);
  assert.equal(only.lines.at(-1), 'judged 0: none; errors 0; left 0; empty 1; gone 0');
});

test('a session whose transcript was deleted but whose render is kept is judged from the kept text', async () => {
  const e = fixture({ sessions: ['s1'] });
  const file = join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl');
  // the fixture transcript was just written: a clock two hours on makes it quiet
  keepRenders({ evals: e.evals, sessions: [{ sessionId: 's1', file, excluded: false }], now: () => Date.now() + 2 * 60 * 60 * 1000 });
  rmSync(file);
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 1: ambient 1; errors 0; left 0; empty 0; gone 0');
  assert.equal(calls(e).length, 1);
  assert.ok(calls(e)[0].stdin.includes('task of s1'), 'the judge received the kept text');
  assert.deepEqual(lines(e).map((x) => [x.sessionId, x.result]), [['s1', 'pass']]);
  assert.equal(existsSync(join(e.evals, 'review', 'renders', 's1.txt')), true, 'the render is still there');
});

test('judging never writes a render', async () => {
  const e = fixture({ sessions: ['s1'] });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(join(e.evals, 'review', 'renders')), false);
});

test('judgeSession judges the text it is handed, whatever the file holds', async () => {
  const calls2 = [];
  const out = await judgeSession({ ...base(), session: '/nonexistent/transcript.jsonl', render: 'USER: handed text', spawn: spawnReturning(resultJson(), { calls: calls2 }) });
  assert.equal(out.result, 'pass');
  assert.ok(calls2[0].opts.input.includes('handed text'));
});

test('with the default empty judgeExclude the same session is judged', async () => {
  const e = fixture({ projects: { s1: '/home/x/Client/app' } });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(calls(e).length, 2);
  assert.equal(lines(e).filter((x) => x.reason === 'excluded').length, 0);
});

test('each kind of fixture secret is absent from the judge stdin and [redacted] is present', async () => {
  const e = fixture({ sessions: ['s1'] });
  const all = Object.values(SECRETS).join('\n');
  writeTranscript(join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl'), [turn('user', `here:\n${all}\nend`), turn('assistant', textBlock('ok'))]);
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  const stdin = calls(e)[0].stdin;
  for (const [kind, tail] of Object.entries(TAILS)) assert.ok(!stdin.includes(tail), `${kind} reached the judge`);
  assert.ok(stdin.includes('[redacted]'));
  // and nowhere in the CLI output or the judgment lines
  const everything = r.out + r.err + readFileSync(e.judgments, 'utf8');
  for (const [kind, tail] of Object.entries(TAILS)) assert.ok(!everything.includes(tail), `${kind} leaked`);
});

test('unparseable judge output writes no line (an error); a result with no structured output is undecided', async () => {
  const e = fixture({ sessions: ['s1'], mode: 'garbage' });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 1);
  assert.equal(lines(e).length, 0);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 1; left 1; empty 0; gone 0');
  const e2 = fixture({ sessions: ['s1'], mode: 'nostruct' });
  const r2 = await run(e2, ['--category', 'stalls', '--sessions', e2.sessionsFile]);
  assert.equal(r2.code, 0, r2.err);
  assert.equal(lines(e2)[0].result, 'undecided');
});

test('a limit result moves to the next entry: every session is judged on the second entry and no line is written for the limited attempt', async () => {
  const first = J('first-', 'fixture-', 'value');
  const second = J('second-', 'fixture-', 'value');
  const e = fixture({ chain: [{ name: 'one', env: { CLAUDE_CODE_OAUTH_TOKEN: first } }, { name: 'two', env: { CLAUDE_CODE_OAUTH_TOKEN: second } }], mode: 'limit-first' });
  e.env.FAKE_FIRST = first;
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 2: two 2; errors 0; left 0; empty 0; gone 0');
  assert.deepEqual(lines(e).map((x) => x.auth), ['two', 'two']);
  assert.deepEqual(calls(e).map((c) => c.oauth), [first, second, second], 'the first entry was tried once, then never again');
  const everything = r.out + r.err + readFileSync(e.judgments, 'utf8');
  assert.ok(!everything.includes(first) && !everything.includes(second));
});

test('every entry limited: exit 1, no line, stderr names the entries and no secret', async () => {
  const first = J('first-', 'fixture-', 'value');
  const second = J('second-', 'fixture-', 'value');
  const e = fixture({ chain: [{ name: 'one', env: { CLAUDE_CODE_OAUTH_TOKEN: first } }, { name: 'two', env: { ANTHROPIC_API_KEY: second }, paid: false }], mode: 'limit-all' });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 1);
  assert.equal(lines(e).length, 0);
  assert.match(r.err, /one/);
  assert.match(r.err, /two/);
  assert.ok(!(r.out + r.err).includes(first) && !(r.out + r.err).includes(second));
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 0; left 2; empty 0; gone 0');
});

test('an API error result writes no line and exits 1; a later run judges the session', async () => {
  const e = fixture({ sessions: ['s1'], mode: 'error' });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 1);
  assert.equal(lines(e).length, 0);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 1; left 1; empty 0; gone 0');
  delete e.env.FAKE_MODE;
  const r2 = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r2.code, 0, r2.err);
  assert.equal(lines(e).length, 1);
});

test('a warning on stderr does not break parsing', async () => {
  const e = fixture({ sessions: ['s1'] });
  e.env.FAKE_WARN = 'x';
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(lines(e)[0].result, 'pass');
});

test('the sessions file may hold one id per line', async () => {
  const e = fixture();
  writeFileSync(e.sessionsFile, 's1\n\ns2\ns1\n');
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 0, r.err);
  assert.equal(lines(e).length, 2);
});

test('a code category and an unknown category exit 2; missing flags exit 2; --help prints usage', async () => {
  const e = fixture();
  let r = await run(e, ['--category', 'loops', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 2);
  assert.equal(calls(e).length, 0);
  r = await run(e, ['--category', 'nope', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 2);
  r = await run(e, ['--category', 'stalls']);
  assert.equal(r.code, 2);
  r = await run(e, ['--bogus']);
  assert.equal(r.code, 2);
  r = await run(e, ['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /usage/);
});

test('an unreadable credential file stops the run, naming the entry and the variable, no value', async () => {
  const e = fixture({ chain: [{ name: 'one', env: { ANTHROPIC_API_KEY: { file: '/nonexistent-dir/none' } }, paid: false }] });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(r.code, 1);
  assert.match(r.err, /one/);
  assert.match(r.err, /ANTHROPIC_API_KEY/);
  assert.equal(lines(e).length, 0);
});

test('--help says that --paid is a batch on a cleared API-key entry', async () => {
  const e = fixture();
  const help = await run(e, ['--paid', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /triqual eval judge --category <id> --sessions <file> \[--paid\]/);
  assert.match(help.out, /Message Batches/);
  assert.doesNotMatch(help.out, /refused/);
});

// ---- --paid: the judge as a batch on a cleared API-key entry ----

const KEY = 'key-fixture-value';
const PAID = [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }];
const BATCH = 'msgbatch_fixture_0001';
const BATCH_COUNTS = { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 };
const SCHEMA_OBJECT = { type: 'object', properties: { critique: { type: 'string' }, result: { type: 'string', enum: ['pass', 'fail', 'unknown'] } }, required: ['critique', 'result'], additionalProperties: false };
const PASS = JSON.stringify({ critique: 'fine', result: 'pass' });
const ANSWER = (text, stop = 'end_turn') => ({ type: 'succeeded', message: { stop_reason: stop, content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } } });
const json = (status, body) => new Response(JSON.stringify(body), { status });
// A clock that sleep moves: a pending wait ends after waitMs of it, with no real minute.
const clockAt = () => {
  let t = Date.parse('2026-12-30T12:00:00Z');
  return { now: () => new Date(t), sleep: async (ms) => { t += ms; } };
};
// A fake Message Batches API: the create records its requests (after onCreate runs); a read reports 'ended' when ended() says
// so; each request's result line is answer(request).
function batchApi({ answer = () => ANSWER(PASS), ended = () => true, onCreate = () => {} } = {}) {
  const calls = [];
  const posts = [];
  let requests = [];
  const fetch = async (url, init = {}) => {
    calls.push(init.method ?? 'GET');
    if (init.method === 'POST') {
      requests = JSON.parse(init.body).requests;
      posts.push(requests);
      onCreate(requests);
      return json(200, { id: BATCH, type: 'message_batch', processing_status: 'in_progress', request_counts: BATCH_COUNTS });
    }
    if (url.endsWith('/results')) return new Response(requests.map((r) => JSON.stringify({ custom_id: r.custom_id, result: answer(r) })).join('\n'), { status: 200 });
    return json(200, { id: BATCH, type: 'message_batch', processing_status: ended() ? 'ended' : 'in_progress', request_counts: BATCH_COUNTS });
  };
  return { fetch, calls, posts };
}
const timed = (api) => ({ fetch: api.fetch, ...clockAt() });
// A fixture whose auth file holds `chain` and, unless cap is null, a weekly cap of 1 USD.
function paidFixture({ sessions = ['s1'], chain = PAID, cap = 1 } = {}) {
  return fixture({ sessions, chain, cap: cap ?? undefined });
}
const paid = (e, over) => run(e, ['--category', 'stalls', '--sessions', e.sessionsFile, '--paid'], over);

test('--paid with an uncleared paid entry: no request, no spawn, exit 1, the clearance text with the auth file path', async () => {
  const e = paidFixture({ chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true }] });
  const api = batchApi();
  const spawned = [];
  const r = await paid(e, { ...timed(api), spawn: async (...a) => { spawned.push(a); return { code: 0, stdout: '', stderr: '' }; } });
  assert.equal(r.code, 1, r.err);
  assert.equal(api.calls.length, 0);
  assert.equal(spawned.length, 0);
  assert.ok(r.err.includes(`no paid entry is cleared for session text: set "sessions": true on it in ${e.env.TRIQUAL_EVAL_AUTH_FILE} once the destination is approved`), r.err);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 0; left 1; empty 0; gone 0');
});

test('--paid on a cleared entry sends one batch: the U6 params, and the content the CLI path sends on stdin', async () => {
  const e = paidFixture();
  const api = batchApi();
  const r = await paid(e, timed(api));
  assert.equal(r.code, 0, r.err);
  assert.equal(api.posts.length, 1);
  const [req] = api.posts[0];
  assert.deepEqual(req.params, { model: MODEL, max_tokens: 8000, output_config: { format: { type: 'json_schema', schema: SCHEMA_OBJECT } }, messages: [{ role: 'user', content: req.params.messages[0].content }] });
  const cli = fixture({ sessions: ['s1'] });
  const seen = [];
  await run(cli, ['--category', 'stalls', '--sessions', cli.sessionsFile], { spawn: async (bin, args, { input }) => { seen.push(input); return { code: 0, stdout: JSON.stringify({ structured_output: { critique: 'fine', result: 'pass' } }), stderr: '' }; } });
  assert.equal(req.params.messages[0].content, seen[0]);
});

test('a pass answer writes one row: the hash of the submitted prompt, the model, the entry, usage, usd and the batch id', async () => {
  const e = paidFixture();
  const r = await paid(e, timed(batchApi()));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lines.at(-1), 'judged 1: key 1; errors 0; left 0; empty 0; gone 0');
  const [row] = lines(e);
  assert.equal(row.sessionId, 's1');
  assert.equal(row.result, 'pass');
  assert.equal(row.promptHash, loadJudgePrompt(join(e.judges, 'stalls.md')).hash);
  assert.equal(row.model, MODEL);
  assert.equal(row.auth, 'key');
  assert.deepEqual(row.usage, { input: 10, cacheWrite: 0, cacheRead: 0, output: 5 });
  assert.equal(typeof row.usd, 'number');
  assert.equal(row.batch, BATCH);
});

test('a job put back from batch/done and collected again writes no second row and submits nothing', async () => {
  const e = paidFixture();
  const api = batchApi();
  await paid(e, timed(api));
  const done = join(e.evals, 'batch', 'done');
  renameSync(join(done, readdirSync(done)[0]), join(e.evals, 'batch', 'judge-stalls.json'));
  const r = await paid(e, timed(api));
  assert.equal(r.code, 0, r.err);
  assert.equal(api.posts.length, 1);
  assert.equal(lines(e).length, 1);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 0; left 0; empty 0; gone 0');
});

test('an unknown answer and a text that does not parse are written undecided, with the reason', async () => {
  const e = paidFixture({ sessions: ['s1', 's2'] });
  const answer = (r) => (r.custom_id === 'u0' ? ANSWER(JSON.stringify({ critique: 'cut off', result: 'unknown' })) : ANSWER('not json at all'));
  const r = await paid(e, timed(batchApi({ answer })));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lines(e).map((x) => [x.sessionId, x.result, x.reason]), [['s1', 'undecided', 'unknown'], ['s2', 'undecided', 'no valid structured output']]);
});

test('a stop_reason other than end_turn writes no row, counts as an error and exits 1', async () => {
  const e = paidFixture();
  const r = await paid(e, timed(batchApi({ answer: () => ANSWER(PASS, 'refusal') })));
  assert.equal(r.code, 1, r.err);
  assert.deepEqual(lines(e), []);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 1; left 1; empty 0; gone 0');
});

test('a row that cannot be written: the job stays, the error names no request, and the next run writes the row with no second submit', { skip: process.getuid?.() === 0 }, async () => {
  const e = paidFixture();
  const api = batchApi();
  const job = join(e.evals, 'batch', 'judge-stalls.json');
  let blocked = true;
  // The judgments file turns read-only once the results are read, so the row write fails inside the batch's collect.
  const fetch = async (url, init) => {
    if (blocked && url.endsWith('/results')) chmodSync(e.judgments, 0o400);
    return api.fetch(url, init);
  };
  const first = await paid(e, { fetch, ...clockAt() });
  assert.equal(first.code, 1, first.err);
  assert.ok(first.err.includes('batch judge-stalls failed: EACCES'), first.err);
  assert.ok(!first.err.includes(KEY), first.err);
  assert.ok(existsSync(job), 'the job stays for the next run');
  assert.deepEqual(lines(e), []);
  blocked = false;
  chmodSync(e.judgments, 0o600);
  const second = await paid(e, timed(api));
  assert.equal(second.code, 0, second.err);
  assert.equal(api.posts.length, 1, 'no second submit');
  assert.deepEqual(lines(e).map((x) => [x.sessionId, x.result, x.batch]), [['s1', 'pass', BATCH]]);
  assert.equal(second.lines.at(-1), 'judged 1: key 1; errors 0; left 0; empty 0; gone 0');
});

test('a prompt edited between submit and collect: the row keeps the hash the batch was submitted with', async () => {
  const e = paidFixture();
  const old = loadJudgePrompt(join(e.judges, 'stalls.md')).hash;
  const state = { ended: false };
  const api = batchApi({ ended: () => state.ended });
  const first = await paid(e, { fetch: api.fetch, ...clockAt() });
  assert.equal(first.code, 1, first.err);
  writeFileSync(join(e.judges, 'stalls.md'), `---\nmodel: ${MODEL}\n---\nAnother wording.\n`);
  const fresh = loadJudgePrompt(join(e.judges, 'stalls.md')).hash;
  state.ended = true;
  const second = await paid(e, timed(api));
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(lines(e).map((x) => x.promptHash), [old, fresh]);
});

test('a transcript deleted between submit and collect: the row is still written', async () => {
  const e = paidFixture();
  const file = join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl');
  const r = await paid(e, timed(batchApi({ onCreate: () => rmSync(file) })));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lines(e).map((x) => [x.sessionId, x.result]), [['s1', 'pass']]);
});

test('a batch that has not ended: the pending line on stderr, its session left, exit 1; the next run collects and submits nothing', async () => {
  const e = paidFixture();
  const api = batchApi({ ended: () => false });
  const c = clockAt();
  const first = await paid(e, { fetch: api.fetch, ...c });
  assert.equal(first.code, 1);
  assert.ok(first.err.includes(`batch ${BATCH} pending: run the same command again to collect`), first.err);
  assert.equal(first.lines.at(-1), 'judged 0: none; errors 0; left 1; empty 0; gone 0');
  const second = await paid(e, { fetch: api.fetch, ...c });
  assert.equal(second.code, 1);
  assert.equal(api.posts.length, 1, 'no second submit');
});

test('without --paid a cleared paid entry behind a limited subscription entry sends no request', async () => {
  const subValue = 'sub-fixture-value';
  const sub = { name: 'sub', env: { CLAUDE_CODE_OAUTH_TOKEN: subValue } };
  const e = paidFixture({ chain: [sub, ...PAID] });
  const api = batchApi();
  const keys = [];
  const LIMITED = JSON.stringify({ type: 'result', is_error: true, result: "You've hit your 5-hour limit", api_error_status: 429, api_error: 'usage_limit_reached' });
  const r = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile], { ...timed(api), spawn: async (bin, args, { env }) => { keys.push(env.ANTHROPIC_API_KEY ?? null); return { code: 0, stdout: LIMITED, stderr: '' }; } });
  assert.equal(r.code, 1);
  assert.equal(api.calls.length, 0);
  assert.ok(keys.length > 0 && keys.every((k) => k === null));
  assert.equal(existsSync(join(e.evals, 'batch')), false);
});

test('--paid with no spend cap sends no request and exits 1 with the cap note', async () => {
  const e = paidFixture({ cap: null });
  const api = batchApi();
  const r = await paid(e, timed(api));
  assert.equal(r.code, 1, r.err);
  assert.equal(api.calls.length, 0);
  assert.ok(r.err.includes(`no spend cap: set "paidWeeklyCapUsd" in ${e.env.TRIQUAL_EVAL_AUTH_FILE}`), r.err);
});

test('the batch params name the effort only for a prompt that names one', async () => {
  const e = paidFixture();
  writeFileSync(join(e.judges, 'stalls.md'), `---\nmodel: ${MODEL}\neffort: medium\n---\nDecide whether the session shows the failure.\n`);
  const api = batchApi();
  await paid(e, timed(api));
  assert.deepEqual(api.posts[0][0].params.output_config, { format: { type: 'json_schema', schema: SCHEMA_OBJECT }, effort: 'medium' });
});

test('the batch content holds no listed name: the names are replaced as on the CLI path', async () => {
  const e = paidFixture();
  mkdirSync(join(e.evals, 'review'), { recursive: true });
  writeFileSync(join(e.evals, 'review', 'names.txt'), 'Zelmira Quintanar\n');
  writeTranscript(join(e.env.TRIQUAL_TRANSCRIPTS_DIR, '-home-x-proj', 's1.jsonl'), [turn('user', 'ask Zelmira Quintanar about it'), turn('assistant', textBlock('ok'))]);
  const api = batchApi();
  const r = await paid(e, timed(api));
  assert.equal(r.code, 0, r.err);
  assert.ok(!api.posts[0][0].params.messages[0].content.includes('Zelmira'));
});

// ---- --paid: exit code, errors asked again, error types ----

const ERRORED = { type: 'errored', error: { type: 'error', error: { type: 'overloaded_error', message: 'BODY-MARK' } } };

test('--paid exits 1 with a batch still pending although no listed session is left', async () => {
  const subValue = 'sub-fixture-value';
  const e = paidFixture({ chain: [{ name: 'sub', env: { CLAUDE_CODE_OAUTH_TOKEN: subValue } }, ...PAID] });
  const api = batchApi({ ended: () => false });
  const c = clockAt();
  await paid(e, { fetch: api.fetch, ...c });
  const sub = await run(e, ['--category', 'stalls', '--sessions', e.sessionsFile]);
  assert.equal(sub.code, 0, sub.err);
  const r = await paid(e, { fetch: api.fetch, ...c });
  assert.ok(r.err.includes(`batch ${BATCH} pending`), r.err);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 0; left 0; empty 0; gone 0');
  assert.equal(r.code, 1);
});

test('--paid exits 1 when the new batch stopped, although its row was written and no session is left', async () => {
  const e = paidFixture();
  mkdirSync(join(e.evals, 'batch'), { recursive: true });
  writeFileSync(join(e.evals, 'batch', 'done'), 'a file where the directory goes');
  const r = await paid(e, timed(batchApi()));
  assert.ok(r.err.includes('cannot move the job to batch/done'), r.err);
  assert.equal(r.lines.at(-1), 'judged 1: key 1; errors 0; left 0; empty 0; gone 0');
  assert.equal(r.code, 1);
});

// A first run that leaves its batch pending, then a second run (over `second`) that collects it, every answer the same failure.
async function collectAndAskAgain(e, failure, second = () => {}) {
  const state = { ended: false };
  const api = batchApi({ ended: () => state.ended, answer: () => failure });
  const c = clockAt();
  await paid(e, { fetch: api.fetch, ...c });
  state.ended = true;
  second();
  const r = await paid(e, { fetch: api.fetch, ...c });
  return { r, api };
}

test('a session that fails in the collected batch and again in the new one counts as one error', async () => {
  for (const [failure, type] of [[ANSWER(PASS, 'refusal'), 'unusable'], [ERRORED, 'overloaded_error']]) {
    const e = paidFixture();
    const { r, api } = await collectAndAskAgain(e, failure);
    assert.equal(api.posts.length, 2);
    assert.equal(r.lines.at(-1), 'judged 0: none; errors 1; left 1; empty 0; gone 0', type);
    // Both batches say their types, the collected one too; nothing of an error body is printed.
    assert.equal(r.err.split(`triqual eval judge: batch errors: ${type} 1\n`).length - 1, 2, r.err);
    assert.ok(!r.err.includes('BODY-MARK'), r.err);
  }
});

test('a collected failure whose session is not in this call stays counted', async () => {
  const e = paidFixture({ sessions: ['s1', 's2'] });
  const { r } = await collectAndAskAgain(e, ERRORED, () => writeFileSync(e.sessionsFile, 's2\n'));
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 2; left 1; empty 0; gone 0');
  assert.ok(r.err.includes('triqual eval judge: batch errors: overloaded_error 2\n'), r.err);
});

test('a collected failure stays counted when the run stops before it sends the session again', async () => {
  const e = paidFixture();
  const { r, api } = await collectAndAskAgain(e, ERRORED, () => writeFileSync(e.env.TRIQUAL_EVAL_AUTH_FILE, JSON.stringify({ chain: PAID })));
  assert.equal(api.posts.length, 1);
  assert.equal(r.lines.at(-1), 'judged 0: none; errors 1; left 1; empty 0; gone 0');
});

test('the batch error line names each type with its count, and a batch with no error prints none', async () => {
  const e = paidFixture({ sessions: ['s1', 's2', 's3'] });
  const answers = [ERRORED, ANSWER(PASS, 'max_tokens'), ERRORED];
  const r = await paid(e, timed(batchApi({ answer: (req) => answers[Number(req.custom_id.slice(1))] })));
  assert.ok(r.err.includes('triqual eval judge: batch errors: overloaded_error 2, unusable 1\n'), r.err);
  const clean = await paid(paidFixture(), timed(batchApi()));
  assert.equal(clean.err, '');
});

test('the dispatcher lists judge', async () => {
  const { main: dispatch } = await import('../cli/eval.mjs');
  let out = '';
  assert.equal(await dispatch([], { stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } }), 0);
  assert.match(out, /^ {2}judge /m);
  rmSync(tmp(), { recursive: true, force: true });
});

test('renderForJudge replaces personal data before the cap: an address, a phone-like number and a listed name', () => {
  const dir = tmp();
  const f = join(dir, 's.jsonl');
  const filler = 'x'.repeat(RENDER_CAP);
  writeTranscript(f, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: `mail invented.person@example.not-a-mailbox.dev, ring 011 5555-0100, ask Zelmira Quintanar ${filler} Zelmira agreed` } }),
  ]);
  const plain = renderForJudge(f);
  assert.equal(plain.length, RENDER_CAP);
  assert.match(plain, /^USER: mail [a-z]+\.[a-z]+\d\d@example\.(?:com|org|net), ring \d{3} \d{4}-\d{4}, ask Zelmira Quintanar x+ Zelmira agreed$/);
  const named = renderForJudge(f, ['Zelmira Quintanar']);
  assert.match(named, /, ask ([A-Z][a-z]+) [A-Z][a-z]+ x+ \1 agreed$/, 'the word past the cut is replaced too: the names are replaced before the cap');
  assert.ok(!/zelmira|quintanar/i.test(named));
  rmSync(dir, { recursive: true, force: true });
});

test('renderForJudge redacts before it replaces personal data: the host of a connection string stays as it was', () => {
  const dir = tmp();
  const f = join(dir, 's.jsonl');
  // The connection string of the fixtures above at a host that is not a reserved one: replaced first, it would get a made-up host.
  writeTranscript(f, [turn('user', `use ${SECRETS.urlAuth.replace('db.example.test', 'example.not-a-mailbox.dev')} now`)]);
  const out = renderForJudge(f);
  assert.ok(out.endsWith('@example.not-a-mailbox.dev:5432/app now'), out);
  assert.ok(out.includes('[redacted]') && !out.includes(TAILS.urlAuth), out);
  rmSync(dir, { recursive: true, force: true });
});

test('the notes command of the improving-evals skill redacts a credential in a note, before it replaces personal data', () => {
  const line = readFileSync(new URL('../skills/improving-evals/SKILL.md', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('node -e '));
  assert.ok(line, 'the skill gives a one-line node command');
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'review'), { recursive: true });
    // A session of the cost stratum is always in the train split.
    writeFileSync(join(dir, 'review', 'sample.jsonl'), `${JSON.stringify({ sessionId: 'invented-cost-1', stratum: 'cost' })}\n`);
    // The connection string of the fixtures above as it is (at a reserved host, which the replacement leaves alone), then at a
    // host that is not a reserved one: replaced first, that one would get a made-up host.
    const notes = [`the judge took ${SECRETS.urlAuth} as proof`, `it used ${SECRETS.urlAuth.replace('db.example.test', 'example.not-a-mailbox.dev')} twice`];
    writeFileSync(join(dir, 'rulings.jsonl'), notes.map((misleading) => `${JSON.stringify({ sessionId: 'invented-cost-1', category: 'cat-a', misleading })}\n`).join(''));
    const run = spawnSync(line.replace(/<id>/g, 'cat-a'), { shell: true, cwd: new URL('../../../', import.meta.url), encoding: 'utf8', env: { ...process.env, TRIQUAL_EVALS_DIR: dir } });
    assert.equal(run.status, 0, run.stderr);
    const [first, second, ...rest] = run.stdout.trimEnd().split('\n');
    assert.deepEqual(rest, []);
    assert.ok(first.includes('[redacted]') && !first.includes(TAILS.urlAuth) && first.endsWith(' as proof'), first);
    assert.ok(second.includes('[redacted]') && !second.includes(TAILS.urlAuth), second);
    assert.ok(second.endsWith('@example.not-a-mailbox.dev:5432/app twice'), second);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('redactSecrets stays linear on adversarial input', () => {
  const start = Date.now();
  for (const s of ['a.'.repeat(100_000), 'TOKEN'.repeat(30_000), 'a:'.concat('//b:').repeat(30_000), `${J('TO', 'KEN=')}${'x'.repeat(100_000)}`]) redactSecrets(s);
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});
