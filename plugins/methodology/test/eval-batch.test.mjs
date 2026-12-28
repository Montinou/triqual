import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { LIMIT_NOTE, clearanceNote, loadChain } from '../cli/lib/eval-auth.mjs';
import { batchAnswer, collectBatch, jobFile, runBatch } from '../cli/lib/eval-batch.mjs';
import { PRICES } from '../cli/lib/eval-plans.mjs';
import { priceUsage } from '../cli/lib/eval-slices-budget.mjs';
import { capLeft, spendFile } from '../cli/lib/eval-spend.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';

const OPUS = 'claude-opus-5-5';
const HAIKU = 'claude-haiku-5-5';
const START = '2026-12-30T12:00:00Z';
const BATCH_ID = 'msgbatch_1';
const JOB_KEYS = ['batchId', 'command', 'createdAt', 'entry', 'model', 'name', 'ref', 'reservedUsd', 'state', 'units', 'v'];
const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);
const ledger = (w) => readJsonl(spendFile(w.authFile)).rows;
const countOf = (client, kind) => client.calls.filter(([k]) => k === kind).length;

// A temp evals directory and eval-auth file: one API-key entry (cleared for session text unless `sessions` is false), with a weekly cap unless `cap` is null.
function workspace({ cap = 1, sessions = true, env = { ANTHROPIC_API_KEY: 'x' } } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cm-evbatch-'));
  const evals = join(root, 'evals');
  mkdirSync(evals);
  const authFile = join(root, 'eval-auth.json');
  const doc = { ...(cap === null ? {} : { paidWeeklyCapUsd: cap }), chain: [{ name: 'key', env, sessions }] };
  writeFileSync(authFile, JSON.stringify(doc));
  return { evals, authFile, chain: loadChain(authFile) };
}

// A clock that `sleep` moves: `sleeps` records each wait.
function clock() {
  let t = Date.parse(START);
  const sleeps = [];
  return {
    now: () => new Date(t),
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
    sleeps,
  };
}

// The three client functions as fakes. `script` gives each answer; `onCreate` runs inside createBatch, before it answers.
function fakeClient(script = {}) {
  const calls = [];
  return {
    calls,
    async createBatch(requests) {
      calls.push(['createBatch', requests.length]);
      if (script.onCreate) await script.onCreate(requests);
      return script.create ?? { id: BATCH_ID };
    },
    async getBatch(id) {
      calls.push(['getBatch', id]);
      return typeof script.status === 'function' ? script.status() : (script.status ?? { status: 'ended', counts: {} });
    },
    async batchResults(id) {
      calls.push(['batchResults', id]);
      return script.results ?? { results: [] };
    },
  };
}

// Records what onResult is given; it answers `ok`.
function recorder(ok = true) {
  const seen = [];
  const onResult = (meta, got) => { seen.push({ meta, ...got }); return ok; };
  return Object.assign(onResult, { seen });
}

const message = (text, usage) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], ...(usage === undefined ? {} : { usage }) });
const succeeded = (id, usage = USAGE) => ({ id, type: 'succeeded', message: message(`{"id":"${id}"}`, usage) });

// A unit of a small request: meta holds ids only; the params carry a made-up person name, which no job file may hold.
function unit(i, model = HAIKU) {
  return {
    meta: { case: `c${i}`, question: `h${i}` },
    params: { model, max_tokens: 100, messages: [{ role: 'user', content: 'Zelmira Quintanar asked a question' }] },
  };
}

// Params of exactly 100,000 serialized bytes and 20,000 max_tokens: a batch bound of 0.40 USD on Opus 5.5 (4 and 20 USD per million, halved).
function bigParams() {
  const skeleton = { model: OPUS, max_tokens: 20000, messages: [{ role: 'user', content: '' }] };
  const pad = 100000 - JSON.stringify(skeleton).length;
  return { ...skeleton, messages: [{ role: 'user', content: 'x'.repeat(pad) }] };
}

function run(w, c, client, over = {}) {
  return runBatch({
    evals: w.evals, name: 'judge-cat', command: 'judge', chain: w.chain, sessions: true, authFile: w.authFile,
    model: HAIKU, units: [unit(0), unit(1)], onResult: recorder(), sleep: c.sleep, now: c.now, client, ...over,
  });
}

