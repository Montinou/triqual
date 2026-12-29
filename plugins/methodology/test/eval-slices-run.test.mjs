// Tests for `triqual eval slices run` (cli/eval-slices-run.mjs). Everything is synthetic and in a temp directory: a template,
// cases with transcripts, an arms file, a credential chain file and an injected fetch; no real home, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMIT_NOTE, PAID_NOTE } from '../cli/lib/eval-auth.mjs';
import { priceUsage } from '../cli/lib/eval-slices-budget.mjs';
import { upperBoundUsd } from '../cli/lib/eval-spend.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';
import { main, SUMMARY } from '../cli/eval-slices-run.mjs';

const ROLE = 'tdd-implementer';
const SENTINEL = 'SENTINEL-TEXT-4b7e21';
// Fixture secrets are built at run time so no secret-looking literal sits in the source.
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');
const KEY_B = ['fixture', 'api', 'key', 'bbbbbbbbbb'].join('-');
const OAUTH = ['fixture', 'oauth', 'token', '9876543210'].join('-');
const V = '2.1.100';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const TEMPLATE = (ccVersion = V) => ({
  v: 1, ccVersion, role: ROLE, system: 'You are the role.', tools: [{ name: 'Write', input_schema: { type: 'object' } }], capturedAt: '2026-11-01T00:00:00Z',
});
const ARMS = { control: { model: 'claude-sonnet-4-6', effort: 'high' }, fast: { model: 'claude-haiku-4-5', effort: 'low' } };
const USAGE = { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 200, cache_read_input_tokens: 300 };

const ok = (over = {}) => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'x', stop_reason: 'tool_use', usage: USAGE,
    content: [{ type: 'thinking', thinking: 'hmm', signature: 's' }, { type: 'text', text: 'writing' }, { type: 'tool_use', id: 'tu1', name: 'Write', input: { file_path: '/w/test/a.test.mjs' } }],
    ...over,
  }),
});
const limited = () => ({
  status: 429,
  headers: { get: () => null },
  text: async () => JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: "You've hit your limit" } }),
});

// A subagent transcript whose decision turn is line 3 (cutIndex 3): user, assistant, user, then the decision.
function transcript(dir, agentId, { cwd = '/w' } = {}) {
  const file = join(dir, `agent-${agentId}.jsonl`);
  const rec = (o) => JSON.stringify({ cwd, version: V, timestamp: '2026-11-20T10:00:00Z', ...o });
  writeFileSync(file, [
    rec({ type: 'user', message: { role: 'user', content: `implement the task ${SENTINEL}` } }),
    rec({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'plan' }] } }),
    rec({ type: 'user', message: { role: 'user', content: 'go on' } }),
    rec({ type: 'assistant', message: { id: 'm2', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'decision' }] } }),
  ].join('\n') + '\n');
  return file;
}

// A temp evals dir with a template, two cases (test-write, claim-done), an arms file and a chain of one key and one OAuth entry.
function setup({ chain, arms = ARMS, cap = 1000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slices-run-'));
  const evals = join(root, 'evals');
  const slices = join(evals, 'slices');
  const trDir = join(root, 'tr');
  mkdirSync(join(slices, 'templates', V), { recursive: true });
  mkdirSync(join(slices, 'cases'), { recursive: true });
  mkdirSync(trDir);
  writeFileSync(join(slices, 'templates', V, `${ROLE}.json`), JSON.stringify(TEMPLATE()));
  const armsFile = join(root, 'arms.json');
  writeFileSync(armsFile, JSON.stringify(arms));
  const authFile = join(root, 'auth.json');
  writeFileSync(authFile, JSON.stringify({
    ...(cap === null ? {} : { paidWeeklyCapUsd: cap }),
    chain: chain ?? [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }, { name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: OAUTH } }],
  }));
  const env = { TRIQUAL_EVALS_DIR: evals, TRIQUAL_EVAL_AUTH_FILE: authFile, HOME: root };
  const addCase = (agentId, kind, over = {}) => {
    const sliceId = `${agentId}-${kind}`;
    const file = over.transcript === undefined ? transcript(trDir, agentId) : over.transcript;
    const c = { v: 1, sliceId, role: ROLE, kind, transcript: file, cutIndex: 3, ccVersion: V, original: { model: 'claude-sonnet-4-6', effort: 'high' }, originalTurn: { tool: null, target: 'none', verdict: null }, ...over };
    writeFileSync(join(slices, 'cases', `${sliceId}.json`), JSON.stringify(c));
    return sliceId;
  };
  addCase('aaa1', 'test-write');
  addCase('bbb2', 'claim-done');
  const results = join(slices, 'results.jsonl');

  async function run(argv, { fetch, now = () => NOW } = {}) {
    const calls = [];
    const doFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      return (fetch ?? (() => ok()))(url, init, body, calls.length);
    };
    let out = '';
    let err = '';
    const code = await main(argv, {
      env, home: root, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, fetch: doFetch, sleep: async () => {}, now,
    });
    return { code, out, err, calls, lastLine: out.trim().split('\n').at(-1) };
  }
  const base = ['--role', ROLE, '--arms', armsFile, '--k', '1', '--paid'];
  return { root, evals, slices, env, results, run, base, addCase, trDir, armsFile, authFile };
}

