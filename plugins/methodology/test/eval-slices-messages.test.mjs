import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMessages } from '../cli/lib/eval-slices-messages.mjs';

const line = (type, id, content, extra = {}) => JSON.stringify({ type, message: { id, role: type, content }, ...extra });
const asst = (id, ...blocks) => line('assistant', id, blocks);
const user = (...blocks) => line('user', undefined, blocks);
const text = (t) => ({ type: 'text', text: t });
const use = (id, name = 'Bash') => ({ type: 'tool_use', id, name, input: {} });
const result = (id, content = 'ok') => ({ type: 'tool_result', tool_use_id: id, content });

function assertWellFormed(messages) {
  assert.ok(messages.length > 0);
  messages.forEach((m, i) => assert.equal(m.role, i % 2 === 0 ? 'user' : 'assistant'));
  assert.equal(messages[0].role, 'user');
  assert.equal(messages.at(-1).role, 'user');
  messages.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    const next = messages[i + 1].content;
    for (const b of m.content) {
      if (b.type === 'tool_use') assert.ok(next.some((r) => r.type === 'tool_result' && r.tool_use_id === b.id), `no result for ${b.id}`);
    }
  });
}

const FIXTURES = {
  merged: [user(text('go')), asst('m1', text('a')), asst('m1', use('t1')), user(result('t1')), asst('m2', text('done')), user(text('more'))],
  parallel: [user(text('go')), asst('m1', use('t1'), use('t2')), user(result('t2')), user(result('t1')), user(text('next'))],
  thinking: [
    user(text('go')),
    asst('m1', { type: 'thinking', thinking: 'x', signature: 's' }),
    asst('m2', { type: 'redacted_thinking', data: 'y' }, use('t1')),
    user(result('t1')),
    asst('m3', { type: 'thinking', thinking: 'z', signature: 's' }),
    user(text('go on')),
  ],
};

test('merges blocks repeated per message id', () => {
  const { messages, skipped } = toMessages([user(text('go')), asst('m1', text('a')), asst('m1', use('t1')), user(result('t1'))], 4);
  assert.equal(skipped, 0);
  assert.deepEqual(messages[1], { role: 'assistant', content: [text('a'), use('t1')] });
  assertWellFormed(messages);
});

test('pairs parallel tool uses', () => {
  const lines = [user(text('go')), asst('m1', use('t1'), use('t2')), user(result('t2', 'two')), user(result('t1', 'one'))];
  const { messages } = toMessages(lines, lines.length);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[2].content, [result('t1', 'one'), result('t2', 'two')]);
  assertWellFormed(messages);
});

test('drops thinking between tool calls', () => {
  const lines = FIXTURES.thinking;
  const { messages } = toMessages(lines, lines.length);
  assert.ok(!JSON.stringify(messages).includes('thinking'));
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(messages[1].content, [use('t1')]);
  assert.deepEqual(messages[2].content, [result('t1'), text('go on')]);
  assertWellFormed(messages);
});

test('keeps image blocks unchanged', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const res = result('t1', [text('shot'), img]);
  const lines = [user(text('go')), asst('m1', use('t1')), user(res)];
  const { messages } = toMessages(lines, lines.length);
  assert.deepEqual(messages[2].content[0], res);
});

test('drops unpaired tool blocks', () => {
  const lines = [user(text('go')), asst('m1', text('a'), use('t1')), user(result('t9')), asst('m2', use('t2')), user(text('next'))];
  const { messages } = toMessages(lines, lines.length);
  const dump = JSON.stringify(messages);
  assert.ok(!dump.includes('t1') && !dump.includes('t2') && !dump.includes('t9'));
  assert.ok(dump.includes('"a"'));
  assertWellFormed(messages);
});

test('alternates and ends on a user message', () => {
  for (const lines of Object.values(FIXTURES)) {
    const { messages } = toMessages(lines, lines.length);
    assertWellFormed(messages);
  }
  const lines = [...FIXTURES.merged, asst('m9', text('trailing'))];
  const { messages } = toMessages(lines, lines.length);
  assertWellFormed(messages);
  assert.ok(!JSON.stringify(messages).includes('trailing'));
});

test('counts malformed lines', () => {
  const lines = [user(text('go')), '{not json', 'null', asst('m1', text('a')), user(text('b')), '{later garbage'];
  const { messages, skipped } = toMessages(lines, 5);
  assert.equal(skipped, 2);
  assert.equal(messages.length, 3);
  assert.equal(toMessages(lines, 1).skipped, 0);
});

test('isMeta user lines are not messages', () => {
  const lines = [user(text('go')), line('user', undefined, [text('meta')], { isMeta: true }), asst('m1', text('a')), user(text('b'))];
  const { messages } = toMessages(lines, lines.length);
  assert.ok(!JSON.stringify(messages).includes('meta'));
  assertWellFormed(messages);
});

test('string user content becomes one text block', () => {
  const lines = [line('user', undefined, 'hello')];
  assert.deepEqual(toMessages(lines, 1).messages, [{ role: 'user', content: [text('hello')] }]);
});
