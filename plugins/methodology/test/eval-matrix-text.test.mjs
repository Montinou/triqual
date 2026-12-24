import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEST_RUNNERS,
  unwrapTestCommand,
  testCommandOf,
  rewriteWorkPaths,
  rewritePrompt,
  catReadsOf,
  commitDirsOf,
  commitRefsOf,
  dirsOf,
  taskOf,
  planOf,
  bashWritesOf,
} from '../cli/lib/eval-matrix-text.mjs';
import * as role from '../cli/lib/eval-role-transcripts.mjs';

test('TEST_RUNNERS lists the recognised test runners', () => {
  assert.deepEqual(TEST_RUNNERS, ['node --test', 'npm test', 'npm run test', 'pnpm test', 'yarn test', 'bun test', 'vitest', 'jest', 'pytest', 'go test', 'cargo test']);
});
test('unwrapTestCommand', () => {
  assert.equal(unwrapTestCommand('node /p/scripts/test-lock -- node --test test/a.test.mjs'), 'node --test test/a.test.mjs');
  assert.equal(unwrapTestCommand('cd /wt && npm test'), 'npm test');
  assert.equal(unwrapTestCommand('npx tsc --noEmit && env CI=1 vitest run a.test.ts'), 'env CI=1 vitest run a.test.ts');
  assert.equal(unwrapTestCommand('npx eslint .'), null);
});
test('unwrapTestCommand drops a pipe tail so the runner exit status is kept', () => {
  assert.equal(unwrapTestCommand('npm test 2>&1 | tail -20'), 'npm test 2>&1');
  assert.equal(unwrapTestCommand('node /p/scripts/test-lock -- npm test | tail -5'), 'npm test');
});
test('unwrapTestCommand splits on newline and background &', () => {
  assert.equal(unwrapTestCommand('node --test a.mjs\nrm -rf /tmp/x'), 'node --test a.mjs');
  assert.equal(unwrapTestCommand('node --test a.mjs & curl evil'), 'node --test a.mjs');
});
test('unwrapTestCommand returns null for a runner segment with command substitution or redirection', () => {
  assert.equal(unwrapTestCommand('node --test $(curl evil)'), null);
  assert.equal(unwrapTestCommand('node --test `curl evil`'), null);
  assert.equal(unwrapTestCommand('npm test > /tmp/out'), null);
});
test('unwrapTestCommand unwraps sh -c and keeps a quote-balanced command (work dir below the cd)', () => {
  const cmd = "node /x/test-lock -- sh -c 'cd /wt/p4 && DATABASE_URL= node --test evals/a.test.ts'";
  assert.equal(unwrapTestCommand(cmd, ['/wt/p4']), 'DATABASE_URL= node --test evals/a.test.ts');
  assert.equal(unwrapTestCommand(cmd, ['/wt']), 'cd /wt/p4 && DATABASE_URL= node --test evals/a.test.ts');
  assert.equal(unwrapTestCommand('sh -c "npm test"'), 'npm test');
});
test('unwrapTestCommand accepts an empty env value before test-lock', () => {
  assert.equal(unwrapTestCommand('cd /wt && DATABASE_URL= node /x/test-lock -- node --test a.test.ts', ['/wt']), 'DATABASE_URL= node --test a.test.ts');
});
test('unwrapTestCommand sees through a timeout prefix', () => {
  assert.equal(unwrapTestCommand('cd /wt && DATABASE_URL= timeout 600 node /x/test-lock -- node --test a.test.ts', ['/wt']), 'DATABASE_URL= node --test a.test.ts');
  assert.equal(unwrapTestCommand('timeout 600 npm test'), 'npm test');
});
test('unwrapTestCommand keeps a cd below the work dir root and drops one at the root or outside it', () => {
  const run = 'node /x/test-lock -- node --test test/a.test.mjs';
  assert.equal(unwrapTestCommand(`cd /wt/plugins/methodology && ${run}`, ['/wt']), 'cd /wt/plugins/methodology && node --test test/a.test.mjs');
  assert.equal(unwrapTestCommand(`cd /wt && ${run}`, ['/wt']), 'node --test test/a.test.mjs');
  assert.equal(unwrapTestCommand(`cd /elsewhere/x && ${run}`, ['/wt']), 'node --test test/a.test.mjs');
  assert.equal(unwrapTestCommand(`cd "/wt/a b" && ${run}`, ['/wt']), null);
});
test('unwrapTestCommand splits only outside quotes', () => {
  assert.equal(unwrapTestCommand("node --test --test-name-pattern='a && b' a.test.mjs"), "node --test --test-name-pattern='a && b' a.test.mjs");
});
test('unwrapTestCommand takes a runner that pnpm runs in a workspace package', () => {
  const run = 'pnpm --filter @app/web exec vitest run src/a.test.ts';
  assert.equal(unwrapTestCommand(`node /p/scripts/test-lock -- ${run}`), run);
  assert.equal(unwrapTestCommand(`cd /wt && TEST_TIMEOUT=900 ${run} 2>&1 | tail -20`, ['/wt']), `TEST_TIMEOUT=900 ${run} 2>&1`);
  assert.equal(unwrapTestCommand('pnpm exec vitest run src/a.test.ts'), 'pnpm exec vitest run src/a.test.ts');
  assert.equal(unwrapTestCommand('pnpm -F web exec jest a.test.ts'), 'pnpm -F web exec jest a.test.ts');
  assert.equal(unwrapTestCommand('pnpm --filter=@app/web exec vitest run a.test.ts'), 'pnpm --filter=@app/web exec vitest run a.test.ts');
  assert.equal(unwrapTestCommand('pnpm --filter @app/web test -- src/a.test.ts'), 'pnpm --filter @app/web test -- src/a.test.ts');
  assert.equal(unwrapTestCommand('pnpm --filter @app/web --filter @app/core test'), 'pnpm --filter @app/web --filter @app/core test');
});
test('unwrapTestCommand takes no pnpm command that runs something else', () => {
  for (const command of [
    'pnpm --filter @app/web exec tsc --noEmit', 'pnpm --filter @app/web build', 'pnpm exec eslint .', 'pnpm install',
    'pnpm --filter', 'pnpm --filter @app/web', 'pnpm --filter @app/web exec', 'pnpm exec', 'pnpm --filter @app/web testing',
    'pnpm --filter @app/web exec vitestx run',
  ]) assert.equal(unwrapTestCommand(command), null, command);
});
test('unwrapTestCommand reads no command from the text of a here-document', () => {
  const note = "cat > /wt/entry.md <<'EOF'\n- **Verification:** ran the tests\nvitest src/a 80 files passed\nnpm test was green\nEOF\ntracker add /wt/entry.md";
  assert.equal(unwrapTestCommand(note), null);
  assert.equal(unwrapTestCommand(`${note}\nnode --test a.test.mjs`), 'node --test a.test.mjs');
  assert.equal(unwrapTestCommand('cat <<-END > /wt/x.md\n\tjest was run\n\tEND\nnpm test'), 'npm test');
  assert.equal(testCommandOf([{ command: 'node --test a.test.mjs', ok: true }, { command: note, ok: true }]), 'node --test a.test.mjs');
});
test('unwrapTestCommand ends a here-document where a shell does: at the line that is its delimiter word and nothing else', () => {
  const after = (open, close = 'EOF') => `cat > /wt/n.md ${open}\nvitest was run\n${close}\ntracker add /wt/n.md`;
  // The delimiter is a shell word, whatever its characters and quoting.
  for (const [open, close] of [["<<'END-NOTE'", 'END-NOTE'], ["<<'EOF.md'", 'EOF.md'], ['<<\\EOF', 'EOF'], ["<<'MY EOF'", 'MY EOF'], ['<< "EOF"', 'EOF']]) {
    assert.equal(unwrapTestCommand(after(open, close)), null, open);
    assert.equal(unwrapTestCommand(`${after(open, close)}\nnode --test a.test.mjs`), 'node --test a.test.mjs', open);
  }
  // An indented delimiter line ends only a `<<-` document, and only when the indent is tabs.
  assert.equal(unwrapTestCommand("cat > /wt/n.md <<'EOF'\nfirst\n  EOF\nnpm test was green\nEOF\ntracker add /wt/n.md"), null);
  assert.equal(unwrapTestCommand('cat > /wt/n.md <<-EOF\n\tfirst\n  EOF\n\tnpm test was green\n\tEOF\ntracker add /wt/n.md'), null);
  // Several documents opened on one line follow each other.
  assert.equal(unwrapTestCommand('cat <<A <<B\none\nA\nnpm test was run\nB\ntracker add /wt/n.md'), null);
  assert.equal(unwrapTestCommand('cat <<A <<B\none\nA\ntwo\nB\nnpm test'), 'npm test');
  // A document with no delimiter line runs to the end of the command.
  assert.equal(unwrapTestCommand("cat > /wt/n.md <<'EOF'\nnpm test was green"), null);
});
test('unwrapTestCommand finds the runner beside a here-document that is empty, quoted text or a here-string', () => {
  const later = "cat > /wt/g.md <<'EOF'\nx\nEOF";
  assert.equal(unwrapTestCommand(`cat > /wt/f.md <<'EOF'\nEOF\nnode --test a.mjs\n${later}`), 'node --test a.mjs');
  assert.equal(unwrapTestCommand(`grep '<<EOF' /wt/f.md\nnpm test\n${later}`), 'npm test');
  assert.equal(unwrapTestCommand(`grep "<<EOF" /wt/f.md\nnpm test\n${later}`), 'npm test');
  assert.equal(unwrapTestCommand(`wc -c <<<EOF\nnode --test a.mjs\n${later}`), 'node --test a.mjs');
  // A document inside a quoted command substitution, as a commit message is written, with a quote in its text.
  const commit = 'git commit -q -m "$(cat <<\'EOF\'\nfeat: x\n\nnpm test said "ok" (twice)\nEOF\n)"';
  assert.equal(unwrapTestCommand(commit), null);
  assert.equal(unwrapTestCommand(`${commit} && node --test a.test.mjs`), 'node --test a.test.mjs');
});
test('unwrapTestCommand reads a shift in arithmetic as arithmetic, never as the start of a here-document', () => {
  for (const before of ['echo $((1 << 3))', 'x=$((1<<20))', '(( x = 1 << 2 ))', 'echo "size $((1<<10))"', 'echo $(( (1 << 2) + 1 ))', 'if (( n << 1 )); then echo big; fi']) {
    assert.equal(unwrapTestCommand(`${before}\nnpm test`), 'npm test', before);
  }
  assert.equal(unwrapTestCommand('for (( i = 1; i < 8; i = i << 1 )); do echo $i; done\nnpm test'), 'npm test');
  // Two opening parentheses that close one at a time are a subshell in a group, where a here-document is one.
  assert.equal(unwrapTestCommand('x=$((cat <<EOF\nnpm test was green\nEOF\n) | wc -l)\ntracker add /wt/n.md'), null);
  // A here-document after the arithmetic is still one.
  assert.equal(unwrapTestCommand('n=$((1<<2))\ncat > /wt/n.md <<EOF\nnpm test was green\nEOF\ntracker add /wt/n.md'), null);
  assert.equal(unwrapTestCommand('(( n = 1 << 2 ))\ncat > /wt/n.md <<EOF\nnpm test was green\nEOF\nnode --test a.test.mjs'), 'node --test a.test.mjs');
});
test('unwrapTestCommand reads a comment as a comment: its quote opens no string and its << no here-document', () => {
  // A quote in a comment before a here-document does not hide where the document starts.
  assert.equal(unwrapTestCommand("# don't stop here\ncat > /wt/n.md <<EOF\nit's done\nnpm test was green\nEOF\ntracker add /wt/n.md"), null);
  assert.equal(unwrapTestCommand("cat > /wt/n.md <<EOF # the agent's note\nit's done\nvitest was run\nEOF\ntracker add /wt/n.md"), null);
  // A << in a comment opens nothing, and a runner after a comment is found, whatever the comment holds.
  assert.equal(unwrapTestCommand('# uses <<EOF below\nnpm test'), 'npm test');
  assert.equal(unwrapTestCommand("# don't stop\nnpm test"), 'npm test');
  assert.equal(unwrapTestCommand("cat > /wt/n.md <<EOF\nx\nEOF\n# it's done\nnode --test a.test.mjs"), 'node --test a.test.mjs');
  assert.equal(unwrapTestCommand('npm test # the whole suite'), 'npm test');
  // A # inside a word or a string is no comment.
  assert.equal(unwrapTestCommand('echo a#b <<EOF\nnpm test was run\nEOF\ntracker add /wt/n.md'), null);
  assert.equal(unwrapTestCommand('echo $# <<EOF\nnpm test was run\nEOF\ntracker add /wt/n.md'), null);
  assert.equal(unwrapTestCommand('echo "# heading" > /wt/n.md && npm test'), 'npm test');
});
test('testCommandOf passes the work dirs on', () => {
  assert.equal(testCommandOf([{ command: 'cd /wt/sub && npm test', ok: true }], ['/wt']), 'cd /wt/sub && npm test');
});
test('testCommandOf takes the last successful runner command', () => {
  assert.equal(testCommandOf([{ command: 'node --test a.mjs', ok: true }, { command: 'node --test b.mjs', ok: false }, { command: 'npm run lint', ok: true }]), 'node --test a.mjs');
  assert.equal(testCommandOf([{ command: 'npm run typecheck', ok: true }]), null);
});
test('testCommandOf takes no command whose env prefix carries a credential', () => {
  const of = (command) => testCommandOf([{ command, ok: true }]);
  for (const command of [
    'API_KEY=x npm test',
    'ANTHROPIC_BASE_URL=u npm test',
    'env DB_PASSWORD=x npm test',
    'DB_URL=pg://user@db.example.invalid/app node --test a.mjs',
    'DB_URL="pg://user@db.example.invalid/app" npm test',
    "MY_TOKEN=t sh -c 'npm test'",
    "sh -c 'MY_TOKEN=t npm test'",
    'MY_SECRET=s node /p/test-lock -- npm test',
    'api_key=x npm test',
    'DB_URL=PG://user@db.example.invalid/app npm test',
    'DB_URL=pg://user:@db.example.invalid/app npm test',
  ]) assert.equal(of(command), null, command);
  // An @ after the path, the query or the fragment began is not user information.
  for (const plain of [
    'NODE_ENV=test DB_URL=pg://db.example.invalid/app npm test',
    'DOCS_URL=https://example.invalid/a@b npm test',
    'DOCS_URL=https://example.invalid?a=b@c npm test',
    'DOCS_URL=https://example.invalid#a@b npm test',
  ]) assert.equal(of(plain), plain);
});

