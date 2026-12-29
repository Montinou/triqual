import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'agents');

// The role table: agent types `roles:<name>` that later tasks dispatch by these exact names.
const ROLES = {
  'brief-writer': { model: 'sonnet', effort: 'medium', disallowedTools: 'Agent, Edit, NotebookEdit' },
  'tdd-implementer': { model: 'sonnet', effort: 'high', disallowedTools: 'Agent' },
  'complex-implementer': { model: 'opus', effort: 'medium', disallowedTools: 'Agent' },
  'safety-reviewer': { model: 'sonnet', effort: 'medium', disallowedTools: 'Agent, Edit, Write, NotebookEdit' },
  'spec-reviewer': { model: 'opus', effort: 'medium', disallowedTools: 'Agent, Edit, Write, NotebookEdit' },
  'review-fixer': { model: 'sonnet', effort: 'high', disallowedTools: 'Agent' },
  'final-adversarial-reviewer': { model: 'opus', effort: 'low', disallowedTools: 'Agent, Edit, Write, NotebookEdit' },
  hunter: { model: 'claude-haiku-5-5', effort: 'medium', disallowedTools: 'Agent, Edit, NotebookEdit' },
  'phase-orchestrator': { model: 'sonnet', effort: 'medium', disallowedTools: 'Edit, NotebookEdit' },
  planner: { model: 'opus', effort: 'medium', disallowedTools: 'Agent' },
};

// Minimal frontmatter parser: `key: value` lines between the first two `---` fences.
function parseAgent(file) {
  const text = readFileSync(join(AGENTS, file), 'utf8');
  const lines = text.split('\n');
  assert.equal(lines[0], '---', `${file}: frontmatter must open on line 1`);
  const end = lines.indexOf('---', 1);
  assert.ok(end > 0, `${file}: frontmatter has no closing fence`);
  const meta = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim();
  }
  return { meta, body: lines.slice(end + 1).join('\n') };
}

const listTools = (s) => (s ?? '').split(',').map((t) => t.trim());

test('every role has the model, effort and tools of the role table', () => {
  const files = readdirSync(AGENTS).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(files, Object.keys(ROLES).map((n) => `${n}.md`).sort());
  for (const [name, want] of Object.entries(ROLES)) {
    const { meta } = parseAgent(`${name}.md`);
    assert.equal(meta.name, name, `${name}: name must equal the file stem`);
    assert.ok(meta.description, `${name}: description must be non-empty`);
    assert.equal(meta.model, want.model, `${name}: model`);
    assert.equal(meta.effort, want.effort, `${name}: effort`);
    assert.deepEqual(listTools(meta.disallowedTools), listTools(want.disallowedTools), `${name}: disallowedTools`);
  }
});

test('safety-reviewer treats tracking files as expected', () => {
  const { body } = parseAgent('safety-reviewer.md');
  const line = body
    .split('\n')
    .find((l) => l.includes('`progress.md`') && l.includes('`status.md`') && l.includes('`docs/plans/*.tasks.json`'));
  assert.ok(line, 'safety-reviewer body must name progress.md, status.md and docs/plans/*.tasks.json in one line');
  assert.match(line, /expected in every task diff/);
  assert.match(line, /do not flag them as unexpected files/);
});

test('complex-implementer is tdd-implementer apart from its name and description', () => {
  const complex = parseAgent('complex-implementer.md');
  const tdd = parseAgent('tdd-implementer.md');
  assert.equal(complex.body, tdd.body);
  assert.equal(complex.meta.disallowedTools, tdd.meta.disallowedTools);
  assert.notEqual(complex.meta.description, tdd.meta.description);
  assert.ok(complex.meta.description.includes('**Role:** roles:complex-implementer'), 'description names the plan marker');
  assert.match(complex.meta.description, /^".*"$/, 'description is quoted like the other roles (Grok\'s YAML loader)');
});

test('tdd-implementer takes every implementation task except those a plan marks roles:complex-implementer', () => {
  const { description } = parseAgent('tdd-implementer.md').meta;
  assert.match(description, /^".*"$/, 'description is quoted like the other roles (Grok\'s YAML loader)');
  assert.match(description, /every implementation task/);
  assert.match(description, /except .*`roles:complex-implementer`/);
});

