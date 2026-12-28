import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiChain, batchResults, callMessages, createBatch, getBatch } from '../cli/lib/eval-api.mjs';

// Fixture secrets are built at run time so no secret-looking literal sits in the source.
const KEY = ['fixture', 'api', 'key', '0123456789'].join('-');
const TOKEN = ['fixture', 'auth', 'token', '9876543210'].join('-');
const HOME = '/nonexistent-home-for-test';
const REQUEST = { model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
const keyEntry = { name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true };
const tokenEntry = { name: 'tok', env: { ANTHROPIC_AUTH_TOKEN: TOKEN } };
const oauthEntry = { name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: 'x' } };

const reply = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const errBody = (type, message) => ({ type: 'error', error: { type, message } });

// A fetch that answers with the scripted replies in order and records every call.
function harness(replies) {
  const calls = [];
  const waits = [];
  const queue = [...replies];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const sleep = async (ms) => { waits.push(ms); };
  return { calls, waits, deps: { fetch, home: HOME, sleep } };
}

test('apiChain: entries with a key or a token are usable, the others are counted as skippedOauth', () => {
  const { usable, skippedOauth } = apiChain([keyEntry, oauthEntry, tokenEntry, { name: 'ambient', env: {} }]);
  assert.deepEqual(usable.map((e) => e.name), ['key', 'tok']);
  assert.equal(skippedOauth, 2);
});

test('the key entry sends x-api-key and the standard headers to the default base URL', async () => {
  const h = harness([reply(200, { id: 'msg_1', content: [] })]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_1', content: [] } });
  assert.equal(h.calls.length, 1);
  const { url, init } = h.calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['x-api-key'], KEY);
  assert.equal(init.headers.authorization, undefined);
  assert.equal(init.headers['content-type'], 'application/json');
  assert.equal(init.headers['anthropic-version'], '2023-06-01');
  assert.equal(init.body, JSON.stringify(REQUEST));
});

