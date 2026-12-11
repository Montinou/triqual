// Tests for lib/eval-slices-recorder.mjs: the loopback recorder. Every test binds an ephemeral port on 127.0.0.1 and talks to it with node:http.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { startRecorder, MAX_BODY } from '../cli/lib/eval-slices-recorder.mjs';

const ROLE = 'review-fixer';
const ROLE_BODY = 'You are the review fixer. Fix only what the review names.';
const AGENT_PROMPT = 'fix the findings';

function send(url, { method = 'POST', path = '/v1/messages', body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : body === undefined ? '' : JSON.stringify(body);
    const req = http.request(url + path, { method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function parseSse(text) {
  return text.split('\n\n').filter(Boolean).map((block) => {
    const lines = block.split('\n');
    const event = lines.find((l) => l.startsWith('event: ')).slice(7);
    const data = JSON.parse(lines.find((l) => l.startsWith('data: ')).slice(6));
    return { event, data };
  });
}

const AGENT_TOOL = { name: 'Agent', description: 'dispatch', input_schema: { type: 'object' } };

async function withRecorder(fn) {
  const rec = await startRecorder({ role: ROLE, roleBody: ROLE_BODY, agentPrompt: AGENT_PROMPT });
  try { await fn(rec); } finally { await rec.close(); }
}

test('a streamed main request with an Agent tool gets the scripted dispatch as SSE', async () => {
  await withRecorder(async (rec) => {
    assert.match(rec.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await send(rec.url, { path: '/v1/messages?beta=true', body: { model: 'm', stream: true, system: 'main', tools: [AGENT_TOOL], messages: [] } });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^text\/event-stream/);
    const events = parseSse(res.text);
    assert.deepEqual(events.map((e) => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    const start = events[1].data.content_block;
    assert.equal(start.type, 'tool_use');
    assert.equal(start.name, 'Agent');
    assert.equal(events[2].data.delta.type, 'input_json_delta');
    assert.deepEqual(JSON.parse(events[2].data.delta.partial_json), { subagent_type: 'roles:review-fixer', description: 'capture', prompt: AGENT_PROMPT });
    assert.equal(events[4].data.delta.stop_reason, 'tool_use');
    assert.equal(rec.captured(), null);
  });
});

test('the dispatch uses the Task tool name when that is the tool offered', async () => {
  await withRecorder(async (rec) => {
    const res = await send(rec.url, { body: { stream: false, tools: [{ name: 'Read' }, { name: 'Task' }], messages: [] } });
    const msg = JSON.parse(res.text);
    assert.equal(msg.stop_reason, 'tool_use');
    assert.equal(msg.content[0].type, 'tool_use');
    assert.equal(msg.content[0].name, 'Task');
    assert.equal(msg.content[0].input.subagent_type, 'roles:review-fixer');
  });
});

test('a non-streamed side call gets an empty end_turn JSON message', async () => {
  await withRecorder(async (rec) => {
    const res = await send(rec.url, { body: { model: 'm', system: 'title generator', messages: [] } });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    const msg = JSON.parse(res.text);
    assert.equal(msg.type, 'message');
    assert.equal(msg.role, 'assistant');
    assert.equal(msg.stop_reason, 'end_turn');
    assert.deepEqual(msg.content, [{ type: 'text', text: '' }]);
    assert.equal(rec.captured(), null);
  });
});

test('a streamed side call gets an empty text stream', async () => {
  await withRecorder(async (rec) => {
    const res = await send(rec.url, { body: { stream: true, system: 'x', messages: [] } });
    const events = parseSse(res.text);
    assert.equal(events[1].data.content_block.type, 'text');
    assert.equal(events[2].data.delta.type, 'text_delta');
    assert.equal(events[4].data.delta.stop_reason, 'end_turn');
  });
});

test('a subagent request carrying the role body is recorded exactly, first one wins', async () => {
  await withRecorder(async (rec) => {
    const system = [{ type: 'text', text: 'prefix ' }, { type: 'text', text: `${ROLE_BODY} and more`, cache_control: { type: 'ephemeral' } }];
    const tools = [{ name: 'Read', input_schema: { type: 'object', properties: { p: { type: 'string' } } } }, { name: 'Edit' }];
    const res = await send(rec.url, { body: { stream: true, system, tools, messages: [{ role: 'user', content: 'go' }] } });
    assert.equal(res.status, 200);
    assert.equal(parseSse(res.text)[4].data.delta.stop_reason, 'end_turn');
    assert.deepEqual(rec.captured(), { system, tools });
    await send(rec.url, { body: { system: `later ${ROLE_BODY}`, tools: [{ name: 'Other' }], messages: [] } });
    assert.deepEqual(rec.captured(), { system, tools });
    assert.equal(rec.requests(), 2);
  });
});

test('a string system holding the role body is recorded too', async () => {
  await withRecorder(async (rec) => {
    const system = `x ${ROLE_BODY}`;
    await send(rec.url, { body: { system, tools: [], messages: [] } });
    assert.deepEqual(rec.captured(), { system, tools: [] });
  });
});

test('a second main request with tools gets end_turn once the dispatch was sent', async () => {
  await withRecorder(async (rec) => {
    const body = { system: 'main', tools: [AGENT_TOOL], messages: [] };
    assert.equal(JSON.parse((await send(rec.url, { body })).text).stop_reason, 'tool_use');
    const second = JSON.parse((await send(rec.url, { body })).text);
    assert.equal(second.stop_reason, 'end_turn');
    assert.equal(second.content[0].type, 'text');
  });
});

test('a malformed JSON body is a 400 and is not counted', async () => {
  await withRecorder(async (rec) => {
    const res = await send(rec.url, { raw: '{not json' });
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.text).type, 'error');
    assert.equal((await send(rec.url, { raw: '[1]' })).status, 400);
    assert.equal(rec.requests(), 0);
  });
});

test('count_tokens answers a fixed count; other routes and methods are 404 JSON', async () => {
  await withRecorder(async (rec) => {
    const count = await send(rec.url, { path: '/v1/messages/count_tokens?x=1', body: { messages: [] } });
    assert.deepEqual(JSON.parse(count.text), { input_tokens: 1 });
    for (const [method, path] of [['POST', '/v1/other'], ['GET', '/v1/messages'], ['GET', '/']]) {
      const res = await send(rec.url, { method, path, body: method === 'POST' ? {} : undefined });
      assert.equal(res.status, 404);
      assert.equal(JSON.parse(res.text).type, 'error');
    }
  });
});

test('a body over MAX_BODY is a 413', async () => {
  assert.equal(MAX_BODY, 16 * 1024 * 1024);
  await withRecorder(async (rec) => {
    const url = new URL(rec.url);
    const status = await new Promise((resolve, reject) => {
      const sock = net.connect(Number(url.port), '127.0.0.1');
      let seen = '';
      sock.on('data', (d) => { seen += d.toString('latin1'); const m = /^HTTP\/1\.1 (\d+)/.exec(seen); if (m) { resolve(Number(m[1])); sock.destroy(); } });
      sock.on('error', () => { if (!/^HTTP\/1\.1 \d+/.test(seen)) reject(new Error('no response')); });
      sock.write(`POST /v1/messages HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${MAX_BODY + 1}\r\n\r\n`);
    });
    assert.equal(status, 413);
    assert.equal(rec.requests(), 0);
  });
});

test('a chunked body that grows past MAX_BODY is a 413', async () => {
  await withRecorder(async (rec) => {
    const url = new URL(rec.url);
    const status = await new Promise((resolve, reject) => {
      const sock = net.connect(Number(url.port), '127.0.0.1');
      let seen = '';
      sock.on('data', (d) => { seen += d.toString('latin1'); const m = /^HTTP\/1\.1 (\d+)/.exec(seen); if (m) { resolve(Number(m[1])); sock.destroy(); } });
      sock.on('error', () => { if (!/^HTTP\/1\.1 \d+/.test(seen)) reject(new Error('no response')); });
      sock.write('POST /v1/messages HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n');
      const chunk = Buffer.alloc(1024 * 1024, 0x61);
      const head = Buffer.from(`${chunk.length.toString(16)}\r\n`);
      let sent = 0;
      const pump = () => {
        while (sent <= MAX_BODY + chunk.length && !sock.destroyed) {
          sent += chunk.length;
          if (!sock.write(Buffer.concat([head, chunk, Buffer.from('\r\n')]))) { sock.once('drain', pump); return; }
        }
      };
      pump();
    });
    assert.equal(status, 413);
  });
});

test('close() frees the port', async () => {
  const rec = await startRecorder({ role: ROLE, roleBody: ROLE_BODY, agentPrompt: AGENT_PROMPT });
  const port = Number(new URL(rec.url).port);
  await rec.close();
  await rec.close();
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
});