test('hunter can write only its candidates file', () => {
  const { meta, body } = parseAgent('hunter.md');
  assert.ok(body.includes('candidates-<category>.md'), 'hunter body must name candidates-<category>.md');
  assert.match(body, /never edit(s)? the repository/i);
  assert.ok(!listTools(meta.disallowedTools).includes('Write'), 'hunter must keep Write');
});

test('hunter reports only evidence-bound candidates, at most 3, in the four categories', () => {
  const { body } = parseAgent('hunter.md');
  const flatBody = body.replace(/\s+/g, ' ');
  assert.ok(flatBody.includes('(correctness, security, spec-drift or state)'), 'hunter lost one of the four categories');
  assert.ok(flatBody.includes('`file:line`'), 'hunter does not require a file:line');
  assert.match(flatBody, /concrete trigger input or state/, 'hunter does not require a concrete trigger');
  assert.match(flatBody, /traced path/, 'hunter does not require the traced path to the wrong result');
  assert.match(flatBody, /expected .* against .* actual/i, 'hunter does not require expected against actual');
  assert.match(flatBody, /no suspicion/i, 'hunter does not rule out suspicion');
  assert.ok(flatBody.includes('"could"'), 'hunter does not rule out "could"');
  assert.match(flatBody, /at most 3 candidates/, 'hunter does not cap candidates at 3');
  assert.doesNotMatch(flatBody, /about 5/, 'hunter still aims for about 5 candidates');
});

// Plan Store-2 T3 (Review Focus 5): in store mode an added root progress.md is a defect, not an expected tracking file.
test('safety-reviewer rule 7 splits by mode: store mode flags an added tracking path, not a deletion or templates/', () => {
  const { body } = parseAgent('safety-reviewer.md');
  const rule = body.split('\n').find((l) => l.startsWith('7. '));
  assert.ok(rule, 'safety-reviewer has no rule 7');
  // Committed and local mode keep the old meaning.
  assert.match(rule, /expected in every task diff/);
  assert.match(rule, /do not flag them as unexpected files/);
  for (const needle of ['store mode', 'added or modified', '`progress.md`', '`status.md`', '`*.tasks.json`', 'is a finding']) {
    assert.ok(rule.includes(needle), `rule 7 does not say ${needle}: ${rule}`);
  }
  assert.match(rule, /root `progress\.md`/, 'rule 7 does not flag an added root progress.md');
  assert.match(rule, /deletions? (?:is|are) not/i, 'rule 7 does not exempt deletions');
  assert.ok(rule.includes('`templates/progress.md`') || rule.includes('`templates/`'), 'rule 7 does not exempt templates/');
});

// Plan thin-controller T4: the phase orchestrator is the one role that dispatches the others.
test('only phase-orchestrator may use Agent', () => {
  for (const file of readdirSync(AGENTS).filter((f) => f.endsWith('.md')).sort()) {
    const { meta } = parseAgent(file);
    const disallowsAgent = listTools(meta.disallowedTools).includes('Agent');
    if (meta.name === 'phase-orchestrator') assert.ok(!disallowsAgent, 'phase-orchestrator must be able to dispatch agents');
    else assert.ok(disallowsAgent, `${meta.name}: must disallow Agent`);
  }
});

test('phase-orchestrator runs one phase through executing-plans and returns the summary contract', () => {
  const { meta, body } = parseAgent('phase-orchestrator.md');
  assert.match(meta.description, /^".*"$/, 'description is quoted like the other roles (Grok\'s YAML loader)');
  assert.ok(body.includes('`methodology:executing-plans`'), 'body names methodology:executing-plans');
  assert.match(body, /that phase only/);
  assert.match(body, /never edits? product code/i);
  assert.ok(body.includes('BLOCKED: <stop> — <details>'), 'body states the BLOCKED line');
  for (const needle of ['Phase: P<n> <done|blocked>', 'Tasks: T<N> <sha>', 'Rulings I made:', 'Open minors:', 'Errors and fallbacks:', 'at most 20 lines']) {
    assert.ok(body.includes(needle), `body lacks the summary contract line ${needle}`);
  }
  assert.ok(body.includes('## Denied by Policy'), 'body carries the denial rule heading');
});