function collect(w, c, client, over = {}) {
  return collectBatch({
    evals: w.evals, name: 'judge-cat', chain: w.chain, authFile: w.authFile, onResult: recorder(),
    sleep: c.sleep, now: c.now, client, ...over,
  });
}

// A job file written by hand, as a collect finds it.
function writeJob(evals, name, job) {
  mkdirSync(join(evals, 'batch'), { recursive: true, mode: 0o700 });
  writeFileSync(jobFile(evals, name), typeof job === 'string' ? job : JSON.stringify(job), { mode: 0o600 });
}
function submittedJob(units, extra = {}) {
  return { v: 1, name: 'judge-cat', ref: 'ref-1', command: 'judge', entry: 'key', model: HAIKU, state: 'submitted', batchId: BATCH_ID, createdAt: START, reservedUsd: 0, units, ...extra };
}
const units2 = [{ id: 'u0', meta: { case: 'c0' } }, { id: 'u1', meta: { case: 'c1' } }];

test('jobFile is <evals>/batch/<name>.json, and a name outside the pattern throws', async () => {
  assert.equal(jobFile('/evals', 'judge-cat'), join('/evals', 'batch', 'judge-cat.json'));
  for (const bad of ['', 'a/b', 'a b', 'x'.repeat(121)]) assert.throws(() => jobFile('/evals', bad), bad);
  await assert.rejects(() => runBatch({ evals: '/evals', name: 'a/b' }));
  await assert.rejects(() => collectBatch({ evals: '/evals', name: 'a/b' }));
});

test('the job file is submitting in a 0700 directory with mode 0600 while the batch is created, then submitted with its id', async () => {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  let during = null;
  const client = fakeClient({
    status: { status: 'in_progress', counts: {} },
    onCreate: () => {
      during = { text: readFileSync(file, 'utf8'), mode: statSync(file).mode & 0o777, dir: statSync(dirname(file)).mode & 0o777 };
    },
  });
  const out = await run(w, c, client, { waitMs: 0 });
  assert.equal(out.stop, 'pending');
  assert.equal(during.mode, 0o600);
  assert.equal(during.dir, 0o700);
  const job = JSON.parse(during.text);
  assert.equal(job.state, 'submitting');
  assert.deepEqual(Object.keys(job).sort(), JOB_KEYS);
  assert.equal(during.text.includes('Zelmira'), false, 'no request text in the job file');
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(after.state, 'submitted');
  assert.equal(after.batchId, BATCH_ID);
  assert.deepEqual(Object.keys(after).sort(), JOB_KEYS);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8').includes('Zelmira'), false);
});

test('a full run: results out of order reach onResult with their meta; one reserve and one settle at the batch price; the job is done', async () => {
  const w = workspace();
  const c = clock();
  const rec = recorder();
  const client = fakeClient({ results: { results: [succeeded('u1'), succeeded('u0')] } });
  const out = await run(w, c, client, { onResult: rec });
  assert.deepEqual(rec.seen.map((s) => [s.meta.case, s.message.content[0].text, s.batchId, s.model, s.entry]).sort(), [
    ['c0', '{"id":"u0"}', BATCH_ID, HAIKU, 'key'],
    ['c1', '{"id":"u1"}', BATCH_ID, HAIKU, 'key'],
  ]);
  const rows = ledger(w);
  assert.deepEqual(rows.map((r) => r.kind), ['reserve', 'settle']);
  assert.equal(rows[1].ref, rows[0].ref);
  near(rows[1].usd, 2 * priceUsage(USAGE, HAIKU, PRICES, { batch: true }));
  assert.equal(existsSync(jobFile(w.evals, 'judge-cat')), false);
  assert.ok(existsSync(join(w.evals, 'batch', 'done', `judge-cat-${BATCH_ID}.json`)));
  assert.equal(out.collected, 2);
  assert.equal(out.left, 0);
  assert.equal(out.stop, null);
  assert.equal(out.batchId, BATCH_ID);
});

