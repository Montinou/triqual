// Builds the Messages API request body of one slice replay from a role template, a transcript prefix (already converted by
// lib/eval-slices-messages.mjs) and an arm, and extracts the action (text and tool_use blocks) of a response. Pure: no I/O,
// no input is mutated, nothing of the transcript is logged. A trailing `[...]` suffix of a model id (`[1m]`) is a Claude Code
// notation, not an API model name: bareModel strips it, buildRequest sends the bare id and no beta header.
// Files: lib/eval-slices-request.mjs. Exports: MAX_TOKENS, bareModel, buildRequest, actionOf, transcriptCwd. No exit codes (a library). node: built-ins only.

export const MAX_TOKENS = 16000;

// The model id without a trailing `[...]` suffix.
export const bareModel = (model) => (typeof model === 'string' ? model.replace(/\[[^\]]*\]$/, '') : model);

const THINKING = new Set(['thinking', 'redacted_thinking']);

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