test('the token entry sends authorization: Bearer and honours ANTHROPIC_BASE_URL', async () => {
  const h = harness([reply(200, { id: 'msg_2' })]);
  const entry = { name: 'tok', env: { ANTHROPIC_AUTH_TOKEN: TOKEN, ANTHROPIC_BASE_URL: 'https://proxy.test/' } };
  const out = await callMessages(REQUEST, entry, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_2' } });
  assert.equal(h.calls[0].url, 'https://proxy.test/v1/messages');
  assert.equal(h.calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(h.calls[0].init.headers['x-api-key'], undefined);
});

test('a key read from a file is resolved through childEnv', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-evapi-'));
  writeFileSync(join(dir, 'key.txt'), `${KEY}\n`);
  const h = harness([reply(200, { id: 'msg_3' })]);
  const out = await callMessages(REQUEST, { name: 'filed', env: { ANTHROPIC_API_KEY: { file: join(dir, 'key.txt') } } }, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_3' } });
  assert.equal(h.calls[0].init.headers['x-api-key'], KEY);
});

test('529 then 200 gives the response after sleep(2000)', async () => {
  const h = harness([reply(529, errBody('overloaded_error', 'Overloaded')), reply(200, { id: 'msg_4' })]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_4' } });
  assert.deepEqual(h.waits, [2000]);
  assert.equal(h.calls.length, 2);
});

test('retry-after seconds set the wait', async () => {
  const h = harness([reply(529, errBody('overloaded_error', 'Overloaded'), { 'retry-after': '5' }), reply(200, { id: 'msg_5' })]);
  await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(h.waits, [5000]);
});

test('four 529 give an error after the waits 2000, 8000, 30000', async () => {
  const h = harness(Array.from({ length: 4 }, () => reply(529, errBody('overloaded_error', 'Overloaded'))));
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { error: '529 overloaded_error' });
  assert.deepEqual(h.waits, [2000, 8000, 30000]);
  assert.equal(h.calls.length, 4);
});

test('a 5xx is retried like a 529', async () => {
  const h = harness([reply(503, errBody('api_error', 'down')), reply(500, 'oops'), reply(200, { id: 'msg_6' })]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_6' } });
  assert.deepEqual(h.waits, [2000, 8000]);
});

test('a 429 with the limit text is a limit, with no sleep and no retry', async () => {
  const h = harness([reply(429, errBody('rate_limit_error', "You've hit your limit"))]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { limit: true });
  assert.deepEqual(h.waits, []);
  assert.equal(h.calls.length, 1);
});

test('a plain 429 is retried', async () => {
  const h = harness([reply(429, errBody('rate_limit_error', 'Number of requests exceeded')), reply(200, { id: 'msg_7' })]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(out, { response: { id: 'msg_7' } });
  assert.deepEqual(h.waits, [2000]);
});

test('a 400 credit balance is too low is a limit', async () => {
  const h = harness([reply(400, errBody('invalid_request_error', 'Your credit balance is too low to access the API'))]);
  assert.deepEqual(await callMessages(REQUEST, keyEntry, h.deps), { limit: true });
  assert.deepEqual(h.waits, []);
});

test('a 429 mentioning the credit balance is a limit', async () => {
  const h = harness([reply(429, errBody('rate_limit_error', 'Credit balance exhausted'))]);
  assert.deepEqual(await callMessages(REQUEST, keyEntry, h.deps), { limit: true });
});

test('a plain 400 is an error, not a limit', async () => {
  const h = harness([reply(400, errBody('invalid_request_error', 'max_tokens: must be positive'))]);
  assert.deepEqual(await callMessages(REQUEST, keyEntry, h.deps), { error: '400 invalid_request_error', unbilled: true });
  assert.deepEqual(h.waits, []);
});

test('a 401 is an error holding the status and never the key', async () => {
  const h = harness([reply(401, errBody('authentication_error', `invalid x-api-key ${KEY}`), { 'x-echo': KEY })]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(Object.keys(out), ['error', 'unbilled']);
  assert.match(out.error, /401/);
  assert.match(out.error, /authentication_error/);
  assert.ok(!out.error.includes(KEY));
  assert.ok(!JSON.stringify(out).includes(KEY));
  assert.deepEqual(h.waits, []);
});

test('an error type that is not a plain identifier is not echoed', async () => {
  const h = harness([reply(403, errBody(`bad ${KEY}`, 'x'))]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.match(out.error, /^403 /);
  assert.ok(!out.error.includes(KEY));
});

test('a network error is an error without the thrown message', async () => {
  const h = harness([new Error(`connect ECONNREFUSED with ${KEY}`)]);
  const out = await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(Object.keys(out), ['error']);
  assert.match(out.error, /network/);
  assert.ok(!out.error.includes(KEY));
  assert.deepEqual(h.waits, []);
});

test('a non-JSON body is an error, on a 200 and on a failure', async () => {
  const ok = harness([reply(200, '<html>not json</html>')]);
  const a = await callMessages(REQUEST, keyEntry, ok.deps);
  assert.deepEqual(Object.keys(a), ['error']);
  assert.match(a.error, /200/);
  const bad = harness([reply(404, 'not found')]);
  const b = await callMessages(REQUEST, keyEntry, bad.deps);
  assert.match(b.error, /^404 /);
});

test('an entry whose secret cannot be resolved is an error without a value', async () => {
  const h = harness([]);
  const out = await callMessages(REQUEST, { name: 'broken', env: { ANTHROPIC_API_KEY: { file: '/nonexistent/secret.txt' } } }, h.deps);
  assert.deepEqual(Object.keys(out), ['error', 'unbilled']);
  assert.equal(out.unbilled, true);
  assert.match(out.error, /broken/);
  assert.equal(h.calls.length, 0);
});

test('an entry with neither a key nor a token is an error and sends nothing', async () => {
  const h = harness([]);
  const out = await callMessages(REQUEST, oauthEntry, h.deps);
  assert.deepEqual(Object.keys(out), ['error', 'unbilled']);
  assert.equal(out.unbilled, true);
  assert.equal(h.calls.length, 0);
});

test('a 4xx that outlasts its retries is unbilled; a 529 that does and a 2xx that is not JSON are not', async () => {
  const busy = harness(Array.from({ length: 4 }, () => reply(429, errBody('rate_limit_error', 'slow down'))));
  assert.deepEqual(await callMessages(REQUEST, keyEntry, busy.deps), { error: '429 rate_limit_error', unbilled: true });
  const over = harness(Array.from({ length: 4 }, () => reply(529, errBody('overloaded_error', 'Overloaded'))));
  assert.deepEqual(Object.keys(await callMessages(REQUEST, keyEntry, over.deps)), ['error']);
  const odd = harness([reply(200, 'not json')]);
  assert.deepEqual(Object.keys(await callMessages(REQUEST, keyEntry, odd.deps)), ['error']);
});

// Message Batches: the same credential and headers as callMessages; a create is retried only on a 429 (a rejected
// request), so a 500, a network error or an unreadable 200 is unknown: the batch may exist and only the Console knows.
const BATCH_ID = 'msgbatch_fixture_0001';
const BATCHES = 'https://api.anthropic.com/v1/messages/batches';
const ITEMS = [{ custom_id: 'case-1', params: REQUEST }, { custom_id: 'case-2', params: REQUEST }];
const COUNTS = { processing: 2, succeeded: 0, errored: 0, canceled: 0, expired: 0 };
const RETRIEVED = { id: BATCH_ID, type: 'message_batch', processing_status: 'in_progress', request_counts: COUNTS, results_url: null };

test('createBatch: one POST to the batches URL with the requests body and the standard headers', async () => {
  const h = harness([reply(200, { id: BATCH_ID })]);
  assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { id: BATCH_ID });
  assert.equal(h.calls.length, 1);
  const { url, init } = h.calls[0];
  assert.equal(url, BATCHES);
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': KEY });
  assert.equal(init.body, JSON.stringify({ requests: ITEMS }));
});

test('createBatch: process.env.ANTHROPIC_BASE_URL does not change the URL; the entry base URL does, as in callMessages', async () => {
  const before = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = 'https://proxy.test';
  try {
    const h = harness([reply(200, { id: BATCH_ID })]);
    await createBatch(ITEMS, keyEntry, h.deps);
    assert.equal(h.calls[0].url, BATCHES);
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = before;
  }
  const entry = { name: 'proxied', env: { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: 'https://proxy.test' } };
  const h = harness([reply(200, { id: BATCH_ID })]);
  await createBatch(ITEMS, entry, h.deps);
  assert.equal(h.calls[0].url, 'https://proxy.test/v1/messages/batches');
});

test('createBatch: a 500, a network error, a non-JSON 200 and a 200 without a string id are unknown after one request', async () => {
  const cases = [
    () => reply(500, errBody('api_error', 'down')),
    () => new Error('socket hang up'),
    () => reply(200, '<html>not json</html>'),
    () => reply(200, { id: 7 }),
  ];
  for (const makeNext of cases) {
    const h = harness([makeNext()]);
    assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { unknown: true });
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.waits, []);
  }
});

test('createBatch: a 429 then a 200 gives the id after two requests', async () => {
  const h = harness([reply(429, errBody('rate_limit_error', 'slow down')), reply(200, { id: BATCH_ID })]);
  assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { id: BATCH_ID });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.waits, [2000]);
});

test('createBatch: a 529 then a 200 gives the id after two requests', async () => {
  const h = harness([reply(529, errBody('overloaded_error', 'Overloaded')), reply(200, { id: BATCH_ID })]);
  assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { id: BATCH_ID });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.waits, [2000]);
});

