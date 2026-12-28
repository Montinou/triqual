import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JUDGE_TAIL_CHARS } from '../cli/lib/eval-slices-budget.mjs';
import { loadSliceJudge, renderTurn, renderTail, judgePair } from '../cli/lib/eval-slices-judge.mjs';

const SHIPPED = fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url));
const judge = { model: 'claude-opus-5-5', body: 'JUDGE BODY', hash: 'h' };
const A = [{ type: 'text', text: 'control turn alpha' }];
const B = [{ type: 'text', text: 'arm turn bravo' }];

// A fake call that answers from a queue and records the requests it saw.
const fakeCall = (...answers) => {
  const requests = [];
  const call = async (request) => {
    requests.push(request);
    const next = answers.shift();
    return typeof next === 'string' ? { response: { content: [{ type: 'text', text: next }] }, usd: 0.5 } : next;
  };
  return { call, requests };
};
const reply = (worse, newDefect) => JSON.stringify({ worse, newDefect });
const userText = (request) => request.messages[0].content.map((b) => b.text).join('');

test('both answers worse -> worse, usd summed', async () => {
  const { call } = fakeCall(reply(true, false), reply(true, false));
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call }), { verdict: 'worse', newDefect: false, usd: 1 });
});

test('both answers not worse -> not-worse', async () => {
  const { call } = fakeCall(reply(false, false), reply(false, false));
  const r = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: true, call });
  assert.equal(r.verdict, 'not-worse');
  assert.equal(r.newDefect, false);
});

test('answers that differ on worse -> tie', async () => {
  const { call } = fakeCall(reply(true, false), reply(false, false));
  assert.equal((await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call })).verdict, 'tie');
});

test('worse agreed but newDefect differing -> tie; newDefect true only when both say true', async () => {
  const split = fakeCall(reply(true, true), reply(true, false));
  const r = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: split.call });
  assert.equal(r.verdict, 'tie');
  assert.equal(r.newDefect, false);
  const both = fakeCall(reply(true, true), reply(true, true));
  const r2 = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: both.call });
  assert.deepEqual([r2.verdict, r2.newDefect], ['worse', true]);
});

test('the two requests present the turns in opposite orders, labeled A (control) and B (arm)', async () => {
  for (const swapFirst of [false, true]) {
    const { call, requests } = fakeCall(reply(false, false), reply(false, false));
    await judgePair({ judge, tail: 'THE TAIL', a: A, b: B, swapFirst, call });
    assert.equal(requests.length, 2);
    const [first, second] = requests.map(userText);
    const order = (t) => (t.indexOf('arm turn bravo') < t.indexOf('control turn alpha') ? 'B-first' : 'A-first');
    assert.equal(order(first), swapFirst ? 'B-first' : 'A-first');
    assert.equal(order(second), swapFirst ? 'A-first' : 'B-first');
    for (const t of [first, second]) {
      assert.match(t, /THE TAIL/);
      assert.match(t, /Turn A \(control\)/);
      assert.match(t, /Turn B \(arm\)/);
    }
    assert.equal(requests[0].model, 'claude-opus-5-5');
    assert.equal(requests[0].system, 'JUDGE BODY');
  }
});

test('a reply that is not the expected JSON -> { error } and nothing else', async () => {
  for (const bad of ['I think B is worse', '{"worse": "yes", "newDefect": false}', '{"worse": true}', '{not json}']) {
    const { call } = fakeCall(bad, reply(true, true));
    const r = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call });
    assert.deepEqual(Object.keys(r).sort(), ['error', 'usd'], bad);
    assert.equal(r.usd, 0.5, 'the unparsable first reply was priced and is reported');
    assert.equal(typeof r.error, 'string');
    assert.ok(!r.error.includes('I think'), 'the model text is not echoed');
  }
  const second = fakeCall(reply(true, true), 'nope');
  const r2 = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: second.call });
  assert.deepEqual(Object.keys(r2).sort(), ['error', 'usd']);
  assert.equal(r2.usd, 1, 'both priced replies count, the second one although it does not parse');
});

test('the answer is the first {...} of the text blocks, JSON in prose or a fence is read', async () => {
  const wrapped = { response: { content: [{ type: 'thinking', thinking: '{"worse": false}' }, { type: 'text', text: 'Verdict:\n```json\n' }, { type: 'text', text: '{"worse": true, "newDefect": false}\n```' }] }, usd: 0 };
  const { call } = fakeCall(wrapped, wrapped);
  assert.equal((await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call })).verdict, 'worse');
});

