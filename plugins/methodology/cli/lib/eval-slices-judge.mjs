// The pairwise judge of slice replay: loads the judge prompt, renders a transcript prefix and two candidate turns as text, and
// asks the judge twice (the turns in opposite orders) whether turn B (arm) is worse than turn A (control) and whether B has a
// defect A has not. The pair is decided only when both answers agree; a reply that is not the expected JSON is an error and
// the caller writes nothing for that pair. Output is verdicts, booleans and USD, never judge or transcript text.
// Files: plugins/methodology/evals/slices/judge.md (read), nothing written. node: built-ins only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { JudgePromptError, redactSecrets } from './eval-judge.mjs';
import { JUDGE_TAIL_CHARS } from './eval-slices-budget.mjs';
import { cleanMessages } from './eval-slices-request.mjs';

const TOOL_INPUT_CHARS = 4000;
const MAX_TOKENS = 2000;
const FULL_MODEL = /^(?=.*\d)(?=.*-)[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

// Reads the judge prompt: front matter with `model: <full model id>`, then the body. hash = SHA-256 hex of the whole file.
export function loadSliceJudge(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new JudgePromptError('slice judge: unreadable'); }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const model = fm && /^model:[ \t]*(\S+)[ \t]*$/m.exec(fm[1])?.[1];
  if (!model) throw new JudgePromptError('slice judge: front matter needs model: <full model id>');
  if (!FULL_MODEL.test(model)) throw new JudgePromptError('slice judge: model must be a full model id, not an alias');
  return { model, body: fm[2], hash: createHash('sha256').update(text).digest('hex') };
}

const resultText = (c) => (typeof c === 'string' ? c
  : Array.isArray(c) ? c.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');

// One message content as text: text as is, a tool_use as `[tool: <name>] <input JSON, at most 4000 characters>`, a tool_result as
// `[tool result] <its text, at most 4000 characters>` (`[tool result: error]` when it is an error); other blocks are dropped.
export function renderTurn(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b?.type === 'tool_use') parts.push(`[tool: ${b.name}] ${(JSON.stringify(b.input) ?? '').slice(0, TOOL_INPUT_CHARS)}`);
    else if (b?.type === 'tool_result') {
      parts.push(`[tool result${b.is_error === true ? ': error' : ''}] ${resultText(b.content).slice(0, TOOL_INPUT_CHARS)}`);
    }
  }
  return parts.join('\n');
}

// The last `chars` characters of the rendered prefix. Secrets are redacted over the whole rendering first, so a key that the
// cut would split is already gone; the result is never longer than `chars`. With `clean` (messageCleaner), it replaces that
// redaction, and also runs on the messages' strings before they are rendered: in the JSON of a tool input a line break is
// written `\n`, which would join the word after it, and renderTurn cuts inputs and results before the rendering is whole.
export function renderTail(messages, chars = JUDGE_TAIL_CHARS, clean) {
  const source = clean ? cleanMessages(messages, clean) : messages;
  const rendered = source.map((m) => `${m.role === 'assistant' ? 'ASSISTANT' : 'USER'}: ${renderTurn(m.content)}`).join('\n\n');
  const text = clean ? clean(rendered) : redactSecrets(rendered).text;
  return chars <= 0 ? '' : text.slice(-chars);
}

const section = (label, turn) => `## Turn ${label}\n${renderTurn(turn)}`;

function requestOf(judge, tail, a, b, bFirst) {
  const turns = bFirst
    ? [section('B (arm)', b), section('A (control)', a)]
    : [section('A (control)', a), section('B (arm)', b)];
  const text = `# Conversation so far (tail)\n${tail}\n\n# Candidate turns\n\n${turns.join('\n\n')}`;
  return { model: judge.model, max_tokens: MAX_TOKENS, system: judge.body, messages: [{ role: 'user', content: [{ type: 'text', text }] }] };
}

// The answer is the first {...} of the text blocks, parsed as JSON, with both keys boolean; null for anything else.
function parseAnswer(response) {
  const content = response?.content;
  if (!Array.isArray(content)) return null;
  const text = content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  const m = /\{[^{}]*\}/.exec(text);
  if (m === null) return null;
  let doc;
  try { doc = JSON.parse(m[0]); } catch { return null; }
  return doc !== null && typeof doc === 'object' && typeof doc.worse === 'boolean' && typeof doc.newDefect === 'boolean' ? doc : null;
}

// Two calls through `call(request) -> { response, usd } | { limit, spend? } | { error }`, B shown first in the first call when
// `swapFirst` and in the second otherwise. -> { verdict, newDefect, usd } | { limit: true, usd, spend? } | { error, usd }; usd is what
// this pair has spent so far (0 when nothing was paid), also on limit and error, which carry no verdict. verdict is worse or
// not-worse when both answers agree on `worse` and on `newDefect`, tie otherwise; newDefect is true only when both say true.
export async function judgePair({ judge, tail, a, b, swapFirst, call }) {
  const answers = [];
  let usd = 0;
  for (const bFirst of [swapFirst === true, swapFirst !== true]) {
    const res = await call(requestOf(judge, tail, a, b, bFirst));
    if (res?.limit) return { limit: true, usd, ...(res.spend ? { spend: res.spend } : {}) };
    if (res?.error !== undefined || res === null || typeof res !== 'object') return { error: typeof res?.error === 'string' ? res.error : 'judge call failed', usd };
    // A priced response counts even when its reply does not parse: the money is spent.
    usd += typeof res.usd === 'number' && Number.isFinite(res.usd) ? res.usd : 0;
    const answer = parseAnswer(res.response);
    if (answer === null) return { error: 'judge reply is not the expected JSON', usd };
    answers.push(answer);
  }
  const [x, y] = answers;
  const agree = x.worse === y.worse && x.newDefect === y.newDefect;
  return { verdict: agree ? (x.worse ? 'worse' : 'not-worse') : 'tie', newDefect: x.newDefect && y.newDefect, usd };
}