// Plan fast-execution T1: verification is focused; the full suite is never run locally (CI runs it).
test('verification text never tells an agent to run the full suite, and the implementer side says focused', () => {
  const PROMPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'methodology', 'skills', 'executing-plans', 'implementer-prompt.md');
  const files = {
    'tdd-implementer.md': readFileSync(join(AGENTS, 'tdd-implementer.md'), 'utf8'),
    'complex-implementer.md': readFileSync(join(AGENTS, 'complex-implementer.md'), 'utf8'),
    'review-fixer.md': readFileSync(join(AGENTS, 'review-fixer.md'), 'utf8'),
    'safety-reviewer.md': readFileSync(join(AGENTS, 'safety-reviewer.md'), 'utf8'),
    'implementer-prompt.md': readFileSync(PROMPT, 'utf8'),
  };
  for (const [name, text] of Object.entries(files)) {
    // Collapse whitespace so a phrase wrapped over two lines still matches.
    const flat = text.replace(/\s+/g, ' ');
    for (const m of flat.matchAll(/(?:full|whole)[\s-]+(?:test[\s-]+)?suite/gi)) {
      // "never" must sit in the same clause (after the last "." or ";") as the mention.
      const clause = flat.slice(0, m.index).split(/[.;]/).pop();
      assert.match(clause, /\bnever\b/i, `${name}: "${m[0]}" without a "never" in its clause: ...${clause}${m[0]}`);
    }
  }
  // Pin the new rule itself: each file carries a phrase that only the focused-verification text contains.
  // Since 2026-12-29 it stops at the task's own test files: the tests of the modules that import them took most of a run.
  const own = [/run only the test files the brief names for the task and the ones you wrote or changed, one file per command/, /takes more than a minute, run only its tests that cover the change/, /Never run the tests of other modules or the full suite \(CI runs them\)/];
  const pinned = {
    'tdd-implementer.md': own,
    'complex-implementer.md': own,
    'implementer-prompt.md': own,
    'review-fixer.md': [/re-run only the tests covering the amended code, one file per command/, /never the tests of other modules or the full suite/],
    'safety-reviewer.md': [/the test files the brief names and the ones the author wrote or changed/, /never flag a missing run of other modules' tests or of the full suite/i],
  };
  for (const [name, patterns] of Object.entries(pinned)) {
    const flat = files[name].replace(/\s+/g, ' ');
    for (const re of patterns) assert.match(flat, re, `${name}: missing the focused-verification phrase ${re}`);
    assert.doesNotMatch(flat, /modules that import/, `${name}: still sends the agent to the tests of other modules`);
  }
});

// Plan initiative-native-support T36: owner rule 2026-11-03, "always look for the simplest way that meets the goal
// without introducing real failures". The auditors and brainstorming carry a Simplicity check.
test('the two reviewers flag complexity the requirement does not need, with the simpler alternative', () => {
  for (const file of ['final-adversarial-reviewer.md', 'spec-reviewer.md']) {
    const flat = parseAgent(file).body.replace(/\s+/g, ' ');
    assert.match(flat, /complexity the requirement does not need/i, `${file}: no simplicity rule`);
    assert.match(flat, /extra abstraction, option, layer or code path/, `${file}: simplicity rule lacks its examples`);
    assert.match(flat, /simpler alternative/, `${file}: simplicity rule does not name the simpler alternative`);
  }
});

test('the spec audit prompt has a Simplicity row and counts needless complexity as a real problem', () => {
  const PROMPT = join(AGENTS, '..', '..', 'methodology', 'skills', 'brainstorming', 'spec-document-reviewer-prompt.md');
  const lines = readFileSync(PROMPT, 'utf8').split('\n');
  const row = lines.find((l) => l.trimStart().startsWith('| Simplicity |'));
  assert.ok(row, 'the audit prompt has no Simplicity row');
  for (const needle of ['over-engineering', 'unrequested complexity', 'over-tiering', 'simpler alternative']) {
    assert.ok(row.toLowerCase().includes(needle), `Simplicity row does not mention ${needle}`);
  }
  const calibration = readFileSync(PROMPT, 'utf8').split('## Calibration')[1].replace(/\s+/g, ' ');
  assert.match(calibration, /needlessly complex design/, 'Calibration does not count a needlessly complex design');
});