test('SUMMARY is a one-line description', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('a run sends the template, prefix, effort and cache breakpoint with the key entry only, and records result rows', async () => {
  const s = setup();
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 6); // 2 slices x (control, control-b, fast) x k 1
  const efforts = r.calls.map((c) => `${c.body.model}|${c.body.output_config.effort}`).sort();
  assert.deepEqual(efforts, [
    'claude-haiku-4-5|low', 'claude-haiku-4-5|low',
    'claude-sonnet-4-6|high', 'claude-sonnet-4-6|high', 'claude-sonnet-4-6|high', 'claude-sonnet-4-6|high',
  ]);
  for (const c of r.calls) {
    assert.deepEqual(c.body.tools, TEMPLATE().tools);
    assert.ok(c.body.system.startsWith('You are the role.'));
    assert.ok(c.body.system.includes('Working directory: /w'));
    assert.equal(c.body.messages.at(-1).role, 'user');
    assert.deepEqual(c.body.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' });
    assert.equal(c.headers['x-api-key'], KEY);
    assert.equal(c.headers.authorization, undefined);
    assert.ok(!JSON.stringify(c).includes(OAUTH));
  }
  assert.match(r.out, /^skipped oauth 1$/m);
  assert.match(r.lastLine, /^run tdd-implementer: units 6, done 6, recorded 0, errors 0; usd [\d.]+ of 50$/);
  const { rows } = readJsonl(s.results);
  assert.equal(rows.length, 6);
  const expectedUsd = priceUsage(USAGE, 'claude-sonnet-4-6');
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ['sliceId', 'arm', 'sample', 'action', 'usage', 'usd', 'at']);
    assert.equal(row.sample, 1);
    assert.deepEqual(row.usage, USAGE);
    assert.deepEqual(row.action.map((b) => b.type), ['text', 'tool_use']);
    assert.equal(row.at, NOW.toISOString());
    if (row.arm !== 'fast') assert.equal(row.usd, expectedUsd);
  }
  assert.deepEqual([...new Set(rows.map((x) => x.arm))].sort(), ['control', 'control-b', 'fast']);
  assert.equal(statSync(s.results).mode & 0o777, 0o600);
  assert.ok(!r.out.includes(SENTINEL) && !r.err.includes(SENTINEL));
  assert.ok(!r.out.includes(KEY) && !r.err.includes(KEY));
});

test('a rerun makes no request: every unit is recorded', async () => {
  const s = setup();
  assert.equal((await s.run(s.base)).code, 0);
  const again = await s.run(s.base);
  assert.equal(again.code, 0, again.err);
  assert.equal(again.calls.length, 0);
  assert.match(again.lastLine, /units 6, done 0, recorded 6, errors 0/);
  assert.equal(readJsonl(s.results).rows.length, 6);
});

test('every run prints what the sampled units already cost: recorded usd, dry-run included; --budget bounds the invocation only', async () => {
  const s = setup();
  const first = await s.run(s.base);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^recorded usd 0$/m);
  const spent = readJsonl(s.results).rows.reduce((t, r) => t + r.usd, 0);
  assert.ok(spent > 0);
  const text = String(Number(spent.toFixed(4)));
  const again = await s.run(s.base);
  assert.match(again.out, new RegExp(`^recorded usd ${text.replace('.', '\\.')}$`, 'm'));
  const dry = await s.run(s.base.filter((a) => a !== '--paid').concat('--dry-run'));
  assert.match(dry.out, new RegExp(`^recorded usd ${text.replace('.', '\\.')}$`, 'm'));
  // Only the sampled units count: rows of a slice outside the sample are not summed.
  const one = await s.run([...s.base.filter((a) => a !== '--paid'), '--per-kind', '1', '--dry-run', '--seed', '1']);
  assert.match(one.out, /^recorded usd [\d.]+$/m);
  assert.ok(Number(/^recorded usd ([\d.]+)$/m.exec(one.out)[1]) <= Number(text));
  // The usage text says what --budget bounds.
  const help = await s.run(['--help']);
  assert.match(help.out, /--budget bounds this invocation only/);
});

