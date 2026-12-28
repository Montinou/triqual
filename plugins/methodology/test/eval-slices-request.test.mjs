import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_TOKENS, buildRequest, actionOf, cleanMessages, messageCleaner, transcriptCwd } from '../cli/lib/eval-slices-request.mjs';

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

const evalsWith = (names) => {
  const evals = mkdtempSync(join(tmpdir(), 'slices-request-'));
  mkdirSync(join(evals, 'review'));
  writeFileSync(join(evals, 'review', 'names.txt'), names);
  return evals;
};

test('messageCleaner redacts credentials and replaces listed names, one word of one included; no list cleans the rest', () => {
  const clean = messageCleaner(evalsWith('Zelmira Quintanar\n'));
  assert.equal(clean('SAMPLE_TOKEN_PLACEHOLDER=placeholder-value-0000000000'), 'SAMPLE_TOKEN_PLACEHOLDER=[redacted]');
  const one = clean('Zelmira said yes');
  assert.ok(!one.includes('Zelmira'), one);
  assert.match(one, / said yes$/);
  const none = messageCleaner(mkdtempSync(join(tmpdir(), 'slices-request-')));
  assert.equal(none('Zelmira said yes'), 'Zelmira said yes');
});

test('messageCleaner reads the names list once and throws when it cannot be read', () => {
  const evals = evalsWith('Zelmira Quintanar\n');
  const clean = messageCleaner(evals);
  writeFileSync(join(evals, 'review', 'names.txt'), '');
  assert.ok(!clean('Zelmira').includes('Zelmira'));
  const broken = mkdtempSync(join(tmpdir(), 'slices-request-'));
  mkdirSync(join(broken, 'review', 'names.txt'), { recursive: true });
  assert.throws(() => messageCleaner(broken));
});

test('cleanMessages cleans every string and tool input key but what the API pairs or decodes, and does not change its input', () => {
  const clean = (t) => `clean:${t}`;
  const source = { type: 'base64', media_type: 'image/png', data: 'aGk=' };
  const messages = [
    { role: 'user', content: 'plain' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: { id: 'a', name: 'b', type: 'c', source: 'd', deep: [{ role: 'e', tool_use_id: 'f', n: 1, on: true, no: null }] } }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'tu1', is_error: false, content: [{ type: 'text', text: 'out' }, { type: 'image', source }] },
      { type: 'text', text: 'last', cache_control: { type: 'ephemeral' } },
    ] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'done' }] },
  ];
  const copy = structuredClone(messages);
  const out = cleanMessages(messages, clean);
  assert.deepEqual(messages, copy);
  assert.deepEqual(out, [
    { role: 'user', content: 'clean:plain' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: { 'clean:id': 'clean:a', 'clean:name': 'clean:b', 'clean:type': 'clean:c', 'clean:source': 'clean:d', 'clean:deep': [{ 'clean:role': 'clean:e', 'clean:tool_use_id': 'clean:f', 'clean:n': 1, 'clean:on': true, 'clean:no': null }] } }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'tu1', is_error: false, content: [{ type: 'text', text: 'clean:out' }, { type: 'image', source }] },
      { type: 'text', text: 'clean:last', cache_control: { type: 'ephemeral' } },
    ] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'clean:done' }] },
  ]);
});

const cleanedInput = (input, clean) => cleanMessages([{ role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input }] }], clean)[0].content[0].input;

test('cleanMessages redacts a tool input value that only its key names, at any depth', () => {
  const clean = messageCleaner(evalsWith(''));
  const fields = { SAMPLE_TOKEN_PLACEHOLDER: 'placeholder-value-0000000000' };
  const redacted = { SAMPLE_TOKEN_PLACEHOLDER: '[redacted]' };
  assert.deepEqual(cleanedInput({ ...fields, env: fields, list: [fields] }, clean), { ...redacted, env: redacted, list: [redacted] });
});

test('cleanMessages keeps what a value cleaned alone loses, and redacts it when the pair does not split at the key', () => {
  assert.deepEqual(cleanedInput({ k: 'v' }, (t) => (t === 'v' ? 'V' : t)), { k: 'V' });
  assert.deepEqual(cleanedInput({ k: 'v' }, (t) => t.replace('k: ', 'gone ')), { k: '[redacted]' });
});

test('cleanMessages keeps every entry when two keys of a tool input clean to the same key', () => {
  const clean = (t) => t.replace(/^k\d/, 'k');
  assert.deepEqual(cleanedInput({ k1: 'a', k2: 'b', k3: 3 }, clean), { k: 'a', 'k (2)': 'b', 'k (3)': 3 });
});