test('brainstorming approaches and Spec Self-Review carry a Simplicity check', () => {
  const SKILL = join(AGENTS, '..', '..', 'methodology', 'skills', 'brainstorming', 'SKILL.md');
  const text = readFileSync(SKILL, 'utf8');
  const approaches = text.split('**Exploring approaches:**')[1].split('**Presenting the design:**')[0].replace(/\s+/g, ' ');
  assert.match(approaches, /simplest approach that meets the goal without real failures/, 'approaches lack the simplicity default');
  const review = text.split('**Spec Self-Review:**')[1].split('**Spec Audit:**')[0];
  const item = review.split('\n').find((l) => /^\d+\. \*\*Simplicity:\*\*/.test(l));
  assert.ok(item, 'Spec Self-Review has no Simplicity item');
  assert.match(item, /traces to the request or names the failure it prevents/);
  assert.match(item, /cut/);
});

// Plan 2026-11-17-evals-experiments T27: the planner drafts plans out of the main session, lanes first.
test('planner.md states the four lanes-first rules and never registers', () => {
  const { meta, body } = parseAgent('planner.md');
  const flat = body.replace(/\s+/g, ' ');
  assert.match(meta.description, /plan/i);
  assert.match(flat, /methodology:writing-plans/, 'the planner must follow writing-plans');
  assert.match(flat, /spec path/i);
  assert.match(flat, /draft path/i);
  assert.match(flat, /a phase opens with the contracts and types its tasks share/i);
  assert.match(flat, /shared files are split by responsibility so lanes stay disjoint/i);
  assert.match(flat, /`\*\*Landing test:\*\*`/);
  assert.match(flat, /runner is not node/);
  assert.match(flat, /`\*\*Sequential because:\*\*`/);
  assert.match(flat, /cannot restructure/);
  assert.match(flat, /triqual plan lanes <draft>/);
  assert.match(flat, /never run the audit/i);
  assert.match(flat, /never register/i);
  assert.equal(body.split('## Denied by Policy').length, 2, 'one Denied by Policy heading');
});

// The size cap (Global Constraints U2), verbatim; compared whitespace-normalized.
const SIZE_CAP =
  'Keep one behavior and about 150 changed product lines per task. Before expanding outside the declared Files, adding a second behavior, or reaching about 300 changed lines (tests included), report NEEDS_CONTEXT; a finished, green, single-behavior task with a modest overage is reviewed normally.';
const normalize = (s) => s.replace(/\s+/g, ' ');

test('the three author agents carry the task size cap', () => {
  for (const file of ['tdd-implementer.md', 'complex-implementer.md', 'review-fixer.md']) {
    assert.ok(normalize(parseAgent(file).body).includes(SIZE_CAP), `${file}: body carries the size-cap sentence`);
  }
});

test('implementer-prompt.md carries the task size cap', () => {
  const prompt = join(AGENTS, '..', '..', 'methodology', 'skills', 'executing-plans', 'implementer-prompt.md');
  assert.ok(normalize(readFileSync(prompt, 'utf8')).includes(SIZE_CAP), 'implementer-prompt.md carries the size-cap sentence');
});

// The test-lock sentence (Global Constraints U3 and prose rules); compared whitespace-normalized.
const TEST_LOCK_SENTENCE = 'When the dispatch gives a test-lock command, run the declared tests through it.';

test('the three author agents run the declared tests through a given test-lock command', () => {
  for (const file of ['tdd-implementer.md', 'complex-implementer.md', 'review-fixer.md']) {
    assert.ok(normalize(parseAgent(file).body).includes(TEST_LOCK_SENTENCE), `${file}: body carries the test-lock sentence`);
  }
});

test('implementer-prompt.md has the Test lock paragraph and defines [TEST_LOCK]', () => {
  const prompt = join(AGENTS, '..', '..', 'methodology', 'skills', 'executing-plans', 'implementer-prompt.md');
  const text = readFileSync(prompt, 'utf8');
  const flat = normalize(text);
  assert.ok(flat.includes('Test lock: `[TEST_LOCK]` is the command that serializes test runs on this machine.'), 'Test lock paragraph');
  assert.ok(flat.includes('(`[TEST_LOCK] node --test <paths>`)'), 'paragraph shows the command form');
  assert.ok(flat.includes('never delete a lock file'), 'never delete a lock file');
  assert.ok(flat.includes('report a busy lock'), 'report a busy lock');
  assert.ok(flat.includes('(exit 75) instead of retrying'), 'busy lock is exit 75, not retried');
  assert.match(text, /^- `\[TEST_LOCK\]` — /m, 'Placeholders entry for [TEST_LOCK]');
});
