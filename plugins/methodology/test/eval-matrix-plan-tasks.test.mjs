import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefOf, commandOf, constraintsOf, promptOf, readLedger } from '../cli/lib/eval-matrix-plan-tasks.mjs';
import { readTasks } from '../skills/executing-plans/scripts/lib/plan.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'plan-tasks-')));
after(() => rmSync(root, { recursive: true, force: true }));

const PLAN = [
  '# Demo Implementation Plan', '',
  '````markdown', '## Global Constraints', '- quoted, not this plan', '````', '',
  '## Global Constraints', '', '- Keep it small.', '',
  '## Phase 1: One', '',
  '### Task 1: Add mul', '', 'Run `node --test test/a.test.mjs`.', '',
  '### Task 2: Other', 'x', '',
].join('\n');

test('briefOf is what task-brief writes', () => {
  const file = join(root, 'plan.md');
  const out = join(root, 'brief.md');
  writeFileSync(file, PLAN);
  const script = fileURLToPath(new URL('../skills/executing-plans/scripts/task-brief', import.meta.url));
  assert.equal(spawnSync(process.execPath, [script, file, '1', out], { timeout: 60_000 }).status, 0);
  assert.equal(briefOf(PLAN, readTasks(PLAN)[0]), readFileSync(out, 'utf8'));
});

test('constraintsOf is the section outside code blocks, up to the next ## heading or the end', () => {
  assert.equal(constraintsOf(PLAN), '## Global Constraints\n\n- Keep it small.\n\n');
  assert.equal(constraintsOf('## Global Constraints\n- a\n'), '## Global Constraints\n- a\n');
  // Four columns of indentation make no fence for readTasks, so the next heading still ends the section.
  assert.equal(constraintsOf('## Global Constraints\n- a\n    ```\n## Phase 1: One\n'), '## Global Constraints\n- a\n    ```\n');
  assert.equal(constraintsOf('# X\n\n## Phase 1: One\n'), null);
});

test('a fence closes only on a run of its own character, as long and with no info string; an open one runs to the end', () => {
  const section = '## Global Constraints\n~~~~\n```\n~~~\n~~~~ x\n## In the fence\n~~~~\n``` `inline` ```\n';
  assert.equal(constraintsOf(`${section}## Next\n`), section);
  assert.equal(constraintsOf('## Global Constraints\n```\n## Still inside\n'), '## Global Constraints\n```\n## Still inside\n');
  assert.equal(constraintsOf('```\n## Global Constraints\n- a\n'), null);
  assert.equal(constraintsOf('## Global Constraints\r\n- a\r\n## Next\r\n'), '## Global Constraints\n- a\n');
});

test('promptOf is the fixed prompt', () => {
  const lines = (second) => [
    'You are implementing Task 3: Add mul.', '', second, '',
    'Work from: {{WORK}} (your own git worktree and branch; use absolute paths, never touch another checkout).',
    'Commit as ONE commit with the brief\'s message.',
    'Write your full report to {{WORK}}/replay-report.md and reply with the short status contract (under 15 lines).',
  ].join('\n');
  const first = 'Read your task brief first: {{CASE}}/files/task-3-brief.md (your requirements, exact values verbatim).';
  assert.equal(promptOf({ n: 3, title: 'Add mul', constraints: 'x' }), lines(`${first} Then read {{CASE}}/files/global-constraints.md, which binds you.`));
  assert.equal(promptOf({ n: 3, title: 'Add mul', constraints: null }), lines(first));
});

