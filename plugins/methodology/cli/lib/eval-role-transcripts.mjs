// The role-transcript helpers: role dispatches and subagent activity read from Claude Code transcripts (untrusted input: every line is
// parsed defensively and every agent id is checked before it becomes a path), the shell-command word splitting they and the text rewriting
// of eval-matrix-text.mjs share, the files a Bash command writes, and the task and plan names of a dispatch. node: built-ins and the eval
// libraries only.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { mainTranscripts, sessionSignals } from './eval-sessions.mjs';
import { PRICES, subagentTranscripts } from './eval-plans.mjs';

export const ENV_WORD = /^\w+=/;
const DISPATCH_TOOLS = new Set(['Agent', 'Task']);
const AGENT_ID = /^[0-9a-f]+$/;
const AGENT_ID_TEXT = /agentId: ([0-9a-f]+)/;
const LINE_NUMBER = /^\s*\d+[\t→]/;

// The parsed records of a transcript; a line that does not parse is skipped, a missing file has no records.
function parseLines(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec !== null && typeof rec === 'object') out.push(rec);
  }
  return out;
}

// The text of a tool result: a plain string, or the concatenated text blocks of an array.
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('');
}

// The tool uses of the assistant lines (in order) and the first tool result of each id in the user lines.
function indexTranscript(recs) {
  const uses = [];
  const results = new Map();
  for (const rec of recs) {
    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (rec.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        const input = b.input !== null && typeof b.input === 'object' ? b.input : {};
        uses.push({ id: b.id, name: b.name, input, at: rec.timestamp, cwd: rec.cwd });
      } else if (rec.type === 'user' && b?.type === 'tool_result' && typeof b.tool_use_id === 'string' && !results.has(b.tool_use_id)) {
        results.set(b.tool_use_id, {
          text: resultText(b.content),
          isError: b.is_error === true,
          agentId: rec.toolUseResult?.agentId,
        });
      }
    }
  }
  return { uses, results };
}

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit']);

// The files the transcript wrote before its use number `before` that the prompt names: for each path the latest successful Write,
// unless a successful Edit, or a successful Bash command that writes it (`>`, `>>`, `tee`), followed it. A path the prompt does not
// name is not kept.
function writesBefore(uses, results, before, prompt) {
  const latest = new Map();
  for (const u of uses.slice(0, before)) {
    if (results.get(u.id)?.isError !== false) continue;
    if (u.name === 'Bash' && typeof u.input.command === 'string') {
      for (const written of bashWritesOf(u.input.command, u.cwd)) latest.delete(written);
      continue;
    }
    const path = u.input.file_path ?? u.input.notebook_path;
    if (typeof path !== 'string') continue;
    if (u.name === 'Write' && typeof u.input.content === 'string') latest.set(path, { path, content: u.input.content });
    else if (EDIT_TOOLS.has(u.name)) latest.delete(path);
  }
  return [...latest.values()].filter((w) => prompt.includes(w.path));
}

// Dispatches of `roles:<role>` (an `Agent` or `Task` tool use) in the main transcripts and in every subagent transcript
// under `root`, with a line timestamp at or after `since`. A tool_use id is kept once: its first occurrence wins.
export function findDispatches(root, role, { since } = {}) {
  const wanted = `roles:${role}`;
  const sinceMs = since === undefined ? -Infinity : Date.parse(since);
  if (Number.isNaN(sinceMs)) throw new Error(`findDispatches: invalid since ${String(since)}`);
  const files = [
    ...mainTranscripts(root).map((t) => ({ file: t.file, main: true })),
    ...subagentTranscripts(root, false, []).map((file) => ({ file, main: false })),
  ];
  const out = [];
  const seen = new Set();
  for (const { file, main } of files) {
    const { uses, results } = indexTranscript(parseLines(file));
    // A main transcript keeps its subagents in <session>/subagents/; a subagent transcript is already in one.
    const subagentsDir = main ? join(dirname(file), basename(file, '.jsonl'), 'subagents') : dirname(file);
    for (const [index, u] of uses.entries()) {
      if (!DISPATCH_TOOLS.has(u.name) || u.input.subagent_type !== wanted || seen.has(u.id)) continue;
      seen.add(u.id);
      const at = typeof u.at === 'string' ? Date.parse(u.at) : NaN;
      if (Number.isNaN(at) || at < sinceMs) continue;
      const r = results.get(u.id);
      const fromResult = typeof r?.agentId === 'string' && AGENT_ID.test(r.agentId) ? r.agentId : null;
      const agentId = fromResult ?? AGENT_ID_TEXT.exec(r?.text ?? '')?.[1] ?? null;
      const candidate = agentId === null ? null : join(subagentsDir, `agent-${agentId}.jsonl`);
      out.push({
        toolUseId: u.id,
        description: typeof u.input.description === 'string' ? u.input.description : null,
        prompt: typeof u.input.prompt === 'string' ? u.input.prompt : null,
        dispatchedAt: u.at,
        cwd: typeof u.cwd === 'string' ? u.cwd : null,
        agentId,
        subagentFile: candidate !== null && existsSync(candidate) ? candidate : null,
        writes: writesBefore(uses, results, index, typeof u.input.prompt === 'string' ? u.input.prompt : ''),
      });
    }
  }
  return out;
}

