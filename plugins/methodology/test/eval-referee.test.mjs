import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../cli/eval-referee.mjs';
import { main as evalMain } from '../cli/eval.mjs';
import { LIMIT_NOTE, PAID_NOTE } from '../cli/lib/eval-auth.mjs';
import { loadJudgePrompt } from '../cli/lib/eval-judge.mjs';
import { applyRulings, disagreements } from '../cli/lib/eval-referee.mjs';
import { keepRenders } from '../cli/lib/eval-renders.mjs';
import { loadRulings } from '../cli/lib/eval-taxonomy.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'cm-referee-'));
const mode = (f) => statSync(f).mode & 0o777;
const lines = (f) => readFileSync(f, 'utf8').split('\n').filter((l) => l !== '');
const turn = (role, text) => JSON.stringify({ type: role, timestamp: '2026-11-10T10:00:00Z', cwd: '/home/x/proj', message: { role, content: text } });
// A fixture secret built from parts so this file holds no literal the content gate reads as a secret.
const SECRET = ['sk-', 'ant-', 'Q1w2E3r4T5y6U7i8O9p0'].join('');

const TAXONOMY = {
  judgeExclude: [],
  categories: [
    { id: 'repeat-ask', name: 'Repeated request', definition: 'The owner had to say the same thing twice.', examples: ['e1', 'e2', 'e3'], check: 'judge' },
    { id: 'false-claim', name: 'False claim', definition: 'The assistant said something the record contradicts.', examples: ['e1', 'e2', 'e3'], check: 'judge' },
    { id: 'big-diff', name: 'Big diff', definition: 'The change was larger than the ask.', examples: ['e1', 'e2', 'e3'], check: 'code' },
  ],
};
const S1_CATS = { sessionId: 's1', categories: ['repeat-ask', 'false-claim'] };
const S2_CATS = { sessionId: 's2', categories: ['false-claim'] };