test('a torn last line of results.jsonl: that unit runs again and its row starts on a fresh line', async () => {
  const s = setup();
  assert.equal((await s.run(s.base)).code, 0);
  const text = readFileSync(s.results, 'utf8');
  const lines = text.trimEnd().split('\n');
  const torn = lines.at(-1);
  writeFileSync(s.results, `${lines.slice(0, -1).join('\n')}\n${torn.slice(0, Math.floor(torn.length / 2))}`);
  assert.equal(readJsonl(s.results).skipped, 1);
  const again = await s.run(s.base);
  assert.equal(again.code, 0, again.err);
  assert.equal(again.calls.length, 1);
  assert.match(again.lastLine, /units 6, done 1, recorded 5, errors 0/);
  const after = readFileSync(s.results, 'utf8').split('\n').filter((l) => l !== '');
  assert.equal(after.length, 7); // five whole rows, the torn fragment on its own line, the new row
  assert.throws(() => JSON.parse(after[5]));
  const last = JSON.parse(after[6]);
  assert.equal(`${last.sliceId}|${last.arm}|${last.sample}`, `${JSON.parse(torn).sliceId}|${JSON.parse(torn).arm}|${JSON.parse(torn).sample}`);
  assert.equal(readJsonl(s.results).rows.length, 6);
});

test('--dry-run makes no request, needs no --paid and prints the estimate', async () => {
  const s = setup();
  const r = await s.run(s.base.filter((a) => a !== '--paid').concat('--dry-run'));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /^test-write 1$/m);
  assert.match(r.out, /^claim-done 1$/m);
  assert.match(r.out, /^impl-after-red 0$/m);
  assert.match(r.out, /^calls 6$/m);
  assert.match(r.out, /^estimate run [\d.]+ USD, judge [\d.]+ USD, total [\d.]+ USD$/m);
  assert.ok(!existsSync(s.results));
});

test('without --paid nothing is requested', async () => {
  const s = setup();
  const r = await s.run(s.base.filter((a) => a !== '--paid'));
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(PAID_NOTE));
  assert.ok(!existsSync(s.results));
});

test('a chain with only OAuth entries has no usable entry', async () => {
  const s = setup({ chain: [{ name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: OAUTH } }] });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /skipped oauth 1/);
});

test('a budget below one call prices cuts the sample to nothing and starts nothing', async () => {
  const s = setup();
  const r = await s.run([...s.base, '--budget', '0.0000001']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /budget/);
  assert.match(r.lastLine, /units 0, done 0, recorded 0, errors 0/);
  assert.ok(!existsSync(s.results));
});

test('an estimate above the budget cuts --per-kind', async () => {
  const s = setup();
  rmCase(s, 'aaa1-test-write');
  rmCase(s, 'bbb2-claim-done');
  for (const id of ['c1', 'c2', 'c3', 'c4']) s.addCase(id, 'test-write');
  const full = await s.run([...s.base, '--per-kind', '4', '--dry-run']);
  assert.match(full.out, /^test-write 4$/m);
  const total = Number(/total ([\d.]+) USD/.exec(full.out)[1]);
  const cut = await s.run([...s.base, '--per-kind', '4', '--dry-run', '--budget', String(total * 0.6)]);
  assert.equal(cut.code, 0, cut.err);
  const n = Number(/^test-write (\d+)$/m.exec(cut.out)[1]);
  assert.ok(n >= 1 && n < 4, cut.out);
});

function rmCase(s, sliceId) {
  unlinkSync(join(s.slices, 'cases', `${sliceId}.json`));
}

test('the budget reached mid-run stops the run, exit 1, and the unit in flight is recorded', async () => {
  const s = setup();
  const huge = () => ok({ usage: { input_tokens: 10, output_tokens: 1_000_000 } }); // 15 USD at sonnet output prices
  const r = await s.run([...s.base, '--budget', '5', '--concurrency', '1'], { fetch: huge });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1);
  assert.equal(readJsonl(s.results).rows.length, 1);
  assert.match(r.err, /budget/);
  assert.match(r.lastLine, /units 6, done 1, recorded 0, errors 0; usd 15 of 5$/);
});