test('collectBatch: no job file is null; a submitted job makes no createBatch; a batch that never ends is pending after waitMs, checked every 60 seconds; a later call collects', async () => {
  const w = workspace();
  const c = clock();
  assert.equal(await collect(w, c, fakeClient()), null);
  writeJob(w.evals, 'judge-cat', submittedJob(units2));
  let ended = false;
  const client = fakeClient({
    status: () => (ended ? { status: 'ended', counts: {} } : { status: 'in_progress', counts: {} }),
    results: { results: [succeeded('u0'), succeeded('u1')] },
  });
  const out = await collect(w, c, client, { waitMs: 3_600_000 });
  assert.equal(out.stop, 'pending');
  assert.equal(out.note, `batch ${BATCH_ID} pending: run the same command again to collect`);
  assert.equal(out.left, 2);
  assert.equal(countOf(client, 'getBatch'), 61);
  assert.deepEqual(c.sleeps, Array(60).fill(60_000));
  assert.equal(countOf(client, 'createBatch'), 0);
  assert.ok(existsSync(jobFile(w.evals, 'judge-cat')), 'the job stays');
  ended = true;
  const later = await collect(w, c, client, { waitMs: 3_600_000 });
  assert.equal(later.stop, null);
  assert.equal(later.collected, 2);
  assert.equal(existsSync(jobFile(w.evals, 'judge-cat')), false);
});

test('two interleaved runBatch of one name: one createBatch, the second is busy and the first job file is unchanged', async () => {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  let before = null;
  let after = null;
  let second = null;
  const client = fakeClient({
    status: { status: 'in_progress', counts: {} },
    onCreate: async () => {
      before = readFileSync(file, 'utf8');
      second = await run(w, c, client, { waitMs: 0 });
      after = readFileSync(file, 'utf8');
    },
  });
  const first = await run(w, c, client, { waitMs: 0 });
  assert.equal(first.stop, 'pending');
  assert.equal(second.stop, 'busy');
  assert.equal(second.note, `batch judge-cat: another run holds ${file}`);
  assert.equal(before, after);
  assert.equal(countOf(client, 'createBatch'), 1);
});

test('an errored and an expired result: errors 1 with its type, left 1; the job is done', async () => {
  const w = workspace();
  const c = clock();
  writeJob(w.evals, 'judge-cat', submittedJob(units2));
  const client = fakeClient({
    results: { results: [
      { id: 'u0', type: 'errored', errorType: 'invalid_request_error' },
      { id: 'u1', type: 'expired' },
    ] },
  });
  const out = await collect(w, c, client);
  assert.equal(out.errors, 1);
  assert.deepEqual(out.errorTypes, { invalid_request_error: 1 });
  assert.equal(out.left, 1);
  assert.equal(out.collected, 0);
  assert.equal(out.stop, null);
  assert.ok(existsSync(join(w.evals, 'batch', 'done', `judge-cat-${BATCH_ID}.json`)));
});

test('a result set without one id and with one unknown id: the missing one is left, the unknown one is ignored, the others are collected', async () => {
  const w = workspace();
  const c = clock();
  writeJob(w.evals, 'judge-cat', submittedJob([...units2, { id: 'u2', meta: { case: 'c2' } }]));
  const rec = recorder();
  const client = fakeClient({ results: { results: [succeeded('u2'), succeeded('zz'), succeeded('u0')] } });
  const out = await collect(w, c, client, { onResult: rec });
  assert.deepEqual(rec.seen.map((s) => s.meta.case).sort(), ['c0', 'c2']);
  assert.equal(out.collected, 2);
  assert.equal(out.left, 1);
  assert.equal(out.errors, 0);
});

test('with 1 USD left and three units of a 0.40 bound: two are sent, one is left, stop cap', async () => {
  const w = workspace({ cap: 1 });
  const c = clock();
  const client = fakeClient({ results: { results: [succeeded('u0'), succeeded('u1')] } });
  const units = [0, 1, 2].map((i) => ({ meta: { case: `c${i}` }, params: bigParams() }));
  const out = await run(w, c, client, { model: OPUS, units });
  assert.deepEqual(client.calls.find(([k]) => k === 'createBatch'), ['createBatch', 2]);
  assert.equal(out.collected, 2);
  assert.equal(out.left, 1);
  assert.equal(out.stop, 'cap');
  assert.equal(out.note, 'spend cap reached: 0.8 of 1 USD this week');
});

