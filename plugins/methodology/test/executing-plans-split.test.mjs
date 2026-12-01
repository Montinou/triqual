// The executing-plans skill keeps its core in SKILL.md and holds seven sections as references/<name>.md. Each
// reference is exactly the original section text, heading included; the sha256 constants below were computed from
// SKILL.md as it was before the move. SKILL.md stays under its byte budget and names every reference.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EP = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'executing-plans');
const SKILL = join(EP, 'SKILL.md');
const MAX_BYTES = 87040;

// name, the heading the section began with in SKILL.md, sha256 of the section text (heading to the line before the
// next heading of the same or a higher level, trailing blank lines dropped, one final newline). The only edits since
// the move are link targets rewritten from the skill's root to the reference's own directory (`](../x.md)`,
// `](../SKILL.md#a)`), which `original` reverses before hashing.
// `records` and `example` were also edited on 2026-10-29: a phase review sends 3 hunters, not 4 (T19), then one
// `correctness` hunter and a `security` hunter only on a sensitive path (reconcile-and-lean-hunters T4), so their
// hashes follow that text.
// `ledger-vocabulary` and `parallel-tasks` were edited on 2026-11-03 (initiative-native-support T33): the validation and
// phase-fix ledger lines, and the Landing test sentence, so their hashes follow that text.
// `ledger-vocabulary` and `parallel-tasks` were edited again on 2026-11-16 (parallel plans B): the time lines and `Serial:`,
// landing without a wait and a batch per lane, so their hashes follow that text.
// `ledger-vocabulary` was edited once more on 2026-11-16 (parallel plans B, phase 1 fix round 1): the `Rerun:` line, so its hash follows it.
// `setup`, `ledger-vocabulary`, `worktrees`, `final-review` and `parallel-tasks` were edited on 2026-11-16 (parallel plans C): phase worktrees, joins and the `Serial: P<n>` line, so their hashes follow that text.
// `worktrees` was edited once more on 2026-11-17 (parallel plans C, final fix round 1): steps 2 and 3 point to a clone of its own, not a worktree, so its hash follows that text.
// `records` and `ledger-vocabulary` were edited on 2026-11-17 (evals experiments T33): the escape task, category and summary, and the `Arm:` line, so their hashes follow that text.
// `setup` was edited on 2026-11-10 (looser review tiers): the tier rubric's light allowance, standard reasons, the
// 1000-line heavy limit and the eval, fixture and dataset test paths, so its hash follows that text.
// `setup`, `records` and `example` were edited again on 2026-11-12 (hunters disabled): no hunter skip rule in `setup`, no
// phase `hunters` record in `records`, and no hunter in the worked `example`, so their hashes follow that text.
// `ledger-vocabulary` was edited on 2026-11-19 (evals every change, T13): the `Eval:` line, so its hash follows it; edited again the same day (phase 3 fix round 1): `<k>/<m>` in that line, so its hash follows that too; and in round 2 the `Eval fix:` line, so its hash follows it again.
// `parallel-tasks` was edited once more on 2026-12-01 (no implementer cap): no cap or slot rule in Parallel tasks; and on 2026-12-01 (Windows worktrees): the TRIQUAL_WORKTREE_INSTALL override and the node_modules removal before git removes a worktree, so its hash follows that text.
const REFERENCES = [
  ['setup', '## Setup', '51bc3a449722c74cc7bc0fb6ac18956e27c1b26f563765d5440fd9da12916497'],
  ['records', '## Records', 'dac13854ef822a68ca7e2a19d608eb66bc0204f62577870a39bff8035239bfc1'],
  ['ledger-vocabulary', '## Ledger vocabulary', 'e4ffce35b02bb66fbdc234f1362a9db49e7b3b47ff227eeeefbe44aceb6f6f9e'],
  ['worktrees', '## Worktrees', '2dbcb950bdc7acb9d538d1e058e9f8f30b44d67ff224c27cc0a82ea10d821b45'],
  ['final-review', '## Final Review', 'b254407ad950af4ebd137befab8de091eacb29d1ab4b0942a9d27f6d1a7020d8'],
  ['example', '## Example', 'bca99f052e60ce47c544f813315c1e04b94149adb5c3178980845bb7d61430ce'],
  ['parallel-tasks', '### Parallel tasks', '88baf885ceafa305ea2c2ffecc9f2c06f5cccc7fe2486a326adad46bb0769d67'],
];