test('a rerun without --seed completes the partial slices before any new slice', async () => {
  const huge = () => ok({ usage: { input_tokens: 10, output_tokens: 1_000_000 } }); // 15 USD: stops the run after one unit
  const at = (sec) => () => new Date(Date.parse('2026-12-10T12:00:00.000Z') + sec * 1000);
  // Several clocks, so that a rerun sampling by its own epoch-second seed would miss the partial slice in at least one of them.
  for (let i = 1; i <= 6; i += 1) {
    const s = setup();
    rmCase(s, 'aaa1-test-write');
    rmCase(s, 'bbb2-claim-done');
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id) => s.addCase(id, 'test-write'));
    const first = await s.run([...s.base, '--per-kind', '2', '--budget', '5', '--concurrency', '1'], { fetch: huge, now: at(0) });
    assert.equal(first.code, 1);
    const [row] = readJsonl(s.results).rows;
    assert.ok(ids.includes(row.sliceId));
    const again = await s.run([...s.base, '--per-kind', '1', '--concurrency', '1'], { now: at(i * 7) });
    assert.equal(again.code, 0, again.err);
    const rows = readJsonl(s.results).rows;
    assert.equal(rows.length, 3, `clock ${i}: the partial slice is completed and no new slice is started`);
    assert.deepEqual([...new Set(rows.map((r) => r.sliceId))], [row.sliceId], `clock ${i}`);
    assert.equal(again.calls.length, 2, `clock ${i}`);
  }
});

test('every call answered with a usage limit: exit 1, no row written', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: limited });
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(LIMIT_NOTE));
  assert.ok(!existsSync(s.results) || readJsonl(s.results).rows.length === 0);
});

test('a limit moves to the next chain entry at once', async () => {
  const s = setup({ chain: [{ name: 'key-a', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }, { name: 'key-b', env: { ANTHROPIC_API_KEY: KEY_B }, paid: true, sessions: true }] });
  const r = await s.run(s.base, { fetch: (url, init) => (init.headers['x-api-key'] === KEY ? limited() : ok()) });
  assert.equal(r.code, 0, r.err);
  const first = r.calls.filter((c) => c.headers['x-api-key'] === KEY).length;
  assert.ok(first >= 1 && first <= 3, `entry a was tried ${first} times`); // at most the first wave of concurrency 3
  assert.equal(readJsonl(s.results).rows.length, 6);
});

test('cases recorded at another effort than control are counted settings; the others excluded by reason', async () => {
  const s = setup();
  s.addCase('ccc3', 'impl-after-red', { original: { model: 'claude-sonnet-4-6', effort: 'low' } });
  s.addCase('ddd4', 'impl-after-red', { ccVersion: '9.9.9' }); // no template for that version
  s.addCase('eee5', 'impl-after-red', { ccVersion: '8.8.8' });
  mkdirSync(join(s.slices, 'templates', '8.8.8'), { recursive: true });
  writeFileSync(join(s.slices, 'templates', '8.8.8', `${ROLE}.json`), JSON.stringify({ ...TEMPLATE('8.8.8'), v: 2 })); // not the contract shape
  s.addCase('fff6', 'impl-after-red', { transcript: join(s.trDir, 'agent-gone.jsonl') });
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  assert.match(r.lastLine, /units 6, done 6, recorded 0, errors 0; excluded settings 1, no-template 2, no-transcript 1; usd /);
});

test('--per-kind limits the sample and --seed is printed', async () => {
  const s = setup();
  s.addCase('ggg7', 'test-write');
  const r = await s.run([...s.base, '--per-kind', '1', '--seed', '7']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^seed 7$/m);
  assert.match(r.lastLine, /units 6,/);
});

test('without --seed the seed is the epoch second, printed', async () => {
  const s = setup();
  const r = await s.run([...s.base, '--dry-run']);
  assert.match(r.out, new RegExp(`^seed ${Math.floor(NOW.getTime() / 1000)}$`, 'm'));
});

test('an arm model without a price exits 2 and names only the model ids', async () => {
  const s = setup({ arms: { control: ARMS.control, odd: { model: 'claude-nothing-9', effort: 'low' } } });
  for (const extra of [[], ['--dry-run']]) {
    const r = await s.run([...s.base, ...extra]);
    assert.equal(r.code, 2);
    assert.equal(r.calls.length, 0);
    assert.ok(r.err.includes('claude-nothing-9'));
    assert.ok(!r.err.includes(KEY));
  }
});