// What one subagent transcript did: the distinct cwds, the whole successful Reads (no offset, no limit; the line-number
// prefixes stripped), each Bash command with its cwd and result, the time span of its lines ({ from, to } in ms, null when no line
// has a timestamp), the model of the last non-synthetic assistant message (null when there is none) and the USD estimate of the transcript.
export function subagentActivity(file) {
  const recs = parseLines(file);
  const { uses, results } = indexTranscript(recs);
  const cwds = new Set();
  for (const rec of recs) if (typeof rec.cwd === 'string' && rec.cwd !== '') cwds.add(rec.cwd);
  const reads = [];
  const bashes = [];
  // The files the transcript has written so far: a later read of one gives back its own work, never a brief.
  const written = new Set();
  for (const u of uses) {
    const r = results.get(u.id);
    if (!r) continue;
    const target = u.input.file_path ?? u.input.notebook_path;
    if ((u.name === 'Write' || EDIT_TOOLS.has(u.name)) && typeof target === 'string' && !r.isError) {
      written.add(posix.normalize(target));
    } else if (u.name === 'Read' && typeof u.input.file_path === 'string' && !r.isError
      && !written.has(posix.normalize(u.input.file_path))
      && [u.input.offset, u.input.limit].every((v) => v === undefined || v === null)) {
      const content = r.text.split('\n').map((line) => line.replace(LINE_NUMBER, '')).join('\n');
      reads.push({ path: u.input.file_path, content });
    } else if (u.name === 'Bash' && typeof u.input.command === 'string') {
      const ownFiles = [...written];
      bashes.push({
        command: u.input.command, ok: !r.isError, output: r.text, cwd: typeof u.cwd === 'string' ? u.cwd : undefined,
        ...(ownFiles.length > 0 && { ownFiles }),
      });
      // A failed command may have written its file too.
      for (const file of bashWritesOf(u.input.command, u.cwd)) written.add(file);
    }
  }
  const times = recs.map((rec) => (typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN)).filter((t) => !Number.isNaN(t));
  const span = times.length === 0 ? null : { from: times.reduce((a, t) => Math.min(a, t)), to: times.reduce((a, t) => Math.max(a, t)) };
  const said = recs.findLast((rec) => rec.type === 'assistant' && typeof rec.message?.model === 'string' && rec.message.model !== '<synthetic>');
  return { cwds: [...cwds], reads, bashes, span, model: said?.message.model ?? null, usd: sessionSignals(file, { prices: PRICES }).usd };
}

// Splits text at the positions where `at(i)` returns a separator length (> 0) outside single and double quotes. A backslash
// outside single quotes escapes the next character. The pieces are trimmed and the empty ones dropped.
export function splitOutsideQuotes(text, at) {
  const pieces = [];
  let quote = '';
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (quote === '"') { if (ch === '"') quote = ''; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    const len = at(i);
    if (len > 0) {
      pieces.push(text.slice(from, i));
      i += len - 1;
      from = i + 1;
    }
  }
  pieces.push(text.slice(from));
  return pieces.map((p) => p.trim()).filter(Boolean);
}