test('limit and error of call pass through; the second call is not made after a failure', async () => {
  const lim = fakeCall({ limit: true });
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: lim.call }), { limit: true, usd: 0 });
  assert.equal(lim.requests.length, 1);
  const err = fakeCall(reply(true, true), { error: 'status 500' });
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: err.call }), { error: 'status 500', usd: 0.5 });
});

test('a limit on the second call reports the usd of the first call, and no verdict', async () => {
  const { call } = fakeCall(reply(true, true), { limit: true });
  const r = await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call });
  assert.deepEqual(r, { limit: true, usd: 0.5 });
  assert.ok(!('verdict' in r));
});

test('an error on the first call reports usd 0; a priced reply with a malformed usd counts as 0', async () => {
  const first = fakeCall({ error: 'status 500' });
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: first.call }), { error: 'status 500', usd: 0 });
  const odd = fakeCall({ response: { content: [{ type: 'text', text: 'nope' }] }, usd: 'x' });
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call: odd.call }), { error: 'judge reply is not the expected JSON', usd: 0 });
});

test('renderTurn: text as is, tool_use as [tool: name] input capped at 4000 characters', () => {
  assert.equal(renderTurn('plain'), 'plain');
  assert.equal(renderTurn([{ type: 'text', text: 'hello' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }]),
    'hello\n[tool: Bash] {"command":"ls"}');
  const big = renderTurn([{ type: 'tool_use', name: 'Write', input: { content: 'x'.repeat(9000) } }]);
  assert.equal(big, `[tool: Write] ${JSON.stringify({ content: 'x'.repeat(9000) }).slice(0, 4000)}`);
});

test('renderTail: a 50 000-character prefix is cut to at most 30 000 characters and a key is redacted', () => {
  const key = `sk-ant-${'a1B2'.repeat(8)}`;
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'x'.repeat(50000) }] },
    { role: 'assistant', content: [{ type: 'text', text: `the key is ${key} done` }] },
  ];
  const tail = renderTail(messages);
  assert.ok(tail.length <= JUDGE_TAIL_CHARS, String(tail.length));
  assert.ok(!tail.includes('sk-ant-'));
  assert.match(tail, /\[redacted\]/);
  assert.match(tail, /done$/);
  assert.ok(renderTail(messages, 100).length <= 100);
});

test('renderTail: a key cut by the boundary leaves no fragment', () => {
  const key = `sk-ant-${'Zz9_'.repeat(8)}`;
  const text = `${'y'.repeat(200)}${key}${'z'.repeat(20)}`;
  const tail = renderTail([{ role: 'user', content: text }], 40);
  assert.ok(!tail.includes('Zz9_'));
});

test('loadSliceJudge of the shipped file: model, body and the SHA-256 of the whole file', () => {
  const j = loadSliceJudge(SHIPPED);
  assert.equal(j.model, 'claude-opus-5-5');
  assert.equal(j.hash, createHash('sha256').update(readFileSync(SHIPPED)).digest('hex'));
  assert.match(j.body, /"worse"/);
  assert.match(j.body, /"newDefect"/);
});

test('judgePair passes on the spend of a limit', async () => {
  const spend = new Error('spend stop');
  const { call } = fakeCall({ limit: true, spend });
  assert.deepEqual(await judgePair({ judge, tail: 't', a: A, b: B, swapFirst: false, call }), { limit: true, usd: 0, spend });
});

test('renderTail with clean: the whole rendering is cleaned before the cut, also a word after a line break in a tool input', () => {
  const clean = (t) => t.replace(/\bZelmira\b/g, 'Lucia');
  const messages = [
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { content: 'head\nZelmira' } }] },
    { role: 'user', content: 'Zelmira' },
  ];
  assert.equal(renderTail(messages, 1000, clean), 'ASSISTANT: [tool: Write] {"content":"head\\nLucia"}\n\nUSER: Lucia');
  assert.equal(renderTail(messages, 5, clean), 'Lucia');
  const seen = [];
  renderTail(messages, 3, (t) => { seen.push(t); return t; });
  assert.ok(seen.includes('ASSISTANT: [tool: Write] {"content":"head\\nZelmira"}\n\nUSER: Zelmira'), 'the whole rendering is cleaned, uncut');
});
