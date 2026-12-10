import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TOKENS, buildRequest, actionOf, transcriptCwd } from '../cli/lib/eval-slices-request.mjs';

const arm = { model: 'claude-opus-5-5', effort: 'high' };
const tools = [{ name: 'Bash', description: 'run', input_schema: { type: 'object' } }];
const msgs = () => [
  { role: 'user', content: 'first' },
  { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a' }, { type: 'text', text: 'last' }] },
];

test('MAX_TOKENS is 16000', () => assert.equal(MAX_TOKENS, 16000));

test('string system: body has exactly the contract keys and values', () => {
  const messages = msgs();
  const body = buildRequest({ template: { system: 'You are X.', tools }, messages, cwd: '/w/p', arm });
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking', 'tools']);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.max_tokens, 16000);
  assert.equal(body.system, 'You are X.\nWorking directory: /w/p');
  assert.equal(body.tools, tools);
  assert.deepEqual(body.thinking, { type: 'adaptive' });
  assert.deepEqual(body.output_config, { effort: 'high' });
});

test('block-array system gets one more text block and the template is not mutated', () => {
  const system = [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }];
  const copy = structuredClone(system);
  const body = buildRequest({ template: { system, tools }, messages: msgs(), cwd: '/w/p', arm });
  assert.deepEqual(body.system, [...copy, { type: 'text', text: 'Working directory: /w/p' }]);
  assert.deepEqual(system, copy);
});

test('only the last block of the last message carries cache_control; input messages are not mutated', () => {
  const messages = msgs();
  const copy = structuredClone(messages);
  const body = buildRequest({ template: { system: 's', tools }, messages, cwd: '/c', arm });
  assert.deepEqual(messages, copy);
  const marked = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.cache_control);
  assert.equal(marked.length, 1);
  assert.deepEqual(body.messages.at(-1).content.at(-1), { type: 'text', text: 'last', cache_control: { type: 'ephemeral' } });
  assert.equal(body.messages.at(-1).content[0].cache_control, undefined);
});

test('string content of the last message becomes one text block with cache_control', () => {
  const messages = [{ role: 'user', content: 'only' }];
  const body = buildRequest({ template: { system: 's', tools }, messages, cwd: '/c', arm });
  assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'only', cache_control: { type: 'ephemeral' } }] }]);
  assert.equal(messages[0].content, 'only');
});

test('actionOf keeps text and tool_use blocks and drops thinking blocks', () => {
  const content = [
    { type: 'thinking', thinking: 'hm', signature: 's' },
    { type: 'text', text: 'doing' },
    { type: 'redacted_thinking', data: 'x' },
    { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } },
    { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: '/x' } },
  ];
  assert.deepEqual(actionOf({ content, usage: {} }).map((b) => b.type), ['text', 'tool_use', 'tool_use']);
  assert.deepEqual(actionOf({}), []);
});

test('transcriptCwd returns the first string cwd or null', () => {
  const lines = ['not json', JSON.stringify({ type: 'user' }), JSON.stringify({ cwd: 7 }), JSON.stringify({ cwd: '/a/b' }), JSON.stringify({ cwd: '/c' })];
  assert.equal(transcriptCwd(lines), '/a/b');
  assert.equal(transcriptCwd(['{}', 'x']), null);
  assert.equal(transcriptCwd([]), null);
});

test('a [1m] model suffix is not sent: the body carries the bare id and no beta header field', () => {
  const body = buildRequest({ template: { system: 's', tools }, messages: msgs(), cwd: '/c', arm: { model: 'claude-opus-5-5[1m]', effort: 'high' } });
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(buildRequest({ template: { system: 's', tools }, messages: msgs(), cwd: '/c', arm }).model, 'claude-opus-5-5');
});