test('with no spend cap nothing is sent, the stop is no-cap, and no job file is made', async () => {
  const w = workspace({ cap: null });
  const c = clock();
  const client = fakeClient();
  const out = await run(w, c, client);
  assert.equal(out.stop, 'no-cap');
  assert.equal(out.note, `no spend cap: set "paidWeeklyCapUsd" in ${w.authFile}`);
  assert.equal(out.left, 2);
  assert.equal(client.calls.length, 0);
  assert.equal(existsSync(jobFile(w.evals, 'judge-cat')), false);
});

test('a ledger with a line that cannot be read: nothing is sent, the stop is cap, and the note names the ledger file', async () => {
  const w = workspace({ cap: 1 });
  const c = clock();
  writeFileSync(spendFile(w.authFile), 'not a ledger line\n');
  const client = fakeClient();
  const out = await run(w, c, client);
  assert.equal(out.stop, 'cap');
  assert.equal(out.note, `the spend ledger ${spendFile(w.authFile)} has a line that cannot be read: no paid call until it is repaired`);
  assert.equal(client.calls.length, 0);
  assert.equal(existsSync(jobFile(w.evals, 'judge-cat')), false);
});

test('a model that the price list does not have: error, nothing is sent', async () => {
  const w = workspace();
  const c = clock();
  const client = fakeClient();
  const out = await run(w, c, client, { model: 'claude-unlisted-0', units: [{ meta: { case: 'c0' }, params: { model: 'claude-unlisted-0', max_tokens: 1, messages: [] } }] });
  assert.equal(out.stop, 'error');
  assert.equal(out.note, 'batch judge-cat: no price for model claude-unlisted-0');
  assert.equal(client.calls.length, 0);
  assert.equal(existsSync(jobFile(w.evals, 'judge-cat')), false);
});

test('a create that answers unknown: the job stays submitting and the reserve stands; the next collect sends nothing; the job edited by hand is collected', async () => {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  const client = fakeClient({ create: { unknown: true } });
  const out = await run(w, c, client);
  const note = `batch judge-cat: a submit at ${new Date(START).toISOString()} has no recorded id. If another run of this command is still going, let it finish: until then the Console may not show the batch. Otherwise look for it in the Console: if it is there, set "batchId" and "state": "submitted" in ${file} and run this again; if it is not, remove ${file}`;
  assert.equal(out.stop, 'unknown');
  assert.equal(out.note, note);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).state, 'submitting');
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve']);

  const calls = client.calls.length;
  const again = await collect(w, c, client);
  assert.equal(again.stop, 'unknown');
  assert.equal(again.note, note);
  assert.equal(client.calls.length, calls);

  const job = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...job, state: 'submitted', batchId: 'msgbatch_hand' }), { mode: 0o600 });
  const rec = recorder();
  const fixed = fakeClient({ results: { results: [succeeded('u0'), succeeded('u1')] } });
  const collected = await collect(w, c, fixed, { onResult: rec });
  assert.equal(collected.stop, null);
  assert.equal(collected.collected, 2);
  assert.equal(fixed.calls.find(([k]) => k === 'getBatch')[1], 'msgbatch_hand');
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve', 'settle']);
  assert.ok(existsSync(join(w.evals, 'batch', 'done', 'judge-cat-msgbatch_hand.json')));
});

test('a create answered with a limit or an error: settled at 0, no job file is left', async () => {
  const cases = [
    ['judge-lim', { limit: true }, 'limit', LIMIT_NOTE],
    ['judge-err', { error: '400 invalid_request_error' }, 'error', 'batch judge-err: 400 invalid_request_error'],
  ];
  for (const [name, create, stop, note] of cases) {
    const w = workspace();
    const c = clock();
    const out = await run(w, c, fakeClient({ create }), { name });
    assert.equal(out.stop, stop, name);
    assert.equal(out.note, note, name);
    assert.equal(existsSync(jobFile(w.evals, name)), false, name);
    assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve', 'settle'], name);
    assert.equal(ledger(w)[1].usd, 0, name);
    assert.equal(capLeft({ authFile: w.authFile, now: c.now }).spent, 0, name);
  }
});