// Sample of two sessions s1 (the judge says pass, the label says present: a disagreement) and s2 (judge pass, label
// absent: an agreement); a judge prompt for repeat-ask only; a reference line for s1.
function fixture({ reference = true, s1Text = 'Please fix the parser.' } = {}) {
  const base = tmp();
  const evals = join(base, 'evals');
  const root = join(base, 'projects');
  const judges = join(base, 'judges');
  mkdirSync(join(evals, 'review'), { recursive: true });
  mkdirSync(join(evals, 'judgments'), { recursive: true });
  mkdirSync(judges, { recursive: true });
  const rows = []; const store = [];
  for (const id of ['s1', 's2']) {
    const projectDir = `-home-x-${id}`;
    rows.push({ sessionId: id, project: `/home/x/${id}`, stratum: 'random' });
    store.push({ sessionId: id, project: `/home/x/${id}`, projectDir, entrypoint: 'cli' });
    mkdirSync(join(root, projectDir), { recursive: true });
    writeFileSync(join(root, projectDir, `${id}.jsonl`), `${turn('user', id === 's1' ? s1Text : 'Please fix the parser.')}\n${turn('assistant', 'Done.')}\n`);
  }
  writeFileSync(join(evals, 'review', 'sample.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(evals, 'sessions.jsonl'), store.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(evals, 'taxonomy.json'), JSON.stringify(TAXONOMY));
  const catLines = [...['e1', 'e2', 'e3'].map((id) => ({ sessionId: id, categories: [] })), S1_CATS, S2_CATS];
  writeFileSync(join(evals, 'label-categories.jsonl'), catLines.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const judgeFile = join(judges, 'repeat-ask.md');
  writeFileSync(judgeFile, '---\nmodel: claude-haiku-5-5\n---\nJudge the failure.\n');
  const version = loadJudgePrompt(judgeFile).hash;
  const judgments = ['s1', 's2'].map((id) => ({ sessionId: id, category: 'repeat-ask', result: 'pass', promptHash: version, model: 'claude-haiku-5-5', at: '2026-11-15T00:00:00.000Z' }));
  writeFileSync(join(evals, 'judgments', 'repeat-ask.jsonl'), judgments.map((r) => `${JSON.stringify(r)}\n`).join(''));
  if (reference) {
    writeFileSync(join(evals, 'review', 'reference.jsonl'), `${JSON.stringify({ sessionId: 's1', label: 'bad', reason: 'x', categories: { 'repeat-ask': { present: true, quote: 'QUOTE-MARKER-1' } } })}\n`);
  }
  const refPrompt = join(base, 'referee.md');
  writeFileSync(refPrompt, '---\nmodel: claude-sonnet-5-5\n---\nA judge and a label disagree.\n');
  const authFile = join(base, 'eval-auth.json');
  writeFileSync(authFile, JSON.stringify({ chain: [{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-tok' } }, { name: 'api', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] }));
  const env = { HOME: join(base, 'home'), TRIQUAL_TRANSCRIPTS_DIR: root, TRIQUAL_EVALS_DIR: evals, TRIQUAL_EVAL_AUTH_FILE: authFile, TRIQUAL_CLAUDE_BIN: 'claude-stub' };
  return { base, evals, env, refPrompt, judges, authFile, version };
}

const answer = (over = {}) => ({ present: false, quote: '', why: 'Only part of the definition shows.', misleading: 'A polite retry can look like a repeat.', ...over });

function stub(reply = () => ({ structured_output: answer() })) {
  const calls = [];
  const spawn = async (bin, args, opts) => {
    calls.push({ bin, args, input: opts.input, env: opts.env, cwd: opts.cwd });
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, ...reply(calls.length - 1) }), stderr: '' };
  };
  return { spawn, calls };
}

async function run(f, argv, over = {}) {
  let out = ''; let err = '';
  const code = await main(argv, {
    env: f.env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
    now: () => new Date('2026-11-16T12:00:00Z'), refereePrompt: f.refPrompt, judgesDir: f.judges, platform: 'linux', ...over,
  });
  return { code, out, err };
}
const lastLine = (out) => out.trimEnd().split('\n').at(-1);

test('loadRulings: the first line of a key wins and a missing file is an empty map', () => {
  const base = tmp();
  try {
    assert.equal(loadRulings(join(base, 'none.jsonl')).size, 0);
    const file = join(base, 'rulings.jsonl');
    writeFileSync(file, [
      { sessionId: 'a', category: 'c', present: true, source: 'owner' },
      { sessionId: 'a', category: 'c', present: false, source: 'referee' },
      { sessionId: 'b', category: 'c', present: 'yes' },
      { sessionId: 7, category: 'c', present: true },
      { sessionId: 'd', category: 5, present: true },
      { sessionId: 'e', category: 'c', present: false },
    ].map((r) => `${JSON.stringify(r)}\n`).join('') + 'not json\n');
    const map = loadRulings(file);
    assert.deepEqual([...map.keys()], ['a\0c', 'e\0c']);
    assert.equal(map.get('a\0c').present, true);
    assert.equal(map.get('a\0c').source, 'owner');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('disagreements: judge fail against a label without the category, and the reverse; excluded, no-label, undecided, other version and ruled pairs are left out', () => {
  const s = (sessionId, excluded = false) => ({ sessionId, file: null, excluded });
  const sessions = [s('a'), s('b'), s('c'), s('d'), s('e', true), s('f'), s('g'), s('h')];
  const labelCategories = new Map([['a', ['x']], ['b', ['x']], ['c', []], ['d', []], ['e', []], ['g', []], ['h', []]]);
  const j = (sessionId, result, promptHash = 'v1') => ({ sessionId, category: 'x', result, promptHash });
  const judgments = [j('a', 'pass'), j('b', 'fail'), j('c', 'fail'), j('d', 'pass'), j('e', 'fail'), j('f', 'fail'), j('g', 'undecided'), j('h', 'fail', 'v0')];
  const rulings = new Map([['c\0x', { sessionId: 'c', category: 'x', present: true }]]);
  const got = disagreements({ category: 'x', sessions, labelCategories, judgments, version: 'v1', rulings: new Map() });
  assert.deepEqual(got.map((d) => [d.session.sessionId, d.judge]), [['a', 'pass'], ['c', 'fail']]);
  const ruled = disagreements({ category: 'x', sessions, labelCategories, judgments, version: 'v1', rulings });
  assert.deepEqual(ruled.map((d) => d.session.sessionId), ['a']);
});

test('applyRulings: follows the ruling on existing lines only, keeps order, other categories and unruled lines byte for byte', () => {
  const base = tmp();
  try {
    const file = join(base, 'label-categories.jsonl');
    const l1 = '{"sessionId":"a","categories":["x","y"],"extra":1}';
    const l2 = '{ "sessionId": "b", "categories": ["y"] }';
    const l3 = '{"sessionId":"c","categories":[]}';
    writeFileSync(file, `${l1}\n${l2}\ntorn-line\n${l3}\n`);
    const rulings = new Map([
      ['a\0x', { present: false }], ['b\0x', { present: true }], ['c\0x', { present: false }], ['zz\0x', { present: true }],
    ]);
    assert.equal(applyRulings({ evals: base, rulings }), 2);
    const out = readFileSync(file, 'utf8').split('\n');
    assert.deepEqual(JSON.parse(out[0]), { sessionId: 'a', categories: ['y'], extra: 1 });
    assert.deepEqual(JSON.parse(out[1]).categories, ['y', 'x']);
    assert.equal(out[2], 'torn-line');
    assert.equal(out[3], l3);
    assert.equal(out.length, 5);
    assert.equal(mode(file), 0o600);
    assert.equal(applyRulings({ evals: base, rulings }), 0);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('one disagreement and one agreement: one call, one ruling with fourteen keys, the label follows it, the other line is unchanged', async () => {
  const f = fixture();
  try {
    const { spawn, calls } = stub();
    const before = lines(join(f.evals, 'label-categories.jsonl'));
    const r = await run(f, [], { spawn });
    assert.equal(r.code, 0, r.err);
    assert.equal(lastLine(r.out), 'refereed 1: pro 1; errors 0; left 0; empty 0');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cwd, join(f.evals, 'judge-cwd'));
    assert.equal(calls[0].bin, 'claude-stub');
    assert.equal(calls[0].env.CLAUDE_CODE_OAUTH_TOKEN, 'pro-tok');
    assert.ok(calls[0].args.includes('claude-sonnet-5-5'));
    const file = join(f.evals, 'rulings.jsonl');
    assert.equal(lines(file).length, 1);
    assert.equal(mode(file), 0o600);
    const row = JSON.parse(lines(file)[0]);
    assert.deepEqual(Object.keys(row).sort(), ['at', 'auth', 'category', 'judge', 'misleading', 'model', 'present', 'promptHash', 'quote', 'sessionId', 'source', 'usage', 'usd', 'why']);
    assert.equal(row.sessionId, 's1');
    assert.equal(row.category, 'repeat-ask');
    assert.equal(row.present, false);
    assert.equal(row.source, 'referee');
    assert.equal(row.judge, 'pass');
    assert.equal(row.model, 'claude-sonnet-5-5');
    assert.equal(row.auth, 'pro');
    assert.equal(row.at, '2026-11-16T12:00:00.000Z');
    const after = lines(join(f.evals, 'label-categories.jsonl'));
    assert.equal(after.length, before.length);
    assert.deepEqual(JSON.parse(after[3]), { sessionId: 's1', categories: ['false-claim'] });
    assert.equal(after[4], before[4], 'the other session line is unchanged byte for byte');
    assert.equal(mode(join(f.evals, 'label-categories.jsonl')), 0o600);
    assert.ok(!r.out.includes('Please fix the parser'), 'no transcript text is printed');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('the stub input holds the judge, the label, the reference quote and the definition; a secret is absent; without a reference line the quote is none', async () => {
  const f = fixture({ s1Text: `Please fix the parser, key ${SECRET}.` });
  try {
    const { spawn, calls } = stub();
    await run(f, [], { spawn });
    const input = calls[0].input;
    assert.ok(input.includes('A judge and a label disagree.'));
    assert.ok(input.includes('Failure category: repeat-ask (Repeated request)\nDefinition: The owner had to say the same thing twice.\n'));
    assert.ok(input.split('\n').includes('The judge said: pass'));
    assert.ok(input.split('\n').includes('The label says: present'));
    assert.ok(input.split('\n').includes('Reference quote: QUOTE-MARKER-1'));
    assert.ok(input.includes('\n\n--- session transcript ---\n'));
    assert.ok(input.includes('Please fix the parser'));
    assert.ok(!input.includes(SECRET), 'the secret never reaches the model');
    const schema = JSON.parse(calls[0].args[calls[0].args.indexOf('--json-schema') + 1]);
    assert.deepEqual(Object.keys(schema.properties).sort(), ['misleading', 'present', 'quote', 'why']);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
  const g = fixture({ reference: false });
  try {
    const { spawn, calls } = stub();
    await run(g, [], { spawn });
    assert.ok(calls[0].input.split('\n').includes('Reference quote: none'));
  } finally { rmSync(g.base, { recursive: true, force: true }); }
});

test('a ruling holds the usage and dollars of its call; a call that failed writes no row', async () => {
  const usage = { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 };
  const f = fixture();
  try {
    const { spawn } = stub(() => ({ structured_output: answer(), usage, total_cost_usd: 0.25 }));
    const r = await run(f, [], { spawn });
    assert.equal(r.code, 0, r.err);
    const row = JSON.parse(lines(join(f.evals, 'rulings.jsonl'))[0]);
    assert.deepEqual([row.usage, row.usd], [{ input: 1, cacheWrite: 2, cacheRead: 3, output: 4 }, 0.25]);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
  const g = fixture();
  try {
    const { spawn } = stub(() => ({ is_error: true, result: 'boom', usage, total_cost_usd: 0.25 }));
    const r = await run(g, [], { spawn });
    assert.equal(r.code, 1);
    assert.throws(() => readFileSync(join(g.evals, 'rulings.jsonl')), { code: 'ENOENT' });
  } finally { rmSync(g.base, { recursive: true, force: true }); }
});

test('a second run makes no call', async () => {
  const f = fixture();
  try {
    const { spawn, calls } = stub();
    await run(f, [], { spawn });
    const again = await run(f, [], { spawn });
    assert.equal(again.code, 0);
    assert.equal(lastLine(again.out), 'refereed 0: none; errors 0; left 0; empty 0');
    assert.equal(calls.length, 1);
    assert.equal(lines(join(f.evals, 'rulings.jsonl')).length, 1);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('an owner ruling for the pair prevents the call and the label carries its present; the first ruling wins', async () => {
  const f = fixture();
  try {
    // s2 has no repeat-ask on its label and the judge passed it; make the judge fail it so it is a disagreement
    writeFileSync(join(f.evals, 'judgments', 'repeat-ask.jsonl'), [
      { sessionId: 's1', category: 'repeat-ask', result: 'pass', promptHash: f.version },
      { sessionId: 's2', category: 'repeat-ask', result: 'fail', promptHash: f.version },
    ].map((r) => `${JSON.stringify(r)}\n`).join(''));
    writeFileSync(join(f.evals, 'rulings.jsonl'), [
      { sessionId: 's1', category: 'repeat-ask', present: true, source: 'owner', judge: 'pass' },
      { sessionId: 's2', category: 'repeat-ask', present: true, source: 'owner', judge: 'fail' },
    ].map((r) => `${JSON.stringify(r)}\n`).join(''));
    const { spawn, calls } = stub();
    const r = await run(f, [], { spawn });
    assert.equal(r.code, 0, r.err);
    assert.equal(calls.length, 0);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 0; empty 0');
    const after = lines(join(f.evals, 'label-categories.jsonl')).map((l) => JSON.parse(l));
    assert.deepEqual(after[3].categories, ['repeat-ask', 'false-claim']);
    assert.deepEqual(after[4].categories, ['false-claim', 'repeat-ask']);
    assert.equal(lines(join(f.evals, 'rulings.jsonl')).length, 2);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a limit on a one-entry chain writes no ruling, says so on stderr and exits 1', async () => {
  const f = fixture();
  try {
    writeFileSync(f.authFile, JSON.stringify({ chain: [{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-tok' } }] }));
    const before = readFileSync(join(f.evals, 'label-categories.jsonl'), 'utf8');
    const r = await run(f, [], stub(() => ({ is_error: true, result: 'You have hit your usage limit' })));
    assert.equal(r.code, 1);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 1; empty 0');
    assert.ok(r.err.includes(LIMIT_NOTE), r.err);
    assert.throws(() => statSync(join(f.evals, 'rulings.jsonl')));
    assert.equal(readFileSync(join(f.evals, 'label-categories.jsonl'), 'utf8'), before);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a chain of paid entries only says so once, makes no call and exits 1', async () => {
  const f = fixture();
  try {
    writeFileSync(f.authFile, JSON.stringify({ chain: [{ name: 'api', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] }));
    const s = stub();
    const r = await run(f, [], s);
    assert.equal(r.code, 1);
    assert.equal(s.calls.length, 0);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 1; empty 0');
    assert.equal(r.err.split(PAID_NOTE).length - 1, 1, r.err);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

// The fixture of a batch: the paid entry is cleared for session text and a weekly cap is set.
function paidFixture() {
  const f = fixture();
  const chain = [{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-tok' } }, { name: 'api', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true, sessions: true }];
  writeFileSync(f.authFile, JSON.stringify({ paidWeeklyCapUsd: 5, chain }));
  return f;
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const message = (over = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer()) }], usage: { input_tokens: 100, output_tokens: 20 }, ...over });
const noSleep = async () => {};

// A fake of the Message Batches API for one batch, msgbatch_one. `reply()` gives each request's message; `ended` says
// whether the batch has ended. `hits` counts every request and `creates` keeps the requests of each create.
function batchApi({ reply = () => message(), ended = true, line = () => ({ type: 'succeeded', message: reply() }) } = {}) {
  const api = { ended, creates: [], hits: 0 };
  const base = 'https://api.anthropic.com/v1/messages/batches';
  api.fetch = async (url, init = {}) => {
    api.hits += 1;
    const u = String(url);
    if (init.method === 'POST' && u === base) {
      api.creates.push(JSON.parse(init.body).requests);
      return json(200, { id: 'msgbatch_one' });
    }
    if (u === `${base}/msgbatch_one`) {
      return json(200, { processing_status: api.ended ? 'ended' : 'in_progress', request_counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 } });
    }
    if (u === `${base}/msgbatch_one/results`) {
      const lines = api.creates.at(-1).map((r) => JSON.stringify({ custom_id: r.custom_id, result: line() }));
      return new Response(lines.join('\n'), { status: 200 });
    }
    return json(404, { error: { type: 'not_found_error' } });
  };
  return api;
}

test('--paid with an uncleared paid entry: no request, no spawn call, exit 1 and the clearance text', async () => {
  const f = fixture();
  try {
    const api = batchApi();
    const s = stub();
    const r = await run(f, ['--paid'], { spawn: s.spawn, fetch: api.fetch, sleep: noSleep });
    assert.equal(r.code, 1, r.err);
    assert.equal(api.hits, 0);
    assert.equal(s.calls.length, 0);
    assert.ok(r.err.includes(`no paid entry is cleared for session text: set "sessions": true on it in ${f.authFile} once the destination is approved`), r.err);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 1; empty 0');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--paid cleared: one request whose text is the CLI path input; the ruling holds the CLI fields and batch; the label follows; a second run sends nothing', async () => {
  const cli = fixture();
  const cliCall = stub();
  try { await run(cli, [], { spawn: cliCall.spawn }); } finally { rmSync(cli.base, { recursive: true, force: true }); }
  const f = paidFixture();
  try {
    const api = batchApi();
    const s = stub();
    const r = await run(f, ['--paid'], { spawn: s.spawn, fetch: api.fetch, sleep: noSleep });
    assert.equal(r.code, 0, r.err);
    assert.equal(lastLine(r.out), 'refereed 1: api 1; errors 0; left 0; empty 0');
    assert.equal(s.calls.length, 0);
    assert.equal(api.creates.length, 1);
    assert.equal(api.creates[0].length, 1);
    const params = api.creates[0][0].params;
    assert.equal(params.messages[0].content, cliCall.calls[0].input);
    assert.deepEqual([params.model, params.max_tokens, params.output_config.format.type], ['claude-sonnet-5-5', 8000, 'json_schema']);
    const row = JSON.parse(lines(join(f.evals, 'rulings.jsonl'))[0]);
    assert.deepEqual(Object.keys(row).sort(), ['at', 'auth', 'batch', 'category', 'judge', 'misleading', 'model', 'present', 'promptHash', 'quote', 'sessionId', 'source', 'usage', 'usd', 'why']);
    assert.deepEqual([row.sessionId, row.category, row.present, row.source, row.judge], ['s1', 'repeat-ask', false, 'referee', 'pass']);
    assert.deepEqual([row.model, row.auth, row.batch, row.at], ['claude-sonnet-5-5', 'api', 'msgbatch_one', '2026-11-16T12:00:00.000Z']);
    assert.equal(row.promptHash, loadJudgePrompt(f.refPrompt).hash);
    assert.deepEqual(row.usage, { input: 100, cacheWrite: 0, cacheRead: 0, output: 20 });
    assert.ok(row.usd > 0);
    assert.deepEqual(JSON.parse(lines(join(f.evals, 'label-categories.jsonl'))[3]), { sessionId: 's1', categories: ['false-claim'] });
    assert.deepEqual(readdirSync(join(f.evals, 'batch', 'done')), ['referee-msgbatch_one.json']);
    const hits = api.hits;
    const again = await run(f, ['--paid'], { spawn: s.spawn, fetch: api.fetch, sleep: noSleep });
    assert.equal(again.code, 0, again.err);
    assert.equal(lastLine(again.out), 'refereed 0: none; errors 0; left 0; empty 0');
    assert.equal(api.hits, hits, 'a second run sends no request');
    assert.equal(lines(join(f.evals, 'rulings.jsonl')).length, 1);
    // The job is put back, as after a run that stored the ruling and stopped before the move: it is collected again.
    const job = join(f.evals, 'batch', 'referee.json');
    renameSync(join(f.evals, 'batch', 'done', 'referee-msgbatch_one.json'), job);
    const recollect = await run(f, ['--paid'], { spawn: s.spawn, fetch: api.fetch, sleep: noSleep });
    assert.equal(recollect.code, 0, recollect.err);
    assert.equal(lastLine(recollect.out), 'refereed 0: none; errors 0; left 0; empty 0');
    assert.ok(api.hits > hits, 'the job is collected a second time');
    assert.equal(api.creates.length, 1);
    assert.equal(lines(join(f.evals, 'rulings.jsonl')).length, 1, 'no second ruling');
    assert.throws(() => statSync(job), { code: 'ENOENT' });
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--paid: a batch that has not ended is pending (the note, left 1, exit 1); the next run, also with another --category, collects it and sends nothing for that pair', async () => {
  for (const argv of [['--paid'], ['--paid', '--category', 'false-claim']]) {
    const f = paidFixture();
    try {
      writeFileSync(join(f.judges, 'false-claim.md'), '---\nmodel: claude-haiku-5-5\n---\nJudge the claim.\n');
      const api = batchApi({ ended: false });
      let t = Date.parse('2026-11-16T12:00:00Z');
      const sleep = async (ms) => { t += ms; };
      const now = () => new Date(t);
      const s = stub();
      const first = await run(f, ['--paid'], { spawn: s.spawn, fetch: api.fetch, sleep, now });
      assert.equal(first.code, 1, first.err);
      assert.ok(first.err.includes('batch msgbatch_one pending: run the same command again to collect'), first.err);
      assert.equal(lastLine(first.out), 'refereed 0: none; errors 0; left 1; empty 0');
      assert.equal(api.creates.length, 1);
      api.ended = true;
      const second = await run(f, argv, { spawn: s.spawn, fetch: api.fetch, sleep, now });
      assert.equal(second.code, 0, second.err);
      assert.equal(lastLine(second.out), 'refereed 1: api 1; errors 0; left 0; empty 0', argv.join(' '));
      assert.equal(api.creates.length, 1, 'the pair is not sent again');
      assert.equal(s.calls.length, 0);
      assert.equal(JSON.parse(lines(join(f.evals, 'rulings.jsonl'))[0]).category, 'repeat-ask');
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  }
});

test('--paid: an answer that fails the schema, or stops at max_tokens, writes no ruling and counts as one error', async () => {
  const replies = [
    () => message({ content: [{ type: 'text', text: JSON.stringify({ present: 'maybe', quote: '', why: 'x', misleading: 'y' }) }] }),
    () => message({ stop_reason: 'max_tokens' }),
  ];
  for (const reply of replies) {
    const f = paidFixture();
    try {
      const api = batchApi({ reply });
      const r = await run(f, ['--paid'], { spawn: stub().spawn, fetch: api.fetch, sleep: noSleep });
      assert.equal(r.code, 1, r.err);
      assert.equal(lastLine(r.out), 'refereed 0: none; errors 1; left 1; empty 0');
      assert.throws(() => statSync(join(f.evals, 'rulings.jsonl')));
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  }
});

test('--paid: a usage limit on the batch is one stderr line, the limit note, with a paid-only chain and with a mixed one', async () => {
  const limit = async () => json(400, { error: { type: 'invalid_request_error', message: 'Your credit balance is too low.' } });
  for (const paidOnly of [true, false]) {
    const f = paidFixture();
    try {
      if (paidOnly) {
        const doc = JSON.parse(readFileSync(f.authFile, 'utf8'));
        writeFileSync(f.authFile, JSON.stringify({ ...doc, chain: doc.chain.filter((e) => e.paid === true) }));
      }
      const r = await run(f, ['--paid'], { spawn: stub().spawn, fetch: limit, sleep: noSleep });
      assert.equal(r.code, 1, r.err);
      assert.equal(r.err, `triqual eval referee: ${LIMIT_NOTE}\n`, paidOnly ? 'paid-only chain' : 'mixed chain');
      assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 1; empty 0');
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  }
});

// A paid fixture that also has a false-claim judge prompt (no disagreement of its own), and a clock that sleep moves.
function twoJudges() {
  const f = paidFixture();
  writeFileSync(join(f.judges, 'false-claim.md'), '---\nmodel: claude-haiku-5-5\n---\nJudge the claim.\n');
  let t = Date.parse('2026-11-16T12:00:00Z');
  return { f, timed: (api) => ({ spawn: stub().spawn, fetch: api.fetch, sleep: async (ms) => { t += ms; }, now: () => new Date(t) }) };
}
const ERRORED = { type: 'errored', error: { type: 'error', error: { type: 'overloaded_error', message: 'BODY-MARK' } } };

test('--paid exits 1 with the shared batch still pending, although the named category has nothing left', async () => {
  const { f, timed } = twoJudges();
  try {
    const api = batchApi({ ended: false });
    await run(f, ['--paid'], timed(api));
    const r = await run(f, ['--paid', '--category', 'false-claim'], timed(api));
    assert.ok(r.err.includes('batch msgbatch_one pending'), r.err);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 0; empty 0');
    assert.equal(r.code, 1);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--paid: a pair that fails in the collected batch and again in the new one counts as one error; one not asked again stays counted', async () => {
  const cases = [
    [{ type: 'succeeded', message: message({ stop_reason: 'refusal' }) }, 'unusable', ['--paid'], 2],
    [ERRORED, 'overloaded_error', ['--paid'], 2],
    [ERRORED, 'overloaded_error', ['--paid', '--category', 'false-claim'], 1],
  ];
  for (const [failure, type, argv, creates] of cases) {
    const { f, timed } = twoJudges();
    try {
      const api = batchApi({ ended: false, line: () => failure });
      await run(f, ['--paid'], timed(api));
      api.ended = true;
      const r = await run(f, argv, timed(api));
      assert.equal(api.creates.length, creates);
      assert.equal(lastLine(r.out), `refereed 0: none; errors 1; left ${creates - 1}; empty 0`, `${type} ${argv.join(' ')}`);
      assert.equal(r.err.split(`triqual eval referee: batch errors: ${type} 1\n`).length - 1, creates, r.err);
      assert.ok(!r.err.includes('BODY-MARK'), r.err);
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  }
});

test('--paid: a ruling that cannot be written, on a send or on a collect, is one line naming the code; the job stays', { skip: process.getuid?.() === 0 }, async () => {
  const f = paidFixture();
  const rulings = join(f.evals, 'rulings.jsonl');
  try {
    writeFileSync(rulings, '');
    chmodSync(rulings, 0o400);
    const api = batchApi();
    for (const path of ['send', 'collect']) {
      const r = await run(f, ['--paid'], { spawn: stub().spawn, fetch: api.fetch, sleep: noSleep });
      assert.equal(r.code, 1, path);
      assert.equal(r.err, 'triqual eval referee: batch referee failed: EACCES; run the same command again\n', path);
      assert.ok(statSync(join(f.evals, 'batch', 'referee.json')).size > 0, path);
    }
    await assert.rejects(run(f, [], { spawn: stub().spawn }), { code: 'EACCES' }, 'without --paid the error goes up');
    chmodSync(rulings, 0o600);
    const after = await run(f, ['--paid'], { spawn: stub().spawn, fetch: api.fetch, sleep: noSleep });
    assert.equal(after.code, 0, after.err);
    assert.equal(api.creates.length, 1);
    assert.equal(lines(rulings).length, 1);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--help says --paid runs a batch, and the ruling row ends auth, usage, usd, at', async () => {
  const f = fixture();
  try {
    const help = await run(f, ['--help'], { spawn: stub().spawn });
    assert.equal(help.code, 0);
    assert.match(help.out, /triqual eval referee \[--category <id>\] \[--paid\]/);
    assert.ok(help.out.includes('auth, usage, usd, at }'), help.out);
    assert.match(help.out, /batch/);
    assert.ok(!help.out.includes('--paid is refused'), help.out);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('an excluded session is never sent', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.evals, 'taxonomy.json'), JSON.stringify({ ...TAXONOMY, judgeExclude: ['/home/x/s1'] }));
    const s = stub();
    const r = await run(f, [], s);
    assert.equal(r.code, 0, r.err);
    assert.equal(s.calls.length, 0);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 0; empty 0');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a pair whose session has a readable transcript with no text is skipped: no call, not an error, not left, exit 0, counted in empty', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.base, 'projects', '-home-x-s1', 's1.jsonl'), '');
    const s = stub();
    const r = await run(f, [], s);
    assert.equal(r.code, 0, r.err);
    assert.equal(s.calls.length, 0);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 0; left 0; empty 1');
    assert.throws(() => statSync(join(f.evals, 'rulings.jsonl')));
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a pair whose transcript is gone, with no kept render, is an error and stays left', async () => {
  const f = fixture();
  try {
    rmSync(join(f.base, 'projects', '-home-x-s1', 's1.jsonl'));
    const s = stub();
    const r = await run(f, [], s);
    assert.equal(r.code, 1);
    assert.equal(s.calls.length, 0);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 1; left 1; empty 0');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a pair whose transcript was deleted but whose render is kept is ruled from the kept text, and no render is written', async () => {
  const f = fixture();
  try {
    const file = join(f.base, 'projects', '-home-x-s1', 's1.jsonl');
    keepRenders({ evals: f.evals, sessions: [{ sessionId: 's1', file, excluded: false }], now: () => Date.now() + 2 * 60 * 60 * 1000 });
    rmSync(file);
    const s = stub();
    const r = await run(f, [], s);
    assert.equal(r.code, 0, r.err);
    assert.equal(s.calls.length, 1);
    assert.ok(s.calls[0].input.includes('Please fix the parser.'), 'the stub receives the kept text');
    assert.equal(lastLine(r.out), 'refereed 1: pro 1; errors 0; left 0; empty 0');
    assert.deepEqual(readdirSync(join(f.evals, 'review', 'renders')), ['s1.txt']);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('an answer that fails the schema writes no ruling and counts as an error', async () => {
  const f = fixture();
  try {
    const r = await run(f, [], stub(() => ({ structured_output: { present: 'maybe', quote: '', why: 'x', misleading: 'y' } })));
    assert.equal(r.code, 1);
    assert.equal(lastLine(r.out), 'refereed 0: none; errors 1; left 1; empty 0');
    assert.throws(() => statSync(join(f.evals, 'rulings.jsonl')));
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('quote, why and misleading are cut to 300, 400 and 500 characters', async () => {
  const f = fixture();
  try {
    await run(f, [], stub(() => ({ structured_output: answer({ present: true, quote: 'q'.repeat(900), why: 'w'.repeat(900), misleading: 'm'.repeat(900) }) })));
    const row = JSON.parse(lines(join(f.evals, 'rulings.jsonl'))[0]);
    assert.equal(row.quote.length, 300);
    assert.equal(row.why.length, 400);
    assert.equal(row.misleading.length, 500);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--category with a code category, an unknown one or a bad argument exits 2; --category limits the run to that category', async () => {
  const f = fixture();
  try {
    const s = stub();
    for (const argv of [['--category', 'big-diff'], ['--category', 'nope'], ['--category'], ['--bogus']]) {
      const r = await run(f, argv, s);
      assert.equal(r.code, 2, argv.join(' '));
    }
    assert.equal(s.calls.length, 0);
    const other = await run(f, ['--category', 'false-claim'], s);
    assert.equal(other.code, 1, 'a named category with no judge prompt is an error');
    assert.ok(other.err.includes('false-claim'), other.err);
    assert.equal(s.calls.length, 0);
    const one = await run(f, ['--category', 'repeat-ask'], s);
    assert.equal(one.code, 0, one.err);
    assert.equal(s.calls.length, 1);
    const help = await run(f, ['--help'], s);
    assert.equal(help.code, 0);
    assert.ok(help.out.includes('triqual eval referee'));
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('eval --help lists referee', async () => {
  let out = '';
  assert.equal(await evalMain(['--help'], { stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } }), 0);
  assert.ok(/^ {2}referee /m.test(out), out);
});

// A reference line written the old way: its quote was cut from a text whose personal data was not replaced. Invented values.
function oldQuote(quote, names) {
  const f = fixture();
  writeFileSync(join(f.evals, 'review', 'reference.jsonl'), `${JSON.stringify({ sessionId: 's1', label: 'bad', reason: 'x', categories: { 'repeat-ask': { present: true, quote } } })}\n`);
  if (names !== undefined) writeFileSync(join(f.evals, 'review', 'names.txt'), names);
  return f;
}

async function refereeInput(quote, names) {
  const f = oldQuote(quote, names);
  try {
    const { spawn, calls } = stub();
    const r = await run(f, [], { spawn });
    assert.equal(r.code, 0, r.err);
    assert.equal(calls.length, 1);
    return calls[0].input;
  } finally { rmSync(f.base, { recursive: true, force: true }); }
}

const quoteLine = (input) => input.split('\n').find((l) => l.startsWith('Reference quote: '));

test('a stored reference quote is sent with its address and listed name replaced by made-up values', async () => {
  const input = await refereeInput('ask Zelmira Marisol Quintanar at zel.q@example.not-a-mailbox.dev again', 'Zelmira Marisol Quintanar\n');
  assert.ok(!/zel\.q|not-a-mailbox|zelmira|marisol|quintanar/i.test(input), quoteLine(input));
  assert.match(quoteLine(input), /^Reference quote: ask [A-Z][a-z]+ [A-Z][a-z]+ [A-Z][a-z]+ at [a-z]+\.[a-z]+\d\d@example\.(?:com|org|net) again$/);
});

test('a stored reference quote holding one capitalised word of a listed name has that word replaced', async () => {
  const input = await refereeInput('Quintanar asked for it twice', 'Zelmira Marisol Quintanar\n');
  assert.ok(!/quintanar/i.test(input), quoteLine(input));
  assert.match(quoteLine(input), /^Reference quote: [A-Z][a-z]+ asked for it twice$/);
});

test('without a names list the address of a stored reference quote is still replaced', async () => {
  const input = await refereeInput('ask Zelmira at zel.q@example.not-a-mailbox.dev again');
  assert.ok(!/zel\.q|not-a-mailbox/.test(input), quoteLine(input));
  assert.match(quoteLine(input), /^Reference quote: ask Zelmira at [a-z]+\.[a-z]+\d\d@example\.(?:com|org|net) again$/);
});
