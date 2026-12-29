// Builds the Messages API request body of one slice replay from a role template, a transcript prefix (already converted by
// lib/eval-slices-messages.mjs) and an arm, and extracts the action (text and tool_use blocks) of a response. Also the cleaning
// of the session text those requests carry (messageCleaner, cleanMessages). Only messageCleaner reads a file (the names list);
// no input is mutated, nothing of the transcript is logged. A trailing `[...]` suffix of a model id (`[1m]`) is a Claude Code
// notation, not an API model name: bareModel strips it, buildRequest sends the bare id and no beta header.
// Files: <evals>/review/names.txt (read). Exports: MAX_TOKENS, bareModel, messageCleaner, cleanMessages, buildRequest, actionOf,
// transcriptCwd. No exit codes (a library). node: built-ins and the eval libraries only.
import { redactSecrets } from './eval-judge.mjs';
import { replacePersonal } from './eval-personal.mjs';
import { personalNames } from './eval-renders.mjs';

export const MAX_TOKENS = 16000;

// The model id without a trailing `[...]` suffix.
export const bareModel = (model) => (typeof model === 'string' ? model.replace(/\[[^\]]*\]$/, '') : model);

const THINKING = new Set(['thinking', 'redacted_thinking']);
// The keys of a block that the API pairs or decodes.
const AS_IS = new Set(['type', 'id', 'tool_use_id', 'name', 'cache_control']);

// (text) => text: credentials redacted, then e-mail addresses, phone-like numbers and listed names replaced; every text is
// taken as a piece of a longer one. The names list of `evals` is read once, here; one that cannot be read throws.
export function messageCleaner(evals) {
  const names = personalNames(evals);
  return (text) => replacePersonal(redactSecrets(text).text, names, { excerpt: true });
}

// An object's entry. A string value is cleaned alone and then behind its key, so a credential that only the key names is
// redacted; it is redacted whole when the cleaned pair does not split after the cleaned key.
function cleanEntry(k, v, clean) {
  const key = clean(k);
  const value = cleanValue(v, clean);
  if (typeof v !== 'string') return [key, value];
  const pair = clean(`${k}: ${value}`);
  return [key, pair.startsWith(`${key}: `) ? pair.slice(key.length + 2) : '[redacted]'];
}

// Every string and object key of `value`, at any depth; no key is special. Keys that clean to the same one are numbered.
function cleanValue(value, clean) {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map((v) => cleanValue(v, clean));
  if (value === null || typeof value !== 'object') return value;
  const out = new Map();
  for (const [k, v] of Object.entries(value)) {
    const [key, cleaned] = cleanEntry(k, v, clean);
    let free = key;
    for (let n = 2; out.has(free); n += 1) free = `${key} (${n})`;
    out.set(free, cleaned);
  }
  return Object.fromEntries(out);
}

// A content: a string, or blocks (those of a tool_result's content included).
function cleanContent(content, clean) {
  if (!Array.isArray(content)) return cleanValue(content, clean);
  return content.map((block) => {
    if (block === null || typeof block !== 'object') return cleanValue(block, clean);
    return Object.fromEntries(Object.entries(block).map(([k, v]) => {
      if (AS_IS.has(k) || (k === 'source' && block.type === 'image')) return [k, structuredClone(v)];
      return [k, k === 'content' ? cleanContent(v, clean) : cleanValue(v, clean)];
    }));
  });
}

// A copy of `messages` with every string cleaned, and the keys of every object inside a value (a tool input's), except `role`
// and what AS_IS and an image's `source` hold.
export function cleanMessages(messages, clean) {
  return messages.map((message) => Object.fromEntries(Object.entries(message).map(([k, v]) => {
    if (k === 'role') return [k, v];
    return [k, k === 'content' ? cleanContent(v, clean) : cleanValue(v, clean)];
  })));
}

// `system` with the line `Working directory: <cwd>` appended: a string gets "\n" + line, an array one more text block.
function withCwd(system, cwd) {
  const line = `Working directory: ${cwd}`;
  if (Array.isArray(system)) return [...structuredClone(system), { type: 'text', text: line }];
  return `${system}\n${line}`;
}

// A copy of `messages` whose last content block carries cache_control (string content first becomes one text block).
function withCache(messages) {
  const out = structuredClone(messages);
  const last = out.at(-1);
  if (!last) return out;
  if (typeof last.content === 'string') last.content = [{ type: 'text', text: last.content }];
  if (Array.isArray(last.content) && last.content.length) last.content.at(-1).cache_control = { type: 'ephemeral' };
  return out;
}

export function buildRequest({ template, messages, cwd, arm }) {
  return {
    model: bareModel(arm.model),
    max_tokens: MAX_TOKENS,
    system: withCwd(template.system, cwd),
    tools: template.tools,
    messages: withCache(messages),
    thinking: { type: 'adaptive' },
    output_config: { effort: arm.effort },
  };
}

// The response's content without thinking and redacted_thinking blocks.
export function actionOf(response) {
  const content = Array.isArray(response?.content) ? response.content : [];
  return content.filter((b) => !(b && THINKING.has(b.type)));
}

// The first string `cwd` of the transcript lines, or null.
export function transcriptCwd(lines) {
  for (const raw of lines) {
    let rec;
    try { rec = JSON.parse(raw); } catch { continue; }
    if (rec && typeof rec === 'object' && typeof rec.cwd === 'string') return rec.cwd;
  }
  return null;
}