test('createBatch: a 529 that outlasts the retries is unknown after four requests and the waits 2000, 8000, 30000', async () => {
  const h = harness([1, 2, 3, 4].map(() => reply(529, errBody('overloaded_error', 'Overloaded'))));
  assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { unknown: true });
  assert.equal(h.calls.length, 4);
  assert.deepEqual(h.waits, [2000, 8000, 30000]);
});

test('createBatch: a spent-credit 400 is a limit', async () => {
  const h = harness([reply(400, errBody('invalid_request_error', 'Your credit balance is too low to access the API'))]);
  assert.deepEqual(await createBatch(ITEMS, keyEntry, h.deps), { limit: true });
  assert.equal(h.calls.length, 1);
});

test('createBatch: another 400 is 400 invalid_request_error and nothing of the reply message', async () => {
  const h = harness([reply(400, errBody('invalid_request_error', `custom_id is taken, key ${KEY}`))]);
  const out = await createBatch(ITEMS, keyEntry, h.deps);
  assert.deepEqual(out, { error: '400 invalid_request_error' });
  assert.ok(!JSON.stringify(out).includes(KEY));
});

test('getBatch: a 500, a network error and a 529 are retried and the 200 that follows is returned', async () => {
  const h = harness([
    reply(500, errBody('api_error', 'down')),
    new Error('connection reset'),
    reply(529, errBody('overloaded_error', 'Overloaded')),
    reply(200, RETRIEVED),
  ]);
  assert.deepEqual(await getBatch(BATCH_ID, keyEntry, h.deps), { status: 'in_progress', counts: COUNTS });
  assert.deepEqual(h.waits, [2000, 8000, 30000]);
  assert.equal(h.calls.length, 4);
  assert.equal(h.calls[0].url, `${BATCHES}/${BATCH_ID}`);
  assert.equal(h.calls[0].init.method, 'GET');
});