const sha = (text) => createHash('sha256').update(text).digest('hex');
const original = (text) => text.replace(/\]\(\.\.\/SKILL\.md#/g, '](#').replace(/\]\(\.\.\//g, '](');
const skill = () => readFileSync(SKILL, 'utf8');
const ref = (name) => readFileSync(join(EP, 'references', `${name}.md`), 'utf8');

// Every heading line of a text, ignoring heading-looking lines inside a code fence.
function headings(text) {
  let fence = false;
  const out = [];
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) fence = !fence;
    else if (!fence && /^#{1,6} /.test(line)) out.push(line);
  }
  return out;
}

test('SKILL.md is under the byte budget', () => {
  const size = statSync(SKILL).size;
  assert.ok(size < MAX_BYTES, `SKILL.md is ${size} bytes, the budget is under ${MAX_BYTES}`);
});

for (const [name, heading, hash] of REFERENCES) {
  test(`references/${name}.md is exactly the original section`, () => {
    const text = ref(name);
    assert.ok(text.startsWith(`${heading}\n`), `${name}.md starts with ${heading}`);
    assert.equal(sha(original(text)), hash);
  });

  test(`SKILL.md no longer holds the ${name} section and points at its reference`, () => {
    const lines = skill().split('\n');
    for (const h of headings(ref(name))) assert.ok(!lines.includes(h), `SKILL.md still has the heading ${h}`);
    assert.ok(skill().includes(`references/${name}.md`), `SKILL.md does not name references/${name}.md`);
  });
}

test('every pointer reads as `Read references/<name>.md when <clause>.`', () => {
  const text = skill();
  for (const [name] of REFERENCES) {
    assert.match(text, new RegExp(`Read references/${name}\\.md when [^.\\n]+\\.`), `no Read pointer for ${name}`);
  }
});

// A single-phase plan never starts a seams review, yet final-review.md also carries the Submit step, so the pointer's
// trigger must not make the seams review a precondition.
test('the final-review pointer triggers on the last phase being submitted, not on a seams review', () => {
  const m = skill().match(/Read references\/final-review\.md when ([^.\n]+)\./);
  assert.ok(m, 'no Read pointer for final-review');
  assert.doesNotMatch(m[1], /seams/i, `the trigger makes the seams review a precondition: ${m[1]}`);
  assert.match(m[1], /last phase is submitted/);
});

// The rules a controller needs after a compaction live in references/setup.md, so the pointers that fire on a resume
// and at the Build step name it.
test('the resume pointers name references/setup.md', () => {
  const text = skill();
  assert.match(text, /Read references\/setup\.md when a plan's execution starts[^.\n]*resumes/, 'the Setup pointer does not cover a resume');
  assert.match(text, /references\/setup\.md \(Workspace and ledger\) when you resume a plan from its ledger/, 'the ledger pointer does not name setup.md');
});

test('the Build step names references/setup.md for the fence form of the Task Skills section', () => {
  assert.match(skill(), /the Task Skills section in its fence form when fence is detected \(after the printout in Fence, `references\/setup\.md`\)/);
});

test('SKILL.md has no pointer to a section it no longer holds', () => {
  assert.doesNotMatch(skill(), /\(see Records\)/);
});

test('the references link the prompt templates relative to references/', () => {
  for (const name of ['setup', 'final-review']) {
    assert.doesNotMatch(ref(name), /\]\((?!\.\.\/|#|https?:)[\w-]+-prompt\.md\)/, `${name}.md links a prompt template without ../`);
  }
});
