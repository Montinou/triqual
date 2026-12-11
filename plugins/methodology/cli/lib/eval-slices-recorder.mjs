// Loopback recorder that captures a role's subagent request template. A `claude` process pointed at its url (as its API base)
// is scripted to dispatch one subagent of the role; the recorder keeps the system prompt and tools of the first request that
// carries the role body. It binds 127.0.0.1 only, never opens an outbound connection, and never logs or stores anything but
// that one captured template (request bodies and headers are otherwise dropped). Files: none. Exit codes: none (library).
// node: built-ins only.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

export const MAX_BODY = 16 * 1024 * 1024;

const HOST = '127.0.0.1';
const DISPATCH_TOOLS = ['Agent', 'Task'];

function systemText(system) {
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return system.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('');
  return '';
}

function newId(prefix) {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function errorBody(type, message) {
  return JSON.stringify({ type: 'error', error: { type, message } });
}

function sendJson(res, status, text) {
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), connection: 'close' });
  res.end(text);
}

function sseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// `reply` is { toolUse: { name, input } } for the scripted dispatch, or null for an empty end_turn text message.
function messageOf(model, reply) {
  const base = { id: newId('msg'), type: 'message', role: 'assistant', model, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (reply) return { ...base, content: [{ type: 'tool_use', id: newId('toolu'), name: reply.toolUse.name, input: reply.toolUse.input }], stop_reason: 'tool_use' };
  return { ...base, content: [{ type: 'text', text: '' }], stop_reason: 'end_turn' };
}

function streamOf(model, reply) {
  const msg = messageOf(model, reply);
  const block = msg.content[0];
  const stopReason = msg.stop_reason;
  const start = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
  const delta = block.type === 'tool_use'
    ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
    : { type: 'text_delta', text: '' };
  return [
    sseEvent('message_start', { type: 'message_start', message: { ...msg, content: [], stop_reason: null } }),
    sseEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: start }),
    sseEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta }),
    sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sseEvent('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } }),
    sseEvent('message_stop', { type: 'message_stop' }),
  ].join('');
}

export async function startRecorder({ role, roleBody, agentPrompt }) {
  let captured = null;
  let requests = 0;
  let dispatched = false;
  const sockets = new Set();

  function handleMessages(body, res) {
    requests += 1;
    const model = typeof body.model === 'string' ? body.model : 'recorder';
    const tools = Array.isArray(body.tools) ? body.tools : [];
    let reply = null;
    if (roleBody && systemText(body.system).includes(roleBody)) {
      if (!captured) captured = { system: body.system, tools };
    } else if (!dispatched) {
      const tool = tools.find((t) => t && DISPATCH_TOOLS.includes(t.name));
      if (tool) {
        dispatched = true;
        reply = { toolUse: { name: tool.name, input: { subagent_type: `roles:${role}`, description: 'capture', prompt: agentPrompt } } };
      }
    }
    if (body.stream === true) {
      const text = streamOf(model, reply);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' });
      res.end(text);
    } else {
      sendJson(res, 200, JSON.stringify(messageOf(model, reply)));
    }
  }

  const server = createServer((req, res) => {
    let pathname = '';
    try { pathname = new URL(req.url, `http://${HOST}`).pathname; } catch { /* falls through to 404 */ }
    const known = req.method === 'POST' && (pathname === '/v1/messages' || pathname === '/v1/messages/count_tokens');
    if (!known) {
      req.resume();
      sendJson(res, 404, errorBody('not_found_error', 'not found'));
      return;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY) {
      sendJson(res, 413, errorBody('request_too_large', 'request body too large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        sendJson(res, 413, errorBody('request_too_large', 'request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (tooLarge) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, errorBody('invalid_request_error', 'body must be a JSON object'));
        return;
      }
      if (pathname === '/v1/messages/count_tokens') {
        sendJson(res, 200, JSON.stringify({ input_tokens: 1 }));
        return;
      }
      handleMessages(body, res);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
    else socket.destroy();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, resolve);
  });
  const { port } = server.address();
  let closing = null;

  return {
    url: `http://${HOST}:${port}`,
    captured: () => captured,
    requests: () => requests,
    close() {
      if (!closing) {
        closing = new Promise((resolve) => {
          server.close(() => resolve());
          for (const socket of sockets) socket.destroy();
        });
      }
      return closing;
    },
  };
}