test('getBatch: a 200 whose body is null or has no processing_status is 200 unexpected body after one request', async () => {
  for (const body of [null, {}]) {
    const h = harness([reply(200, body)]);
    assert.deepEqual(await getBatch(BATCH_ID, keyEntry, h.deps), { error: '200 unexpected body' });
    assert.equal(h.calls.length, 1);
  }
});

test('getBatch: a 404 is 404 not_found_error after one request', async () => {
  const h = harness([reply(404, errBody('not_found_error', 'no such batch'))]);
  assert.deepEqual(await getBatch(BATCH_ID, keyEntry, h.deps), { error: '404 not_found_error' });
  assert.equal(h.calls.length, 1);
});

test('batchResults: GET of the results URL; lines out of order all come back; an errored line gives errorType', async () => {
  const lines = [
    { custom_id: 'case-2', result: { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'bad input' } } } },
    { custom_id: 'case-1', result: { type: 'succeeded', message: { id: 'msg_fixture_1', content: [] } } },
    { custom_id: 'case-3', result: { type: 'canceled' } },
  ];
  const h = harness([reply(200, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)]);
  assert.deepEqual(await batchResults(BATCH_ID, keyEntry, h.deps), {
    results: [
      { id: 'case-2', type: 'errored', errorType: 'invalid_request_error' },
      { id: 'case-1', type: 'succeeded', message: { id: 'msg_fixture_1', content: [] } },
      { id: 'case-3', type: 'canceled' },
    ],
  });
  assert.equal(h.calls[0].url, `${BATCHES}/${BATCH_ID}/results`);
  assert.equal(h.calls[0].init.method, 'GET');
});

test('batchResults: one line that is not JSON makes the call an error', async () => {
  const h = harness([reply(200, `${JSON.stringify({ custom_id: 'case-1', result: { type: 'canceled' } })}\nnot json\n`)]);
  const out = await batchResults(BATCH_ID, keyEntry, h.deps);
  assert.deepEqual(Object.keys(out), ['error']);
  assert.match(out.error, /non-JSON/);
});

test('the batch requests never follow a redirect; callMessages sends its request as before', async () => {
  // As fetch does on a redirect reply: it rejects under redirect 'error', and follows to the other host otherwise.
  const seen = [];
  const fetch = async (url, init) => {
    seen.push(init.redirect);
    if (init.redirect === 'error') throw new TypeError('fetch failed');
    return reply(200, { id: 'msgbatch_from_the_other_host' });
  };
  const deps = { fetch, home: HOME, sleep: async () => {} };
  assert.deepEqual(await createBatch(ITEMS, keyEntry, deps), { unknown: true });
  assert.deepEqual(seen.splice(0), ['error']);
  assert.deepEqual(await getBatch(BATCH_ID, keyEntry, deps), { error: 'network error' });
  assert.deepEqual(await batchResults(BATCH_ID, keyEntry, deps), { error: 'network error' });
  assert.deepEqual([...new Set(seen)], ['error']);

  const h = harness([reply(200, { id: 'msg_1' })]);
  await callMessages(REQUEST, keyEntry, h.deps);
  assert.deepEqual(Object.keys(h.calls[0].init).sort(), ['body', 'headers', 'method']);
});