test('a getBatch error, and then an entry no longer in the chain: error, the job stays, and the note names the batch and the file', async () => {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  const out = await run(w, c, fakeClient({ status: { error: '500 api_error' } }));
  assert.equal(out.stop, 'error');
  assert.equal(out.note, `batch ${BATCH_ID}: 500 api_error. The job is kept in ${file}; remove it only if the Console no longer has the results`);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).state, 'submitted');

  const client = fakeClient();
  const gone = await collect(w, c, client, { chain: [] });
  assert.equal(gone.stop, 'error');
  assert.equal(gone.note, `batch ${BATCH_ID}: entry key is not in the credential chain. The job is kept in ${file}; remove it only if the Console no longer has the results`);
  assert.equal(client.calls.length, 0);
  assert.ok(existsSync(file));
});

test('a collect that stops after settle and before the move, run again: one settle line in all', async () => {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  const blocker = join(w.evals, 'batch', 'done');
  mkdirSync(join(w.evals, 'batch'), { recursive: true });
  writeFileSync(blocker, '');
  const results = { results: [succeeded('u0'), succeeded('u1')] };
  const first = await run(w, c, fakeClient({ results }));
  assert.equal(first.stop, 'error');
  assert.equal(first.note, `batch ${BATCH_ID}: cannot move the job to batch/done. The job is kept in ${file}; remove it only if the Console no longer has the results`);
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve', 'settle']);
  assert.ok(existsSync(file));

  rmSync(blocker);
  const second = await collect(w, c, fakeClient({ results }));
  assert.equal(second.stop, null);
  assert.equal(second.collected, 2);
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve', 'settle']);
  assert.equal(existsSync(file), false);
  assert.ok(existsSync(join(w.evals, 'batch', 'done', `judge-cat-${BATCH_ID}.json`)));
});

test('a second collect, with or without a new runBatch, finishes while the first collect waits: the first moves no job that is not its own', async () => {
  for (const resubmit of [true, false]) {
    const w = workspace();
    const c = clock();
    const file = jobFile(w.evals, 'judge-cat');
    const waiting = { status: 'in_progress', counts: {} };
    const results = { results: [succeeded('u0'), succeeded('u1')] };
    await run(w, c, fakeClient({ status: waiting }), { waitMs: 0 });
    let ended = false;
    let held = null;
    // Runs inside the first collect's wait: the batch ends, another command collects it and may submit the next one.
    const meanwhile = async (ms) => {
      await c.sleep(ms);
      ended = true;
      assert.equal((await collect(w, c, fakeClient({ results }))).collected, 2);
      if (!resubmit) return;
      await run(w, c, fakeClient({ create: { id: 'msgbatch_2' }, status: waiting }), { waitMs: 0 });
      held = readFileSync(file, 'utf8');
    };
    const slow = fakeClient({ status: () => (ended ? { status: 'ended', counts: {} } : waiting), results });
    const out = await collect(w, c, slow, { sleep: meanwhile });
    assert.equal(out.stop, null, `resubmit ${resubmit}`);
    assert.equal(out.collected, 2);
    if (resubmit) {
      assert.equal(JSON.parse(held).batchId, 'msgbatch_2');
      assert.ok(existsSync(file), 'the new job file stays');
      assert.equal(readFileSync(file, 'utf8'), held);
    } else {
      assert.equal(existsSync(file), false);
    }
    assert.deepEqual(readdirSync(join(w.evals, 'batch', 'done')), [`judge-cat-${BATCH_ID}.json`]);
    assert.deepEqual(ledger(w).map((r) => r.kind), resubmit ? ['reserve', 'settle', 'reserve'] : ['reserve', 'settle']);
  }
});