test('commandOf takes the runnable command that names the most hidden tests, the last on a tie', () => {
  const H = ['test/a.test.mjs', 'test/b.test.mjs'];
  const both = 'node --test test/a.test.mjs test/b.test.mjs';
  assert.equal(commandOf(`\`${both}\` then \`node --test test/a.test.mjs\``, H, []), both);
  assert.equal(commandOf('`node --test test/a.test.mjs`\n`node --test test/b.test.mjs`', H, []), 'node --test test/b.test.mjs');
  assert.equal(commandOf('```bash\ncd /r/pkg && node --test a.test.mjs\n```', H, ['/r']), 'cd {{WORK}}/pkg && node --test a.test.mjs');
  assert.equal(commandOf('````markdown\n```\nnode --test test/a.test.mjs\n```\n````', H, []), 'node --test test/a.test.mjs');
  // A command block nested under a list item, indented six columns: commandOf reads it, as the measurement did.
  assert.equal(commandOf('- step\n\n      ```bash\n      node --test test/b.test.mjs\n      ```\n', H, []), 'node --test test/b.test.mjs');
  assert.equal(commandOf('`node --test test/c.test.mjs && node --test test/a.test.mjs`', H, []), null);
  assert.equal(commandOf('`ls test/a.test.mjs`, and prose naming test/a.test.mjs', H, []), null);
  // A hidden test is named by a whole path word of the command: a longer name that ends with its base name is no match.
  assert.equal(commandOf('`node --test test/extra.test.mjs`', ['test/a.test.mjs'], []), null);
  assert.equal(commandOf('`node --test test/tasks.test.mjs`\n`node --test test/eval-tasks.test.mjs`', ['test/tasks.test.mjs'], []), 'node --test test/tasks.test.mjs');
  assert.equal(commandOf('`node --test other/a.test.mjs`', ['test/a.test.mjs'], []), null);
});

// A stub named triqual, first on PATH: it logs its directory, GIT_DIR, TRIQUAL_TRACKING_ROOT and subcommand, then answers from two files.
function stub({ paths = { optedIn: true, plansDir: '/p' }, exported = { plans: [] }, code = 0 } = {}) {
  const bin = mkdtempSync(join(root, 'bin-'));
  const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  writeFileSync(join(bin, 'paths.out'), text(paths));
  writeFileSync(join(bin, 'export.out'), text(exported));
  writeFileSync(join(bin, 'triqual'), `#!/bin/sh\necho "$PWD|$GIT_DIR|$TRIQUAL_TRACKING_ROOT|$2" >> '${bin}/log'\ncat "${bin}/$2.out"\n[ "$2" = export ] && exit ${code}\nexit 0\n`, { mode: 0o755 });
  return { env: { PATH: `${bin}:/usr/bin:/bin`, GIT_DIR: '/nowhere', TRIQUAL_TRACKING_ROOT: '/elsewhere' }, log: () => readFileSync(join(bin, 'log'), 'utf8').trim().split('\n') };
}

test('readLedger asks triqual in the repository, without the inherited GIT variables or tracking root', () => {
  const s = stub();
  assert.deepEqual(readLedger(root, s.env), { plansDir: '/p', plans: [] });
  assert.deepEqual(s.log(), [`${root}|||paths`, `${root}|||export`]);
});

test('readLedger is null without triqual, on a failure, on no JSON object and on a repository not opted in', () => {
  for (const answer of [{ paths: { optedIn: false } }, { paths: 'not json' }, { exported: '[]' }, { exported: 'not json' }, { code: 2 }]) {
    assert.equal(readLedger(root, stub(answer).env), null, JSON.stringify(answer));
  }
  assert.equal(readLedger(root, { PATH: join(root, 'no-bin') }), null);
});

test('readLedger is null on a plansDir that is no string and on plans that are no array', () => {
  for (const answer of [{ paths: { optedIn: true } }, { exported: { plans: {} } }]) {
    assert.equal(readLedger(root, stub(answer).env), null, JSON.stringify(answer));
  }
});

test('readLedger keeps GIT_CONFIG_NOSYSTEM', () => {
  const bin = mkdtempSync(join(root, 'bin-'));
  writeFileSync(join(bin, 'triqual'), '#!/bin/sh\nprintf \'{"plansDir":"%s","plans":[]}\' "$GIT_CONFIG_NOSYSTEM"\n', { mode: 0o755 });
  assert.equal(readLedger(root, { PATH: `${bin}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: '1' })?.plansDir, '1');
});