// Separators: && || ; newline | and a background &; a & inside a redirection (2>&1, &>) is not a separator.
export function separatorLength(text, i) {
  const ch = text[i];
  if ((ch === '&' || ch === '|') && text[i + 1] === ch) return 2;
  if (ch === ';' || ch === '\n' || ch === '|') return 1;
  if (ch === '&' && text[i - 1] !== '<' && text[i - 1] !== '>') return 1;
  return 0;
}

// The words of a segment with their start offsets; a quoted part stays inside its word, quotes included.
export function words(segment) {
  const out = [];
  let start = -1;
  let quote = '';
  for (let i = 0; i <= segment.length; i += 1) {
    const ch = segment[i];
    const space = ch === undefined || (quote === '' && /\s/.test(ch));
    if (space) {
      if (start >= 0) out.push({ raw: segment.slice(start, i), start });
      start = -1;
      continue;
    }
    if (start < 0) start = i;
    if (quote === "'") { if (ch === "'") quote = ''; } else if (quote === '"') {
      if (ch === '\\') i += 1; else if (ch === '"') quote = '';
    } else if (ch === '\\') i += 1;
    else if (ch === "'" || ch === '"') quote = ch;
  }
  return out;
}

// One shell word without its quotes: a single-quoted word is literal, a double-quoted one keeps \" and \\ unescaped.
export function unquote(raw) {
  if (raw.length >= 2 && raw[0] === "'" && raw.endsWith("'")) return raw.slice(1, -1);
  if (raw.length >= 2 && raw[0] === '"' && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return raw;
}

// The here-document a `<<` opens, read from the character after the operator: its delimiter is the shell word there without
// its quotes, and `<<-` strips the leading tabs of every line. Null when no word follows.
function heredocAt(command, from) {
  const strip = command[from] === '-';
  let i = strip ? from + 1 : from;
  while (command[i] === ' ' || command[i] === '\t') i += 1;
  let delimiter = '';
  let quoted = false;
  for (; i < command.length && !/[\s;&|<>()]/.test(command[i]); i += 1) {
    const ch = command[i];
    if (ch === '\\') { quoted = true; i += 1; delimiter += command[i] ?? ''; continue; }
    if (ch !== "'" && ch !== '"') { delimiter += ch; continue; }
    quoted = true;
    for (i += 1; i < command.length && command[i] !== ch; i += 1) {
      if (ch === '"' && command[i] === '\\' && i + 1 < command.length) i += 1;
      delimiter += command[i];
    }
  }
  return delimiter === '' && !quoted ? null : { delimiter, strip };
}

// Where the bodies of the here-documents opened on one line end: the index of the newline after the last delimiter line, or
// the length of the command. A body ends at the line that is its delimiter and nothing else; one with no such line runs to
// the end of the command.
function heredocsEnd(command, from, opened) {
  let at = from;
  for (const { delimiter, strip } of opened) {
    for (;;) {
      if (at > command.length) return command.length;
      const end = command.indexOf('\n', at);
      const stop = end < 0 ? command.length : end;
      const line = command.slice(at, stop);
      at = stop + 1;
      if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break;
      if (end < 0) return command.length;
    }
  }
  return at - 1;
}

// Whether a command can start at `at`: nothing, a separator, an opening bracket or a word that takes a command comes before it.
const startsCommand = (command, at) => /(?:^|[\n;&|({]|\b(?:if|then|elif|else|while|until|do|for)|!)[ \t]*$/.test(command.slice(0, at));

// Where the arithmetic that opens with `((` ends: the index of its `))`, read from the character after the `((`. -1 when the
// parentheses close one at a time, which is a subshell in a group and no arithmetic, or never close.
function arithmeticEnd(command, from) {
  let depth = 0;
  for (let i = from; i < command.length; i += 1) {
    if (command[i] === '(') depth += 1;
    else if (command[i] === ')') {
      if (depth === 0) return command[i + 1] === ')' ? i : -1;
      depth -= 1;
    }
  }
  return -1;
}

// A command without the text of its here-documents and without its comments: both are data, never a command. The line that
// opens a here-document stays. Read as a shell reads it: `<<` and `<<-` open one outside quotes (inside a `$(...)` too, even a
// quoted one, where a commit message is written), `<<<` is a here-string and opens none, a `<<` in arithmetic (`$((...))`, or
// `((...))` where a command starts) is a shift, and the bodies start after the next newline outside quotes. A `#` that starts a
// word outside quotes and arithmetic opens a comment up to the end of its line, so a quote or a `<<` in it opens nothing.
export function withoutHeredocBodies(command) {
  let out = '';
  const nest = []; // '"' for a double-quoted string, '(' for a group or a command substitution, innermost last
  let opened = [];
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const inString = nest.at(-1) === '"';
    if (ch === '\\') { out += command.slice(i, i + 2); i += 1; continue; }
    if ((ch === '$' && command.startsWith('((', i + 1)) || (!inString && command.startsWith('((', i) && startsCommand(command, i))) {
      const end = arithmeticEnd(command, command.indexOf('((', i) + 2);
      if (end >= 0) { out += command.slice(i, end + 2); i = end + 1; continue; }
    }
    if (ch === '$' && command[i + 1] === '(') { nest.push('('); out += '$('; i += 1; continue; }
    if (ch === '"') { if (inString) nest.pop(); else nest.push('"'); out += ch; continue; }
    if (inString) { out += ch; continue; }
    if (ch === "'") {
      const close = command.indexOf("'", i + 1);
      const end = close < 0 ? command.length - 1 : close;
      out += command.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '#' && (i === 0 || /[\s;&|()]/.test(command[i - 1]))) {
      const end = command.indexOf('\n', i);
      i = (end < 0 ? command.length : end) - 1;
      continue;
    }
    if (ch === '(') nest.push('(');
    else if (ch === ')' && nest.at(-1) === '(') nest.pop();
    else if (ch === '<' && command[i + 1] === '<') {
      const run = /^<+/.exec(command.slice(i))[0].length;
      if (run === 2) {
        const doc = heredocAt(command, i + 2);
        if (doc !== null) opened.push(doc);
      }
      out += command.slice(i, i + run);
      i += run - 1;
      continue;
    } else if (ch === '\n' && opened.length > 0) {
      i = heredocsEnd(command, i + 1, opened) - 1;
      opened = [];
      continue;
    }
    out += ch;
  }
  return out;
}

// The absolute paths a Bash command writes: the target of `>` or `>>` (a fd prefix such as `2>` included) and the files `tee` takes,
// outside quotes, comments and heredoc bodies. A relative path resolves against the cwd of the call, or the last `cd` before it in
// the same command. A target with a variable, command substitution or glob is unknown and left out.
const REDIRECT = /^\d*>>?(.*)$/s;
export function bashWritesOf(command, cwd) {
  const text = withoutHeredocBodies(command);
  const out = new Set();
  let dir = typeof cwd === 'string' && posix.isAbsolute(cwd) ? cwd : null;
  const add = (raw) => {
    const target = unquote(raw);
    if (target === '' || /[$`*?]/.test(target) || target.startsWith('&') || target === '/dev/null') return;
    if (posix.isAbsolute(target)) out.add(posix.normalize(target));
    else if (dir !== null) out.add(posix.resolve(dir, target));
  };
  for (const segment of splitOutsideQuotes(text, (i) => separatorLength(text, i))) {
    const ws = words(segment.replace(/^[({\s]+/, ''));
    let i = 0;
    while (i < ws.length && ENV_WORD.test(ws[i].raw)) i += 1;
    const head = ws[i] === undefined ? '' : unquote(ws[i].raw);
    if (head === 'cd' && ws[i + 1] !== undefined) {
      const to = unquote(ws[i + 1].raw);
      if (posix.isAbsolute(to)) dir = posix.normalize(to);
      else if (dir !== null) dir = posix.resolve(dir, to);
      continue;
    }
    for (let j = i; j < ws.length; j += 1) {
      const m = REDIRECT.exec(ws[j].raw);
      if (m === null) {
        if (head === 'tee' && j > i && !ws[j].raw.startsWith('-')) add(ws[j].raw);
      } else if (m[1] !== '') add(m[1]);
      else if (ws[j + 1] !== undefined) { add(ws[j + 1].raw); j += 1; }
    }
  }
  return [...out];
}


// The plan task id of a task description, e.g. "T7 fix round 1 fixer" -> "T7".
export function taskOf(description) {
  const m = /^T(\d+)\b/.exec(description);
  return m ? `T${m[1]}` : null;
}

// The plan file name (without .md) mentioned in a prompt.
export function planOf(prompt) {
  const m = /\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)+/.exec(prompt);
  return m ? m[0] : null;
}
