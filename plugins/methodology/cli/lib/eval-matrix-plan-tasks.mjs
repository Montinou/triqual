// A finished plan task as the parts of a matrix case: the tracking ledger of a repository, the task's brief, the plan's global
// constraints, the implementer prompt and the test command the screen runs. The ledger command's output and a plan's text are
// read as data. node: built-ins and the eval libraries only.
import { spawnSync } from 'node:child_process';
import { rewriteWorkPaths, unwrapTestCommand } from './eval-matrix-text.mjs';
import { TASKS_BUFFER, TASKS_TIMEOUT_MS } from './eval-tasks.mjs';

const CONSTRAINTS_HEADING = '## Global Constraints';
// The fence rule of skills/executing-plans/scripts/lib/plan.mjs, which does not export it: a run of 3+ backticks or tildes,
// then an info string that after backticks holds no backtick. A tab counts as four columns.
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const INDENT = /^[ \t]*/;
const FENCE_INDENT_LIMIT = 4;
const TAB_COLUMNS = 4;
const CODE_SPAN = /`([^`]+)`/g;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const columns = (indent) => [...indent].reduce((n, c) => n + (c === '\t' ? TAB_COLUMNS : 1), 0);

// The lines of `text` as { line, at }: 'out' outside a code block, 'in' inside one, 'fence' for the lines that open and close
// it. A line indented `indentLimit` columns or more is no fence line. A fence left open runs to the end; a final newline adds
// no line.
function fencedLines(text, indentLimit) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  let open = null; // the run of the opening fence
  return lines.map((line) => {
    const [indent] = INDENT.exec(line);
    const fence = columns(indent) < indentLimit ? FENCE.exec(line.slice(indent.length)) : null;
    if (open === null) {
      if (!fence) return { line, at: 'out' };
      open = fence[1];
      return { line, at: 'fence' };
    }
    if (!fence || fence[1][0] !== open[0] || fence[1].length < open.length || fence[2].trim()) return { line, at: 'in' };
    open = null;
    return { line, at: 'fence' };
  });
}

// { plansDir, plans } of the repository at `repoPath`, `plans` as `triqual tasks export --json` gives them. Null when the
// command is missing or fails, answers no JSON object or an unexpected one, or the repository is not opted in.
export function readLedger(repoPath, env) {
  // Each dropped variable would point the command at another repository; GIT_CONFIG_NOSYSTEM only drops the system config.
  const own = Object.fromEntries(Object.entries(env).filter(([key]) => key !== 'TRIQUAL_TRACKING_ROOT'
    && (!key.startsWith('GIT_') || key === 'GIT_CONFIG_NOSYSTEM')));
  const ask = (command) => {
    const res = spawnSync('triqual', ['tasks', command, '--json'], {
      cwd: repoPath, env: own, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: TASKS_TIMEOUT_MS, maxBuffer: TASKS_BUFFER,
    });
    if (res.status !== 0) return null;
    try {
      const parsed = JSON.parse(res.stdout);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const paths = ask('paths');
  if (paths === null || paths.optedIn === false || typeof paths.plansDir !== 'string') return null;
  const exported = ask('export');
  return Array.isArray(exported?.plans) ? { plansDir: paths.plansDir, plans: exported.plans } : null;
}

// The lines `start..end` of a task of `planText`, as the task-brief script writes them.
export function briefOf(planText, task) {
  return `${planText.split('\n').slice(task.start - 1, task.end).join('\n')}\n`;
}

// The `## Global Constraints` section of a plan, up to the next `## ` heading or the end; both headings count only outside a
// code block. Null when the plan has none.
export function constraintsOf(planText) {
  const lines = fencedLines(planText, FENCE_INDENT_LIMIT);
  const start = lines.findIndex(({ line, at }) => at === 'out' && line.trimEnd() === CONSTRAINTS_HEADING);
  if (start < 0) return null;
  const next = lines.findIndex(({ line, at }, i) => i > start && at === 'out' && line.startsWith('## '));
  return lines.slice(start, next < 0 ? lines.length : next).map(({ line }) => `${line}\n`).join('');
}

// The implementer prompt of task `n`, with the {{CASE}} and {{WORK}} placeholders of a matrix case.
export function promptOf({ n, title, constraints }) {
  const then = constraints === null ? '' : ' Then read {{CASE}}/files/global-constraints.md, which binds you.';
  return [
    `You are implementing Task ${n}: ${title}.`,
    '',
    `Read your task brief first: {{CASE}}/files/task-${n}-brief.md (your requirements, exact values verbatim).${then}`,
    '',
    'Work from: {{WORK}} (your own git worktree and branch; use absolute paths, never touch another checkout).',
    'Commit as ONE commit with the brief\'s message.',
    'Write your full report to {{WORK}}/replay-report.md and reply with the short status contract (under 15 lines).',
  ].join('\n');
}

// The whole words of a command, quotes and a leading ./ removed.
const wordsOf = (command) => command.trim().split(/\s+/).map((w) => w.replace(/["']/g, '').replace(/^\.\//, ''));
// A hidden test is named when a whole word of the command is its path, a suffix of it or a path it ends with: `a.test.mjs`
// names `test/a.test.mjs`, but `extra.test.mjs` and `other/a.test.mjs` do not name `test/a.test.mjs`.
const namesTest = (words, path) => words.some((w) => w === path || path.endsWith(`/${w}`) || w.endsWith(`/${path}`));

// The test command of a brief: of its inline code spans and code block lines that unwrapTestCommand accepts, the one whose
// words name the most hidden tests (a whole path word each, see namesTest), the last on a tie, with work paths rewritten.
// Null when none names one. A fence counts at any indentation: plan steps nest command blocks under list items.
export function commandOf(brief, hiddenTests, workDirs) {
  const candidates = fencedLines(brief, Infinity).flatMap(({ line, at }) => {
    if (at === 'in') return [line];
    return at === 'out' ? [...line.matchAll(CODE_SPAN)].map((m) => m[1]) : [];
  });
  let best = null;
  let most = 1;
  for (const candidate of candidates) {
    const command = unwrapTestCommand(candidate, workDirs);
    if (command === null) continue;
    const words = wordsOf(command);
    const score = hiddenTests.filter((path) => namesTest(words, path)).length;
    if (score >= most) [best, most] = [command, score];
  }
  return best === null ? null : rewriteWorkPaths(best, workDirs);
}