test('a response without usage is still recorded, priced from the estimate', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: () => ok({ usage: undefined }) });
  assert.equal(r.code, 0, r.err);
  const { rows } = readJsonl(s.results);
  assert.equal(rows.length, 6);
  for (const row of rows) {
    assert.equal(row.usage, null);
    assert.ok(Number.isFinite(row.usd) && row.usd > 0);
  }
});

test('a failing request counts as an error and exits 1 without a row', async () => {
  const s = setup();
  const r = await s.run(s.base, { fetch: () => ({ status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }) }) });
  assert.equal(r.code, 1);
  assert.match(r.lastLine, /done 0, recorded 0, errors 6/);
  assert.ok(!existsSync(s.results) || readJsonl(s.results).rows.length === 0);
});

test('usage errors exit 2', async () => {
  const s = setup();
  const cases = [
    [],
    ['--role', 'nope', '--arms', s.armsFile],
    ['--role', ROLE],
    ['--role', ROLE, '--arms', join(s.root, 'missing.json')],
    [...s.base, '--k', '0'],
    [...s.base, '--per-kind', 'x'],
    [...s.base, '--budget', '-1'],
    [...s.base, '--concurrency', '0'],
    [...s.base, '--seed', '1.5'],
    [...s.base, '--bogus'],
  ];
  for (const argv of cases) {
    const r = await s.run(argv);
    assert.equal(r.code, 2, `${argv.join(' ')}: ${r.err}`);
    assert.equal(r.calls.length, 0);
  }
});

const PERSON = 'Zelmira Quintanar';
const SAMPLE_LINE = 'SAMPLE_TOKEN_PLACEHOLDER=placeholder-value-0000000000';
const SAMPLE_VALUE = 'placeholder-value-0000000000';
// Both units of every slice at one model, so every request has about the same upper bound.
const ONE_MODEL = { control: { model: 'claude-sonnet-4-6', effort: 'high' }, fast: { model: 'claude-sonnet-4-6', effort: 'low' } };
const ledger = (s) => readJsonl(join(s.root, 'eval-spend.jsonl')).rows;
const ofKind = (s, kind) => ledger(s).filter((r) => r.kind === kind);
const listNames = (s) => {
  mkdirSync(join(s.evals, 'review'), { recursive: true });
  writeFileSync(join(s.evals, 'review', 'names.txt'), `${PERSON}\n`);
};

// The case set replaced by one slice whose prefix is a message, a tool call and its result.
function onlyCase(s, { cwd = '/w', text, input, result }) {
  rmCase(s, 'aaa1-test-write');
  rmCase(s, 'bbb2-claim-done');
  const file = join(s.trDir, 'agent-ccc3.jsonl');
  const rec = (type, content) => JSON.stringify({ cwd, version: V, timestamp: '2026-11-20T10:00:00Z', type, message: { role: type, content } });
  writeFileSync(file, [
    rec('user', text),
    rec('assistant', [{ type: 'tool_use', id: 'tu9', name: 'Write', input }]),
    rec('user', [{ type: 'tool_result', tool_use_id: 'tu9', content: result }]),
    rec('assistant', [{ type: 'text', text: 'decision' }]),
  ].join('\n') + '\n');
  s.addCase('ccc3', 'test-write', { transcript: file });
}

test('with no spend cap nothing is requested and the auth file is named', async () => {
  const s = setup({ cap: null });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(`no spend cap: set "paidWeeklyCapUsd" in ${s.authFile}`), r.err);
  assert.ok(!existsSync(s.results));
});

test('with no paid entry cleared for session text nothing is requested', async () => {
  const s = setup({ chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true }, { name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: OAUTH } }] });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.err.includes(`no paid entry is cleared for session text: set "sessions": true on it in ${s.authFile} once the destination is approved`), r.err);
});

test('a cap that fits one call makes one request, leaves the other units and exits 1', async () => {
  const s = setup({ arms: ONE_MODEL, cap: 0.3 });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 1);
  assert.equal(readJsonl(s.results).rows.length, 1);
  assert.match(r.lastLine, /units 6, done 1, recorded 0, errors 0/);
  assert.match(r.err, /spend cap reached: [\d.]+ of 0\.3 USD this week/);
});