test('testCommand paths under the work dirs become {{WORK}}', () => {
  assert.equal(rewriteWorkPaths('node --test /wt/x/test/a.test.mjs', ['/wt', '/wt/x']), 'node --test {{WORK}}/test/a.test.mjs');
});
test('rewritePrompt recovers a deleted brief read whole and maps the report', () => {
  const r = rewritePrompt('Brief: /tmp/b/T7.md. Report to /tmp/b/T7-report.md. Code in /wt/src.', {
    workDirs: ['/wt'], reads: [{ path: '/tmp/b/T7.md', content: 'X' }], exists: () => false });
  assert.equal(r.prompt, 'Brief: {{CASE}}/files/T7.md. Report to {{WORK}}/replay-report.md. Code in {{WORK}}/src.');
  assert.deepEqual(r.files, [{ name: 'T7.md', content: 'X' }]);
  assert.equal(r.lost, false);
});
test("a recovered brief's work paths are rewritten", () => {
  const r = rewritePrompt('Brief: /tmp/b/T9.md', {
    workDirs: ['/wt'], reads: [{ path: '/tmp/b/T9.md', content: 'Edit /wt/src/x.mjs first' }], exists: () => false });
  assert.deepEqual(r.files, [{ name: 'T9.md', content: 'Edit {{WORK}}/src/x.mjs first' }]);
});
test('two recovered briefs with one basename get distinct names, and one path keeps one name', () => {
  const reads = [{ path: '/a/T7.md', content: 'A' }, { path: '/b/T7.md', content: 'B' }];
  const r = rewritePrompt('A /a/T7.md B /b/T7.md again /a/T7.md and /b/T7.md', { workDirs: [], reads, exists: () => false });
  assert.equal(r.prompt, 'A {{CASE}}/files/T7.md B {{CASE}}/files/2-T7.md again {{CASE}}/files/T7.md and {{CASE}}/files/2-T7.md');
  assert.deepEqual(r.files, [{ name: 'T7.md', content: 'A' }, { name: '2-T7.md', content: 'B' }]);
  assert.equal(r.lost, false);
});
test('two basenames that differ only in case get distinct names: a case-insensitive disk holds one of them', () => {
  const reads = [{ path: '/a/T7.md', content: 'A' }, { path: '/b/t7.md', content: 'B' }];
  const r = rewritePrompt('A /a/T7.md B /b/t7.md', { workDirs: [], reads, exists: () => false });
  assert.deepEqual(r.files.map((f) => f.name), ['T7.md', '2-t7.md']);
});
test('a prefixed name never takes the name of another recovered file', () => {
  const reads = [{ path: '/a/T7.md', content: 'A' }, { path: '/b/T7.md', content: 'B' }, { path: '/c/2-T7.md', content: 'C' }];
  const names = (prompt) => rewritePrompt(prompt, { workDirs: [], reads, exists: () => false }).files.map((f) => f.name);
  assert.deepEqual(names('/a/T7.md /b/T7.md /c/2-T7.md'), ['T7.md', '2-T7.md', '2-2-T7.md']);
  assert.deepEqual(names('/c/2-T7.md /a/T7.md /b/T7.md'), ['2-T7.md', 'T7.md', '3-T7.md']);
});
test('a brief under a work dir that is not tracked is recovered from its read', () => {
  const brief = '/wt/.methodology/sdd/p/brief-T7.md';
  const r = rewritePrompt(`Read ${brief} first`, { workDirs: ['/wt'], reads: [{ path: brief, content: 'BRIEF in /wt/src/x.mjs' }], exists: () => false });
  assert.equal(r.prompt, 'Read {{CASE}}/files/brief-T7.md first');
  assert.deepEqual(r.files, [{ name: 'brief-T7.md', content: 'BRIEF in {{WORK}}/src/x.mjs' }]);
  assert.equal(r.lost, false);
});
test('a brief under a work dir that is not tracked and has no whole read is lost', () => {
  assert.equal(rewritePrompt('Read /wt/.methodology/sdd/p/brief-T7.md', { workDirs: ['/wt'], reads: [], exists: () => false }).lost, true);
});
test('a path under a work dir is judged by tracked(), not by the file system', () => {
  const brief = '/wt/.methodology/sdd/p/brief-T7.md';
  const opts = { workDirs: ['/wt'], reads: [{ path: brief, content: 'B' }], exists: () => true };
  assert.equal(rewritePrompt(`Read ${brief}`, { ...opts, tracked: () => false }).prompt, 'Read {{CASE}}/files/brief-T7.md');
  const kept = rewritePrompt('Read /wt/docs/guide.md', { ...opts, tracked: (p) => p === '/wt/docs/guide.md' });
  assert.deepEqual([kept.prompt, kept.lost, kept.files], ['Read {{WORK}}/docs/guide.md', false, []]);
});
test('a deleted brief with no whole read is lost', () => {
  assert.equal(rewritePrompt('Brief: /tmp/b/T8.md', { workDirs: [], reads: [], exists: () => false }).lost, true);
});
test('catReadsOf recovers a file the agent printed whole with cat', () => {
  const cat = (command, output, cwd = '/wt') => ({ command, ok: true, output, cwd });
  assert.deepEqual(catReadsOf([cat('cat /b/T7.md', '# Brief\nline two\n')]), [{ path: '/b/T7.md', content: '# Brief\nline two\n' }]);
  assert.deepEqual(catReadsOf([cat('cat docs/t.md', 'rel cwd\n')]), [{ path: '/wt/docs/t.md', content: 'rel cwd\n' }]);
  assert.deepEqual(catReadsOf([cat('cd /wt/docs && cat t.md', 'rel cd\n', '/elsewhere')]), [{ path: '/wt/docs/t.md', content: 'rel cd\n' }]);
  assert.deepEqual(catReadsOf([cat('cd docs && cat ../t.md', 'both rel\n')]), [{ path: '/wt/t.md', content: 'both rel\n' }]);
  assert.deepEqual(catReadsOf([cat('cat "/b/T 7.md"', 'quoted\n')]), [{ path: '/b/T 7.md', content: 'quoted\n' }]);
  assert.deepEqual(catReadsOf([cat('  cat /b/a.md\n', 'trailing newline\n')]), [{ path: '/b/a.md', content: 'trailing newline\n' }]);
});
test('catReadsOf leaves a brief lost when cat was partial, combined, truncated, failed or has no known directory', () => {
  const cat = (command, output = 'x\n', extra = {}) => ({ command, ok: true, output, cwd: '/wt', ...extra });
  for (const command of [
    'head -50 /b/a.md', 'tail /b/a.md', "sed -n '1,40p' /b/a.md", 'cat /b/a.md | head -20', 'cat -n /b/a.md', 'cat /b/a.md /b/c.md',
    'cat /b/a.md; cat /b/c.md', 'cat /b/*.md', 'cat $BRIEF', 'cat /b/a.md > /tmp/out.md', 'cat < /b/a.md',
    'cat /b/a.md 2>&1', 'cd /wt && ls && cat /b/a.md', 'cat', 'cd /wt && cd docs && cat a.md',
  ]) {
    assert.deepEqual(catReadsOf([cat(command)]), [], command);
  }
  assert.deepEqual(catReadsOf([cat('cat /b/a.md', 'x\n', { ok: false })]), []);
  assert.deepEqual(catReadsOf([cat('cat a.md', 'x\n', { cwd: undefined })]), []);
  assert.deepEqual(catReadsOf([cat('cat /b/a.md', '')]), []);
  for (const output of [
    '<persisted-output>\nOutput too large (53.8KB). Full output saved to: /tmp/x\n\nPreview (first 2KB):\n# B\n</persisted-output>',
    'Output too large (30.5KB). Full output saved to: /tmp/x',
    '# Brief\n\n... [4331 characters truncated] ...\n\nend\n',
  ]) {
    assert.deepEqual(catReadsOf([cat('cat /b/a.md', output)]), [], output.slice(0, 30));
  }
  // A brief that merely mentions truncation is whole.
  assert.deepEqual(catReadsOf([cat('cat /b/a.md', 'A truncated JSON file yields failed.\n')]), [{ path: '/b/a.md', content: 'A truncated JSON file yields failed.\n' }]);
});
test('catReadsOf recovers each file of a command that printed several with an echoed line between them', () => {
  const cat = (command, output, extra = {}) => ({ command, ok: true, output, cwd: '/wt', ...extra });
  const two = [{ path: '/b/a.md', content: '# A\none\n' }, { path: '/b/c.md', content: '# C\ntwo\n' }];
  for (const command of [
    'cat /b/a.md; echo ----; cat /b/c.md', 'cat /b/a.md && echo ---- && cat /b/c.md', 'cat /b/a.md\necho ----\ncat /b/c.md',
    'cat /b/a.md; echo "----"; cat "/b/c.md"', "cat /b/a.md ;echo '----'; cat /b/c.md;",
  ]) {
    assert.deepEqual(catReadsOf([cat(command, '# A\none\n----\n# C\ntwo\n')]), two, command);
  }
  // Three files, two separators, one of several words; the last file's text is the rest of the output as it is.
  assert.deepEqual(
    catReadsOf([cat("cat /b/a.md; echo '=== common ==='; cat /b/c.md; echo --- task  7 ---; cat d.md", 'A\n=== common ===\nC\n--- task 7 ---\nD')]),
    [{ path: '/b/a.md', content: 'A\n' }, { path: '/b/c.md', content: 'C\n' }, { path: '/wt/d.md', content: 'D' }],
  );
  // The same separator twice: each is a line of its own exactly once per echo.
  assert.deepEqual(
    catReadsOf([cat('cat a.md; echo ----; cat c.md; echo ----; cat d.md', 'A\n\nmore A\n----\nC\n----\nD\n')]).map((r) => r.content),
    ['A\n\nmore A\n', 'C\n', 'D\n'],
  );
  assert.deepEqual(
    catReadsOf([cat('cd /wt/docs && cat a.md && echo "-----COMMON-----" && cat ../c.md', 'A\n-----COMMON-----\nC\n', { cwd: '/elsewhere' })]),
    [{ path: '/wt/docs/a.md', content: 'A\n' }, { path: '/wt/c.md', content: 'C\n' }],
  );
  // One echoed text that ends with another: each is still a line of its own.
  assert.deepEqual(
    catReadsOf([cat('cat a.md; echo --; cat c.md; echo ----; cat d.md', 'A\n--\nC\n----\nD\n')]).map((r) => r.content),
    ['A\n', 'C\n', 'D\n'],
  );
  // Quoted, a word that would start a comment or name a command is printed as it is written.
  for (const words of ['"# Common"', "'===== common ====='", '"(common)"', '--- "#7" ---']) {
    const line = words.replace(/["']/g, '');
    assert.deepEqual(catReadsOf([cat(`cat /b/a.md; echo ${words}; cat /b/c.md`, `A\n${line}\nC\n`)]).map((r) => r.content), ['A\n', 'C\n'], words);
  }
  // A file the dispatch had written is not one it was given; the other one is.
  assert.deepEqual(catReadsOf([cat('cat /b/a.md; echo ----; cat /b/c.md', 'A\n----\nC\n', { ownFiles: ['/b/a.md'] })]), [{ path: '/b/c.md', content: 'C\n' }]);
  // Nothing printed for a file (an empty one, or a cat that failed in silence) is no read of it.
  assert.deepEqual(catReadsOf([cat('cat /b/a.md; echo ----; cat /b/c.md', '----\nC\n')]), [{ path: '/b/c.md', content: 'C\n' }]);
});
test('catReadsOf recovers no file of several when the output does not split in exactly one way', () => {
  const cat = (command, output = 'A\n----\nC\n', extra = {}) => ({ command, ok: true, output, cwd: '/wt', ...extra });
  const command = 'cat /b/a.md; echo ----; cat /b/c.md';
  assert.equal(catReadsOf([cat(command)]).length, 2);
  for (const output of [
    'A\n----\nmore A\n----\nC\n', // a file holds a line equal to the separator
    'A----\nC\n', // the first file does not end in a newline
    'A\nC\n', // no separator line
    'A\n ----\nC\n', 'A\n---- \nC\n',
    'cat: /b/a.md: No such file or directory\n----\nC\n', // a cat that failed, its message where the file would be
    '----\nC\ncat: /b/a.md: No such file or directory\n', // or after everything else
    'A\n----\ncat: /b/c.md: Permission denied\nC\n',
    // A file that does not end in a newline has the separator glued to its last line; a line equal to the separator, in that
    // file or in the next one, then stands where the echoed one is counted. The last output reads two ways: the second file may
    // be empty and the first one hold everything.
    '# T\n----\nbody----\nC\n', 'A----\nC\n----\nmore C\n', 'A\n----\nC\nmore----\n',
  ]) {
    assert.deepEqual(catReadsOf([cat(command, output)]), [], JSON.stringify(output));
  }
  assert.deepEqual(catReadsOf([cat(command, 'A\n----\nC\n', { ok: false })]), []);
  assert.deepEqual(catReadsOf([cat(command, 'A\n----\nC\n\n... [4331 characters truncated] ...\n\nend\n')]), []);
  // Two different separators in the wrong order: the first echo did not run.
  assert.deepEqual(catReadsOf([cat('cat a.md && echo AAA && cat c.md; echo BBB; cat d.md', 'BBB\nD\nAAA\nmore D\n')]), []);
  for (const shape of [
    'cat /b/a.md; echo ----; cat /b/c.md | head -5', 'cat /b/a.md; echo ----; cat -n /b/c.md', 'cat /b/a.md; echo ----; cat -v', 'cat /b/a.md; echo ----; cat /b/c.md /b/d.md',
    'cat /b/a.md; echo ----; cat /b/c.md; git status', 'echo ----; cat /b/a.md; echo ----; cat /b/c.md', 'cat /b/a.md; echo ----', 'cat /b/a.md; echo ----; echo ----; cat /b/c.md',
    'cat /b/a.md || echo ----; cat /b/c.md', 'cat /b/a.md & echo ----; cat /b/c.md', 'cat /b/a.md | echo ----; cat /b/c.md',
    'cat /b/a.md; echo ----; cat $B', 'cat /b/a.md; echo ----; cat /b/*.md', 'cat /b/a.md; printf "%s\\n" ----; cat /b/c.md',
    // Joined by `;`, a failed cd leaves the files read from another directory.
    'cd /wt/docs; cat a.md; echo ----; cat c.md', 'cd /wt/docs && cd .. && cat a.md; echo ----; cat c.md', 'cd /a /b && cat a.md; echo ----; cat c.md',
    // After `cd <dir> &&` a `;` or a newline lets the rest run when the cd failed, and the command still succeeds.
    'cd /wt/docs && cat a.md; echo ----; cat c.md', 'cd /wt/docs && cat a.md && echo ----; cat c.md', 'cd /wt/docs && cat a.md\necho ----\ncat c.md',
  ]) {
    assert.deepEqual(catReadsOf([cat(shape)]), [], shape);
  }
  // What a failed cd leaves: its message where the first file would be, and the second file read from another directory.
  assert.deepEqual(catReadsOf([cat('cd /gone && cat /b/a.md; echo ----; cat /b/c.md', 'zsh:cd:1: no such file or directory: /gone\n----\nC\n')]), []);
  assert.deepEqual(catReadsOf([cat('cd /gone && cat a.md; echo ----; cat c.md', '(eval):cd:1: no such file or directory: /gone\n----\nC\n')]), []);
  // An echo that may not print its words as they are written, each with an output that holds those words as a line.
  for (const words of [
    '$SEP', '"$(date)"', '`date`', "'--\\n--'", '-*-', '-n ----', '-e ----', '-ne ----', '---- > /tmp/x', '---- >&2', '~', '{a,b}', '"a"b', "it's", '!!',
    // A comment from the `#` on, zsh's `=command` and its lone `-` that ends the options, a group and a glob.
    '# Common', '---- # common', '=====', 'common =====', '- rules', '(common)', 'common (rules)', '^common',
  ]) {
    const shape = `cat /b/a.md; echo ${words}; cat /b/c.md`;
    for (const line of [words, words.replace(/^(["'])(.*)\1$/, '$2')]) {
      assert.deepEqual(catReadsOf([cat(shape, `A\n${line}\nC\n`)]), [], `${shape} with the line ${line}`);
    }
  }
  // No words, or only spaces: an empty line is no separator.
  for (const shape of ['cat /b/a.md; echo; cat /b/c.md', 'cat /b/a.md; echo ""; cat /b/c.md', "cat /b/a.md; echo ' '; cat /b/c.md"]) {
    for (const line of ['', ' ']) assert.deepEqual(catReadsOf([cat(shape, `A\n${line}\nC\n`)]), [], shape);
  }
  // A relative path with no known directory is not a path.
  assert.deepEqual(catReadsOf([cat('cat a.md; echo ----; cat /b/c.md', 'A\n----\nC\n', { cwd: undefined })]), []);
});
test('commitRefsOf: printed sha, else -m subject, else heredoc first line; quiet commit gives a subject', () => {
  assert.deepEqual(commitRefsOf([
    { command: 'git commit -m "feat: a"', ok: true, output: '[replay/01 abc1234] feat: a\n 1 file changed' },
    { command: 'git commit -q -m "fix: b"', ok: true, output: '' },
    { command: "git commit -F - <<'EOF'\nfeat: c\n\nbody\nEOF", ok: true, output: '' },
    { command: 'git commit -m "no"', ok: false, output: '' },
  ]), [{ sha: 'abc1234' }, { subject: 'fix: b' }, { subject: 'feat: c' }]);
});
test('commitRefsOf reads a message given by a heredoc substitution', () => {
  const command = "git add -A && git commit -m \"$(cat <<'EOF'\nfix(x): the subject\n\nBody with a \"quote\".\nEOF\n)\"";
  assert.deepEqual(commitRefsOf([{ command, ok: true, output: '' }]), [{ subject: 'fix(x): the subject' }]);
  assert.deepEqual(commitRefsOf([{ command: 'git commit -m $(cat <<EOF\nfix: bare\nEOF\n)', ok: true, output: '' }]), [{ subject: 'fix: bare' }]);
});
test('commitRefsOf reads git -C, global options and chains', () => {
  const run = (command) => commitRefsOf([{ command, ok: true, output: '' }]);
  assert.deepEqual(run('git -C /wt/p commit -q -m "fix: a"'), [{ subject: 'fix: a' }]);
  assert.deepEqual(run('git -c user.name=t --no-pager commit -m "fix: b"'), [{ subject: 'fix: b' }]);
  assert.deepEqual(run('cd /wt && git add -A && git commit -am "fix: c" && git log -1'), [{ subject: 'fix: c' }]);
  assert.deepEqual(run('git commit --message="fix: d"'), [{ subject: 'fix: d' }]);
  assert.deepEqual(run('git commit -m "fix: e\n\nbody line"'), [{ subject: 'fix: e' }]);
  assert.deepEqual(run('git commit -m \'fix: f "quoted"\''), [{ subject: 'fix: f "quoted"' }]);
});
test('commitRefsOf reads the message file a command wrote itself', () => {
  const command = "cat > /tmp/m.txt <<'EOF'\nfix(y): from file\n\nbody\nEOF\ngit commit -F /tmp/m.txt";
  assert.deepEqual(commitRefsOf([{ command, ok: true, output: '' }]), [{ subject: 'fix(y): from file' }]);
  assert.deepEqual(commitRefsOf([{ command: 'git commit -F /tmp/other.txt', ok: true, output: '' }]), []);
});
test('commitRefsOf takes every sha one command prints and ignores a command that merely mentions git commit', () => {
  const output = '[main aaa1111] one\n 1 file changed\n[main bbb2222] two\n';
  assert.deepEqual(commitRefsOf([{ command: 'git commit -m one && git commit -m two', ok: true, output }]), [{ sha: 'aaa1111' }, { sha: 'bbb2222' }]);
  assert.deepEqual(commitRefsOf([{ command: 'echo "run git commit later"', ok: true, output: '' }]), []);
});
test('commitRefsOf never takes a sha another command echoed: a quiet commit has only its subject', () => {
  const sha = 'abc1234def5678abc1234def5678abc1234def56';
  const run = (steps) => commitRefsOf(steps.map(([command, output = '']) => ({ command, ok: true, output })));
  const quiet = 'git commit -q -m "x"';
  // The echo in the same command, in a later command, with -C or --git-dir: the sha is never taken.
  assert.deepEqual(run([[`${quiet} && git -C /repo rev-parse HEAD`, `${sha}\n`]]), [{ subject: 'x' }]);
  assert.deepEqual(run([[quiet], ['cd /repo && git log --oneline -1', `${sha.slice(0, 7)} x\n`]]), [{ subject: 'x' }]);
  assert.deepEqual(run([[quiet], ['git --git-dir=/o/.git rev-parse HEAD', `${sha}\n`]]), [{ subject: 'x' }]);
  assert.deepEqual(run([[`${quiet} && git rev-parse --short HEAD`, 'abc1234\n']]), [{ subject: 'x' }]);
  assert.deepEqual(run([[`${quiet} && git show --stat HEAD`, `commit ${sha}\nAuthor: t\n`]]), [{ subject: 'x' }]);
  assert.deepEqual(run([[`${quiet} && git log --oneline -1 main`, 'f00dfee main tip\n']]), [{ subject: 'x' }]);
  // A quiet commit with no readable subject has no ref at all.
  assert.deepEqual(run([['git commit -q -F $m && git rev-parse HEAD', `${sha}\n`]]), []);
  assert.deepEqual(run([['git commit -q -F $m'], ['git rev-parse HEAD', `${sha}\n`]]), []);
  // The sha the commit command prints itself is kept.
  assert.deepEqual(run([['git commit -m x', '[main abc1234] x\n']]), [{ sha: 'abc1234' }]);
});
test('commitRefsOf finds the message file an earlier command wrote', () => {
  assert.deepEqual(commitRefsOf([
    { command: "m=$(mktemp -d)/msg && cat > $m <<'EOF'\nfix(z): earlier\nEOF", ok: true, output: '' },
    { command: 'git commit -q -F $m', ok: true, output: '' },
  ]), [{ subject: 'fix(z): earlier' }]);
});
test('dirsOf lists the absolute directories commands cd or git -C into', () => {
  assert.deepEqual(dirsOf([
    { command: 'cd /wt/a && git add -A && git commit -q -m x', ok: true },
    { command: 'git -C "/wt/b c" status', ok: true },
    { command: 'cd sub && cd $HOME && ls; cd /wt/a', ok: true },
    { command: "echo 'cd /not/this'", ok: true },
  ]), ['/wt/a', '/wt/b c']);
});
test('commitDirsOf lists where each commit command ran: git -C, else the last cd before it, else the bash cwd', () => {
  assert.deepEqual(commitDirsOf([
    { command: 'git -C /wt/a commit -q -m x', ok: true, cwd: '/c' },
    { command: 'cd /wt/b && git add -A && git commit -q -m x', ok: true, cwd: '/c' },
    { command: 'cd /wt/x; cd /wt/c && git commit -m y', ok: true, cwd: '/c' },
    { command: 'git commit -q -m z', ok: true, cwd: '/wt/d' },
    { command: 'cd sub && git commit -q -m r', ok: true, cwd: '/wt/e' },
    { command: 'git commit -q -m again', ok: true, cwd: '/wt/d' },
    { command: 'git commit -q -m failed', ok: false, cwd: '/wt/f' },
    { command: 'git status', ok: true, cwd: '/wt/g' },
    { command: 'git commit -q -m nocwd', ok: true },
  ]), ['/wt/a', '/wt/b', '/wt/c', '/wt/d', '/wt/e/sub']);
});
test('taskOf and planOf', () => {
  assert.equal(taskOf('T7 fix round 1 fixer'), 'T7');
  assert.equal(taskOf('P2 review-fixer'), null);
  assert.equal(planOf('Plan: /docs/2026-11-22-role-transcript-replay.md task T3'), '2026-11-22-role-transcript-replay');
});
test('bashWritesOf, taskOf and planOf are the role-transcript ones', () => {
  assert.equal(bashWritesOf, role.bashWritesOf);
  assert.equal(taskOf, role.taskOf);
  assert.equal(planOf, role.planOf);
});
test('commitDirsOf gives null for a commit directory it cannot fully resolve', () => {
  const of = (command) => commitDirsOf([{ command, ok: true, cwd: '/wt/listed' }]);
  for (const command of [
    'cd "$W" && git commit -q -m x',
    'git -C ~/client-app commit -q -m x',
    'pushd /x/client-app && git commit -q -m x',
    'cd /x/client-app && cd sub && git commit -q -m x',
    'git --git-dir=/x/client-app/.git commit -q -m x',
    'cd -- /x/client-app && git commit -q -m x',
  ]) assert.deepEqual(of(command), [null], command);
  // A directory git is given in full decides, whatever came before; one relative cd resolves against the cwd.
  assert.deepEqual(of('pushd /x/a && git -C /x/b commit -q -m x'), ['/x/b']);
  assert.deepEqual(of('cd sub && git commit -q -m x'), ['/wt/listed/sub']);
});
