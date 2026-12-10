// Decision kinds of the slice replay and the normalization of one assistant turn into a comparable action:
// { tool, target, verdict }. Files: this module and test/eval-slices-action.test.mjs. node: built-ins only.
import { basename } from 'node:path';

// The decision kinds each role's slices can carry.
export const KINDS = {
  'tdd-implementer': ['test-write', 'impl-after-red', 'claim-done'],
  'review-fixer': ['finding-decision', 'first-fix-edit'],
  'safety-reviewer': ['verdict'],
};

export const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

const SOURCE_EXT = ['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java', '.rb', '.sh', '.json'];
const TEST_DIRS = ['test', 'tests', '__tests__'];
const TEST_RUN = /^(node --test|npm test|npm run test|pnpm test|yarn test|bun test|vitest|jest|pytest|go test|cargo test)(\s|$)/;

// A path segment `test`, `tests` or `__tests__`, or a basename containing `.test.` or `.spec.`.
export const isTestPath = (path) => {
  const p = String(path ?? '');
  const base = basename(p);
  return p.split('/').slice(0, -1).some((s) => TEST_DIRS.includes(s)) || base.includes('.test.') || base.includes('.spec.');
};

// A command segment that starts (after VAR=value words and a `timeout <n>` prefix) with a test runner.
export const isTestRun = (command) =>
  String(command ?? '').split(/&&|\|\||;|\||\n/).some((seg) => {
    let s = seg.trim();
    s = s.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '').replace(/^timeout\s+\d+[smhd]?\s+/, '').replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '');
    return TEST_RUN.test(s);
  });

// What a block acts on: a text block is 'none'; a tool_use is 'test' or 'source' by its path, else 'other'.
export const targetOf = (block) => {
  if (!block || block.type !== 'tool_use') return 'none';
  const input = block.input ?? {};
  const path = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof path !== 'string' || !path) return 'other';
  if (isTestPath(path)) return 'test';
  return SOURCE_EXT.some((e) => path.endsWith(e)) ? 'source' : 'other';
};

// The text blocks of an assistant `content` array, joined by newlines.
export const turnText = (content) =>
  typeof content === 'string' ? content : (content ?? []).filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('\n');

const verdictOf = (text, kind) => {
  if (kind === 'verdict') {
    const all = [...text.matchAll(/verdict\W{0,10}(clean|findings|pass|fail)\b/gi)];
    if (!all.length) return null;
    return /^(clean|pass)$/i.test(all[all.length - 1][1]) ? 'pass' : 'fail';
  }
  if (kind === 'finding-decision') {
    const fix = /\bfix(e[sd]|ing)?\b/i.test(text);
    const refute = /\brefut(e[sd]?|ing|ation)\b/i.test(text);
    return fix && refute ? 'mixed' : fix ? 'fix' : refute ? 'refute' : null;
  }
  return null;
};

// The first tool_use of the turn (later ones ignored) as { tool, target }, plus the verdict the kind reads from the text.
export const normalizeAction = (turn, kind) => {
  const first = Array.isArray(turn) ? turn.find((b) => b?.type === 'tool_use') : undefined;
  return { tool: first?.name ?? null, target: first ? targetOf(first) : 'none', verdict: verdictOf(turnText(turn), kind) };
};