test('each request reserves its upper bound and settles the price of the reply usage', async () => {
  const s = setup({ arms: ONE_MODEL });
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  const reserves = ofKind(s, 'reserve');
  const settles = ofKind(s, 'settle');
  assert.equal(reserves.length, 6);
  assert.equal(settles.length, 6);
  for (const row of ledger(s)) assert.deepEqual([row.command, row.entry], ['slices run', 'key']);
  assert.deepEqual(settles.map((x) => x.ref).sort(), reserves.map((x) => x.ref).sort());
  for (const row of settles) assert.equal(row.usd, priceUsage(USAGE, 'claude-sonnet-4-6'));
  const bounds = r.calls.map((c) => upperBoundUsd({ bytes: Buffer.byteLength(JSON.stringify(c.body)), model: c.body.model, maxOutput: c.body.max_tokens, cached: true }));
  assert.deepEqual(reserves.map((x) => x.usd).sort(), bounds.sort());
});

test('a 400 and a limit settle at 0; a network error and a reply without usage keep their reserve', async () => {
  const bad = () => ({ status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }) });
  const down = () => { throw new Error('offline'); };
  for (const [fetch, settled] of [[bad, 6], [down, 0], [() => ok({ usage: undefined }), 0]]) {
    const s = setup({ arms: ONE_MODEL });
    await s.run(s.base, { fetch });
    assert.equal(ofKind(s, 'reserve').length, 6);
    assert.equal(ofKind(s, 'settle').length, settled);
    for (const row of ofKind(s, 'settle')) assert.equal(row.usd, 0);
  }
  const s = setup({ arms: ONE_MODEL });
  await s.run(s.base, { fetch: limited });
  assert.equal(ofKind(s, 'settle').length, ofKind(s, 'reserve').length);
  assert.ok(ofKind(s, 'settle').length > 0);
  for (const row of ofKind(s, 'settle')) assert.equal(row.usd, 0);
});

test('a credential and a listed name are sent from no message, tool input, tool result or working directory', async () => {
  const s = setup();
  const dirty = `${SAMPLE_LINE} by ${PERSON}`;
  onlyCase(s, { cwd: `/w/${PERSON}`, text: dirty, input: { file_path: '/w/a.mjs', notes: { list: [`intro\n${dirty}`] } }, result: dirty });
  listNames(s);
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 3);
  for (const c of r.calls) {
    const sent = JSON.stringify(c.body);
    for (const word of [SAMPLE_VALUE, 'Zelmira', 'Quintanar']) assert.ok(!sent.includes(word), `${word} was sent`);
    assert.ok(sent.includes('Working directory: /w/'));
    assert.ok(sent.includes('[redacted]'));
    assert.equal(c.body.messages[1].content[0].id, 'tu9');
    assert.equal(c.body.messages[2].content[0].tool_use_id, 'tu9');
  }
});

test('a credential named by the key of a tool input, and a listed name used as a key, are not sent', async () => {
  const fields = { SAMPLE_TOKEN_PLACEHOLDER: SAMPLE_VALUE, [PERSON]: 'yes' };
  for (const input of [fields, { env: fields }]) {
    const s = setup();
    onlyCase(s, { text: 'go', input, result: 'done' });
    listNames(s);
    const r = await s.run(s.base);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.calls.length, 3);
    for (const c of r.calls) {
      const sent = JSON.stringify(c.body);
      for (const word of [SAMPLE_VALUE, 'Zelmira', 'Quintanar']) assert.ok(!sent.includes(word), `${word} was sent`);
      assert.ok(sent.includes('"SAMPLE_TOKEN_PLACEHOLDER":"[redacted]"'), sent);
    }
  }
});

test('a word of a listed name alone in a tool result is not sent', async () => {
  const s = setup();
  onlyCase(s, { text: `ask ${PERSON}`, input: { file_path: '/w/a.mjs' }, result: 'Zelmira said yes' });
  listNames(s);
  const r = await s.run(s.base);
  assert.equal(r.code, 0, r.err);
  for (const c of r.calls) {
    const sent = JSON.stringify(c.body);
    assert.ok(!sent.includes('Zelmira') && !sent.includes('Quintanar'), sent);
  }
});

test('a names list that cannot be read exits 1 with no request', async () => {
  const s = setup();
  mkdirSync(join(s.evals, 'review', 'names.txt'), { recursive: true });
  const r = await s.run(s.base);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  assert.match(r.err, /the names list is unreadable/);
});
