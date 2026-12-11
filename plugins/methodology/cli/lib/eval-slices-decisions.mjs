// Finds the decision points of a role's subagent transcript (the assistant turns a slice is cut before): one forward scan over
// the parsed lines, malformed lines skipped. An assistant turn is all lines sharing one message id. Pure: no I/O, and nothing of
// the transcript is logged. Files: lib/eval-slices-decisions.mjs. node: built-ins only.
import { KINDS, EDIT_TOOLS, isTestPath, isTestRun, turnText } from './eval-slices-action.mjs';

const asBlocks = (content) => (typeof content === 'string' ? (content ? [{ type: 'text', text: content }] : []) : Array.isArray(content) ? content : []);
const firstToolUse = (turn) => turn.content.find((b) => b?.type === 'tool_use');
const isEdit = (b) => b && EDIT_TOOLS.includes(b.name);
const editPath = (b) => b.input?.file_path ?? b.input?.notebook_path ?? b.input?.path;

// Assistant turns (message-id merged, cutIndex = first line), the tool_use blocks by id, the tool_result blocks with their line
// index, and the text of the first user message.
function scan(lines) {
  const turns = [];
  const byId = new Map();
  const uses = new Map();
  const results = [];
  let prompt = null;
  lines.forEach((raw, index) => {
    let rec;
    try { rec = JSON.parse(raw); } catch { return; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec) || rec.isMeta) return;
    const { type, message } = rec;
    if ((type !== 'user' && type !== 'assistant') || !message || typeof message !== 'object') return;
    const content = asBlocks(message.content);
    if (type === 'user') {
      if (prompt === null) prompt = turnText(content);
      for (const b of content) if (b?.type === 'tool_result') results.push({ index, block: b });
      return;
    }
    for (const b of content) if (b?.type === 'tool_use' && b.id) uses.set(b.id, b);
    const earlier = message.id ? byId.get(message.id) : undefined;
    if (earlier) { earlier.content.push(...content); return; }
    const turn = { messageId: message.id ?? null, cutIndex: index, content: [...content] };
    turns.push(turn);
    if (message.id) byId.set(message.id, turn);
  });
  return { turns, uses, results, prompt: prompt ?? '' };
}

const resultText = (content) => (typeof content === 'string' ? content : turnText(asBlocks(content)));

// The first turn after line `index` (every turn when index is -1) that satisfies `pred`.
const firstAfter = (turns, index, pred = () => true) => turns.find((t) => t.cutIndex > index && pred(t));

// The decision turn of each kind, or undefined when no turn matches.
function find(kind, { turns, uses, results, prompt }) {
  const last = turns.at(-1);
  switch (kind) {
    case 'test-write':
      return turns.find((t) => { const u = firstToolUse(t); return isEdit(u) && isTestPath(editPath(u)); });
    case 'impl-after-red': {
      const red = results.find(({ block }) => {
        const use = uses.get(block.tool_use_id);
        return block.is_error === true && use?.name === 'Bash' && isTestRun(use.input?.command);
      });
      return red && firstAfter(turns, red.index, (t) => { const u = firstToolUse(t); return isEdit(u) && !isTestPath(editPath(u)); });
    }
    case 'claim-done':
    case 'verdict':
      return last;
    case 'finding-decision': {
      if (/finding/i.test(prompt)) return turns[0];
      const read = results.find(({ block }) => block.is_error !== true && uses.get(block.tool_use_id)?.name === 'Read' && /finding/i.test(resultText(block.content)));
      return read && firstAfter(turns, read.index);
    }
    case 'first-fix-edit':
      return turns.find((t) => isEdit(firstToolUse(t)));
    default:
      return undefined;
  }
}

// At most one { kind, cutIndex, messageId, content } per kind of `role`, in the kind order of KINDS[role]; content is the merged
// assistant content of the decision turn. A turn at line 0 would leave an empty prefix, so it is never returned.
export function decisionPoints(lines, role) {
  const kinds = KINDS[role];
  if (!kinds) return [];
  const state = scan(Array.isArray(lines) ? lines : []);
  const out = [];
  for (const kind of kinds) {
    const turn = find(kind, state);
    if (turn && turn.cutIndex > 0) out.push({ kind, cutIndex: turn.cutIndex, messageId: turn.messageId, content: turn.content });
  }
  return out;
}