test('a job file that is empty, or not JSON: collect stops error and calls nothing; runBatch is busy and calls nothing; the file stays as it was', async () => {
  for (const text of ['', '{not json']) {
    const w = workspace();
    const c = clock();
    const file = jobFile(w.evals, 'judge-cat');
    writeJob(w.evals, 'judge-cat', text);
    const client = fakeClient();
    const got = await collect(w, c, client);
    assert.equal(got.stop, 'error', JSON.stringify(text));
    assert.equal(got.note, `batch judge-cat: ${file} cannot be read. Look for its batch in the Console before you remove it`);
    const ran = await run(w, c, client);
    assert.equal(ran.stop, 'busy', JSON.stringify(text));
    assert.equal(client.calls.length, 0);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
});

test('two succeeded results of which one has no usage: both reach onResult, the ledger has the reserve and no settle, and the job is done', async () => {
  const w = workspace();
  const c = clock();
  const rec = recorder();
  const client = fakeClient({ results: { results: [succeeded('u0'), { id: 'u1', type: 'succeeded', message: message('{}') }] } });
  const out = await run(w, c, client, { onResult: rec });
  assert.deepEqual(rec.seen.map((s) => s.meta.case).sort(), ['c0', 'c1']);
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve']);
  assert.equal(out.stop, null);
  assert.ok(existsSync(join(w.evals, 'batch', 'done', `judge-cat-${BATCH_ID}.json`)));
});

test('a reply whose usage is an empty object reaches onResult with no usd and no settle', async () => {
  const w = workspace();
  const c = clock();
  const rec = recorder();
  const client = fakeClient({ results: { results: [succeeded('u0', {})] } });
  const out = await run(w, c, client, { units: [unit(0)], onResult: rec });
  assert.equal(rec.seen.length, 1);
  assert.equal(rec.seen[0].usd, null);
  assert.deepEqual(rec.seen[0].usage, { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve']);
  assert.equal(out.collected, 1);
});

test('no paid entry cleared for session text, or none with an API key and no base URL: no-entry with the matching note', async () => {
  const uncleared = workspace({ sessions: false });
  const clearance = await run(uncleared, clock(), fakeClient());
  assert.equal(clearance.stop, 'no-entry');
  assert.equal(clearance.note, clearanceNote(uncleared.chain, uncleared.authFile));

  const proxied = workspace({ env: { ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'https://example.com' } });
  const none = await run(proxied, clock(), fakeClient());
  assert.equal(none.stop, 'no-entry');
  assert.equal(none.note, `no paid entry can run a batch: ${proxied.authFile} needs one with ANTHROPIC_API_KEY and no ANTHROPIC_BASE_URL`);
});

test('more units than one batch takes: 100,000 are sent and the rest are left', async () => {
  const w = workspace({ cap: 1000 });
  const c = clock();
  const client = fakeClient({ results: { results: Array.from({ length: 100_000 }, (_, i) => ({ id: `u${i}`, type: 'expired' })) } });
  const units = Array.from({ length: 100_001 }, () => ({ meta: {}, params: { model: HAIKU, max_tokens: 1, messages: [] } }));
  const out = await run(w, c, client, { units });
  assert.deepEqual(client.calls.find(([k]) => k === 'createBatch'), ['createBatch', 100_000]);
  assert.equal(out.left, 100_001);
  assert.equal(out.stop, null);
  assert.equal(out.note, null);
});

// Run A waits inside createBatch (a long retry-after) while `meanwhile` acts on its job file; A then gets `create`.
async function slowSubmit(create, meanwhile) {
  const w = workspace();
  const c = clock();
  const file = jobFile(w.evals, 'judge-cat');
  const client = fakeClient({
    create,
    status: { status: 'in_progress', counts: {} },
    onCreate: async () => {
      await c.sleep(600_000);
      await meanwhile({ w, c, file });
    },
  });
  const out = await run(w, c, client, { waitMs: 0 });
  return { w, c, file, client, out };
}

test('a submit that answers after its job file became another run\'s: the file is left as it is; with an id the stop is unknown and names the batch', async () => {
  // The other run: the file is removed as the note of a collect says, and the command is run again.
  const rerun = async ({ w, c, file }) => {
    assert.equal((await collect(w, c, fakeClient())).stop, 'unknown');
    rmSync(file);
    await run(w, c, fakeClient({ create: { id: 'msgbatch_2' }, status: { status: 'in_progress', counts: {} } }), { waitMs: 0 });
  };
  const notAJob = async ({ file }) => writeFileSync(file, '{not json');
  for (const meanwhile of [rerun, notAJob]) {
    let held = null;
    const { w, file, client, out } = await slowSubmit({ id: 'msgbatch_3' }, async (at) => {
      await meanwhile(at);
      held = readFileSync(at.file, 'utf8');
    });
    assert.equal(readFileSync(file, 'utf8'), held, meanwhile.name);
    assert.equal(out.stop, 'unknown');
    assert.equal(out.batchId, 'msgbatch_3');
    assert.equal(out.left, 2);
    assert.equal(out.note, `batch judge-cat: batch msgbatch_3 was created, but ${file} is now another run's. Look for batch msgbatch_3 in the Console; its reserve stands`);
    assert.equal(client.calls.length, 1, 'only the create');
    assert.equal(ledger(w).filter((r) => r.kind === 'settle').length, 0);
  }
});

test('a limit or an error answered after another run took the job file: the reserve is settled at 0 and the other job stays', async () => {
  const cases = [[{ limit: true }, 'limit'], [{ error: '400 invalid_request_error' }, 'error']];
  for (const [create, stop] of cases) {
    let held = null;
    const { w, file, out } = await slowSubmit(create, async (at) => {
      rmSync(at.file);
      await run(at.w, at.c, fakeClient({ create: { id: 'msgbatch_2' }, status: { status: 'in_progress', counts: {} } }), { waitMs: 0 });
      held = readFileSync(at.file, 'utf8');
    });
    assert.equal(out.stop, stop);
    assert.ok(existsSync(file), `${stop}: the other job stays`);
    assert.equal(readFileSync(file, 'utf8'), held);
    const [first, ...rest] = ledger(w);
    assert.deepEqual(rest.map((r) => r.kind), ['reserve', 'settle'], stop);
    assert.equal(rest[1].ref, first.ref);
    assert.equal(rest[1].usd, 0);
  }
});

test('a job file removed during the submit and not replaced is written again with the id, mode 0600', async () => {
  const { file, out } = await slowSubmit({ id: BATCH_ID }, async (at) => rmSync(at.file));
  assert.equal(out.stop, 'pending');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).batchId, BATCH_ID);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a unit with no result line, or one of an unknown type: the others are stored, it is left, and the reserve stands', async () => {
  const cases = [[succeeded('u0')], [succeeded('u0'), { id: 'u1', type: 'paused' }]];
  for (const results of cases) {
    const w = workspace();
    const c = clock();
    const rec = recorder();
    const out = await run(w, c, fakeClient({ results: { results } }), { onResult: rec });
    assert.deepEqual(rec.seen.map((s) => s.meta.case), ['c0']);
    assert.equal(out.collected, 1);
    assert.equal(out.left, 1);
    assert.equal(out.stop, null);
    assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve']);
    assert.ok(existsSync(join(w.evals, 'batch', 'done', `judge-cat-${BATCH_ID}.json`)));
  }
});

test('results with no line for any unit of the job: error, nothing reaches onResult, no settle, and the job stays', async () => {
  for (const results of [[], [succeeded('zz')]]) {
    const w = workspace();
    const c = clock();
    const file = jobFile(w.evals, 'judge-cat');
    const rec = recorder();
    const out = await run(w, c, fakeClient({ results: { results } }), { onResult: rec });
    assert.equal(out.stop, 'error');
    assert.equal(out.note, `batch ${BATCH_ID}: the results have no line for any of its units. The job is kept in ${file}; remove it only if the Console no longer has the results`);
    assert.equal(out.left, 2);
    assert.equal(rec.seen.length, 0);
    assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve']);
    assert.ok(existsSync(file));
    assert.equal(existsSync(join(w.evals, 'batch', 'done')), false);
  }
});

test('expired and canceled lines settle the batch', async () => {
  const w = workspace();
  const c = clock();
  const out = await run(w, c, fakeClient({ results: { results: [{ id: 'u0', type: 'expired' }, { id: 'u1', type: 'canceled' }] } }));
  assert.equal(out.left, 2);
  assert.equal(out.stop, null);
  assert.deepEqual(ledger(w).map((r) => r.kind), ['reserve', 'settle']);
  assert.equal(ledger(w)[1].usd, 0);
});

test('batchAnswer: ended on end_turn; value is the JSON object of the text blocks, null when it is not one', () => {
  assert.deepEqual(batchAnswer({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }] }), { ended: true, value: { a: 1 } });
  assert.deepEqual(batchAnswer({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"a":1}' }] }), { ended: false, value: { a: 1 } });
  assert.deepEqual(batchAnswer({ stop_reason: 'end_turn', content: [{ type: 'text', text: '[1]' }] }), { ended: true, value: null });
  assert.deepEqual(batchAnswer({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }), { ended: true, value: null });
  assert.deepEqual(batchAnswer(undefined), { ended: false, value: null });
});
