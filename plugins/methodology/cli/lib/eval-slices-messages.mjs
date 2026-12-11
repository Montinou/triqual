// Converts a subagent transcript prefix into Messages API `messages` for slice replay: merges the blocks a transcript repeats per
// message id, drops thinking blocks, pairs tool_use with tool_result and keeps the roles alternating from a user message to a user
// message. Pure: no I/O, and nothing of the transcript is logged. Files: lib/eval-slices-messages.mjs. node: built-ins only.

const THINKING = new Set(['thinking', 'redacted_thinking']);

function blocksOf(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  return Array.isArray(content) ? content.filter((b) => b && typeof b === 'object' && !THINKING.has(b.type)) : [];
}

// Records of lines[0..cutIndex) as { role, id, content } in file order, repeated assistant ids merged, and the count of lines
// that are not JSON objects.
function readRecords(lines, cutIndex) {
  const records = [];
  const byId = new Map();
  let skipped = 0;
  for (const raw of lines.slice(0, cutIndex)) {
    let rec;
    try { rec = JSON.parse(raw); } catch { rec = null; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { skipped += 1; continue; }
    const { type, message } = rec;
    if ((type !== 'user' && type !== 'assistant') || !message || typeof message !== 'object' || rec.isMeta) continue;
    const content = blocksOf(message.content);
    const earlier = type === 'assistant' && message.id ? byId.get(message.id) : undefined;
    if (earlier) { earlier.content.push(...content); continue; }
    const entry = { role: type, content };
    records.push(entry);
    if (type === 'assistant' && message.id) byId.set(message.id, entry);
  }
  return { records, skipped };
}

const countBlocks = (messages) => messages.reduce((n, m) => n + m.content.length, 0);

// Drops empty messages, merges consecutive same-role ones and trims assistant messages off both ends.
function normalize(messages) {
  const out = [];
  for (const m of messages) {
    if (!m.content.length) continue;
    const last = out.at(-1);
    if (last && last.role === m.role) last.content = [...last.content, ...m.content];
    else out.push({ role: m.role, content: [...m.content] });
  }
  while (out.length && out[0].role === 'assistant') out.shift();
  while (out.length && out.at(-1).role === 'assistant') out.pop();
  return out;
}

// Keeps a tool_use only when the next message holds its tool_result, and a tool_result only when the previous message holds its tool_use.
function dropUnpaired(messages) {
  const ids = (m, type, key) => new Set((m?.content ?? []).filter((b) => b.type === type).map((b) => b[key]));
  return messages.map((m, i) => {
    if (m.role === 'assistant') {
      const answered = ids(messages[i + 1], 'tool_result', 'tool_use_id');
      return { role: m.role, content: m.content.filter((b) => b.type !== 'tool_use' || answered.has(b.id)) };
    }
    const asked = ids(messages[i - 1], 'tool_use', 'id');
    return { role: m.role, content: m.content.filter((b) => b.type !== 'tool_result' || asked.has(b.tool_use_id)) };
  });
}

// A user message lists its tool_results first, in the order of the preceding tool_uses, then its other blocks.
function orderResults(messages) {
  return messages.map((m, i) => {
    if (m.role !== 'user') return m;
    const order = (messages[i - 1]?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => b.id);
    const results = m.content.filter((b) => b.type === 'tool_result').sort((a, b) => order.indexOf(a.tool_use_id) - order.indexOf(b.tool_use_id));
    return { role: m.role, content: [...results, ...m.content.filter((b) => b.type !== 'tool_result')] };
  });
}

// `lines` are the transcript's non-empty raw lines in file order; the prefix is lines[0..cutIndex).
export function toMessages(lines, cutIndex) {
  const { records, skipped } = readRecords(lines, cutIndex);
  let messages = normalize(records);
  for (;;) {
    const next = normalize(dropUnpaired(messages));
    const settled = next.length === messages.length && countBlocks(next) === countBlocks(messages);
    messages = next;
    if (settled) break;
  }
  return { messages: orderResults(messages), skipped };
}
