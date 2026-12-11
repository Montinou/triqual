// Tests for the slice harvest: lib/eval-slices-paths.mjs, lib/eval-slices-harvest.mjs and cli/eval-slices-harvest.mjs.
// Every transcript is synthetic and in a temp directory; git and spawn are fakes; no real home, no model, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sliceRolesPath, slicesPaths } from '../cli/lib/eval-slices-paths.mjs';
import { EXCLUDE_REASONS, contextLimit, harvestRole } from '../cli/lib/eval-slices-harvest.mjs';
import { originalEffort } from '../cli/lib/eval-slices-effort.mjs';
import { main, SUMMARY } from '../cli/eval-slices-harvest.mjs';

const ROLE = 'tdd-implementer';
const SENTINEL = 'SENTINEL-TEXT-9d3f1c';
const MODEL = 'claude-sonnet-4-6';
const V1 = '2.1.100';
const V2 = '2.1.200';
const SHA = 'a'.repeat(40);
const ROLE_FILE = `---\nname: ${ROLE}\nmodel: sonnet\neffort: high\n---\nbody\n`;
const ROWS = [{ role: ROLE, task_key: 'T1', at: '2026-11-20T11:00:00Z', effort: 'low' }];
const TEMPLATE = (ccVersion) => ({ v: 1, ccVersion, role: ROLE, system: 'You are the role.', tools: [{ name: 'Read', input_schema: { type: 'object' } }], capturedAt: '2026-11-01T00:00:00Z' });

const text = (t) => ({ type: 'text', text: t });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

// The 14 lines of a tdd-implementer subagent transcript: test-write at 7, impl-after-red at 11, claim-done at 13.
// Line 0 carries no `version`: the first string `version` is on line 1. `blob` pads the tool result at line 12.
function subagent({ version, at, blob = 'ok' }) {
  const base = (o) => ({ version, timestamp: at, cwd: '/r', ...o });
  const asst = (id, ...content) => JSON.stringify(base({ type: 'assistant', message: { id, role: 'assistant', model: MODEL, content } }));
  const user = (content) => JSON.stringify(base({ type: 'user', message: { role: 'user', content } }));
  const result = (id, body, isError) => user([{ type: 'tool_result', tool_use_id: id, content: body, ...(isError ? { is_error: true } : {}) }]);
  const first = JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: `implement the task ${SENTINEL}` } });
  return [
    first,
    asst('m1', text(`plan ${SENTINEL}`), use('t1', 'Grep', { pattern: 'x' })),
    asst('m2', text('look')),
    asst('m2', use('t2', 'Read', { file_path: '/r/src/a.mjs' })),
    result('t1', 'ok'),
    asst('m3', use('t3', 'Edit', { file_path: '/r/src/early.mjs' })),
    result('t3', 'ok'),
    asst('m4', use('t4', 'Write', { file_path: '/r/test/a.test.mjs', content: 'x' })),
    result('t4', 'ok'),
    asst('m5', use('t5', 'Bash', { command: 'node --test test/a.test.mjs' })),
    result('t5', 'fail', true),
    asst('m6', use('t6', 'Edit', { file_path: '/r/src/a.mjs' })),
    result('t6', blob),
    asst('m7', text('done')),
  ];
}

// A dispatch of the main transcript (Agent tool use and its result naming the subagent), at 10:0<n> on 2026-11-20.
function dispatchLines(n, { id, task, agentId }) {
  const at = `2026-11-20T10:0${n}:00Z`;
  const prompt = `Implement ${task} of plan 2026-11-01-demo-plan`;
  return [
    JSON.stringify({ type: 'assistant', timestamp: at, cwd: '/r', message: { role: 'assistant', content: [use(id, 'Agent', { subagent_type: `roles:${ROLE}`, description: `${task} impl`, prompt })] } }),
    JSON.stringify({ type: 'user', timestamp: at, cwd: '/r', toolUseResult: { agentId }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `done agentId: ${agentId}` }] } }),
  ];
}

const writeLines = (file, lines) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${lines.join('\n')}\n`); };

// The temp tree: transcripts root, evals dir, a checkout with a role-file directory. Dispatches:
//   A aaa1 T1 v1 (activity effort low), B bbb2 T2 v1 (role-file effort high), C ccc3 T3 v2 (no template at first),
//   D ../../x (agent id is not hex), E eee5 T5 v1 (claim-done prefix over the context limit), F fff6 T6 v1 (transcript from
//   before the role file's history: no effort).
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'slices-harvest-'));
  const root = join(dir, 'transcripts');
  const evals = join(dir, 'evals');
  const checkout = join(dir, 'checkout');
  mkdirSync(join(checkout, 'plugins', 'roles', 'agents'), { recursive: true });
  const sub = (id) => join(root, 'proj', 'sess', 'subagents', `agent-${id}.jsonl`);
  writeLines(sub('aaa1'), subagent({ version: V1, at: '2026-11-20T10:30:00Z' }));
  writeLines(sub('bbb2'), subagent({ version: V1, at: '2026-11-20T10:30:00Z' }));
  writeLines(sub('ccc3'), subagent({ version: V2, at: '2026-11-20T10:30:00Z' }));
  writeLines(sub('eee5'), subagent({ version: V1, at: '2026-11-20T10:30:00Z', blob: 'x'.repeat(800_000) }));
  writeLines(sub('fff6'), subagent({ version: V1, at: '2026-10-01T10:30:00Z' }));
  writeLines(join(root, 'proj', 'sess.jsonl'), [
    ...dispatchLines(1, { id: 'toolu_a', task: 'T1', agentId: 'aaa1' }),
    ...dispatchLines(2, { id: 'toolu_b', task: 'T2', agentId: 'bbb2' }),
    ...dispatchLines(3, { id: 'toolu_c', task: 'T3', agentId: 'ccc3' }),
    ...dispatchLines(4, { id: 'toolu_d', task: 'T4', agentId: '../../x' }),
    ...dispatchLines(5, { id: 'toolu_e', task: 'T5', agentId: 'eee5' }),
    ...dispatchLines(6, { id: 'toolu_f', task: 'T6', agentId: 'fff6' }),
  ]);
  const env = { TRIQUAL_EVALS_DIR: evals, TRIQUAL_TRANSCRIPTS_DIR: root, HOME: dir };
  const paths = slicesPaths(env, dir);
  const templateFile = (version) => join(paths.templates, version, `${ROLE}.json`);
  const addTemplate = (version) => { mkdirSync(dirname(templateFile(version)), { recursive: true }); writeFileSync(templateFile(version), JSON.stringify(TEMPLATE(version))); };
  addTemplate(V1);
  const spawnCalls = [];
  const spawn = (bin, args) => { spawnCalls.push({ bin, args }); return { code: 0, stdout: JSON.stringify(ROWS) }; };
  // The role file has history only from 2026-11-01 on.
  const git = (cwd, args) => {
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${checkout}\n` };
    if (args[0] === 'log') return { status: 0, stdout: args.find((a) => a.startsWith('--before=')).slice('--before='.length) >= '2026-11-01' ? `${SHA}\n` : '' };
    if (args[0] === 'show') return { status: 0, stdout: ROLE_FILE };
    return { status: 1, stdout: '' };
  };
  const effortOf = (d) => originalEffort({ ...d, checkout, spawn, git });
  return { dir, root, evals, checkout, env, paths, addTemplate, spawn, spawnCalls, git, effortOf, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const casesOf = (paths) => readdirSync(paths.cases).sort();
const readCase = (paths, id) => JSON.parse(readFileSync(join(paths.cases, `${id}.json`), 'utf8'));
const filesUnder = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name)).sort();
const harvest = (f, extra = {}) => harvestRole({ role: ROLE, root: f.root, paths: f.paths, effortOf: f.effortOf, ...extra });

test('slicesPaths and sliceRolesPath follow the Shared Contracts', () => {
  const env = { TRIQUAL_EVALS_DIR: '/e' };
  assert.deepEqual(slicesPaths(env, '/h'), {
    root: '/e/slices', templates: '/e/slices/templates', cases: '/e/slices/cases', results: '/e/slices/results.jsonl',
    verdicts: '/e/slices/verdicts.jsonl', gold: '/e/slices/gold.jsonl', calibration: '/e/slices/calibration.jsonl',
    reports: '/e/slices/reports', state: '/e/slices/state.json', arms: '/e/slices/arms',
  });
  assert.equal(slicesPaths({}, '/h').root, '/h/.local/share/triqual/evals/slices');
  assert.equal(slicesPaths({ XDG_DATA_HOME: '/x' }, '/h').cases, '/x/triqual/evals/slices/cases');
  assert.equal(sliceRolesPath({ TRIQUAL_SLICE_ROLES_FILE: '/r.json' }, '/h'), '/r.json');
  assert.equal(sliceRolesPath({}, '/h'), '/h/.config/triqual/slice-roles.json');
  assert.equal(sliceRolesPath({ XDG_CONFIG_HOME: '/c' }, '/h'), '/c/triqual/slice-roles.json');
});

test('contextLimit is 1 000 000 for a [1m] model id and 200 000 otherwise', () => {
  assert.equal(contextLimit('claude-opus-4-7[1m]'), 1_000_000);
  assert.equal(contextLimit('claude-opus-4-7'), 200_000);
  assert.equal(contextLimit(undefined), 200_000);
  assert.deepEqual(EXCLUDE_REASONS, ['no-transcript', 'no-template', 'context', 'no-effort']);
});

test('harvestRole writes each kind once per transcript with model, effort and the normalized turn', () => {
  const f = fixture();
  try {
    const r = harvest(f);
    assert.deepEqual(readdirSync(f.paths.cases).sort(), [
      'aaa1-claim-done.json', 'aaa1-impl-after-red.json', 'aaa1-test-write.json',
      'bbb2-claim-done.json', 'bbb2-impl-after-red.json', 'bbb2-test-write.json',
      'eee5-impl-after-red.json', 'eee5-test-write.json',
    ]);
    assert.deepEqual(readCase(f.paths, 'aaa1-test-write'), {
      v: 1, sliceId: 'aaa1-test-write', role: ROLE, kind: 'test-write',
      transcript: join(f.root, 'proj', 'sess', 'subagents', 'agent-aaa1.jsonl'), cutIndex: 7, ccVersion: V1,
      original: { model: MODEL, effort: 'low' }, originalTurn: { tool: 'Write', target: 'test', verdict: null },
    });
    assert.deepEqual(readCase(f.paths, 'aaa1-impl-after-red').originalTurn, { tool: 'Edit', target: 'source', verdict: null });
    assert.equal(readCase(f.paths, 'aaa1-impl-after-red').cutIndex, 11);
    assert.deepEqual(readCase(f.paths, 'aaa1-claim-done').originalTurn, { tool: null, target: 'none', verdict: null });
    assert.equal(readCase(f.paths, 'aaa1-claim-done').cutIndex, 13);
    // the role file gives B its effort, the activity record gives A its
    assert.deepEqual(readCase(f.paths, 'bbb2-test-write').original, { model: MODEL, effort: 'high' });
    assert.equal(readCase(f.paths, 'aaa1-claim-done').original.effort, 'low');
    for (const name of casesOf(f.paths)) assert.ok(!readFileSync(join(f.paths.cases, name), 'utf8').includes(SENTINEL));
    assert.deepEqual(r, {
      transcripts: 5, byKind: { 'test-write': 3, 'impl-after-red': 3, 'claim-done': 2 },
      excluded: { 'no-transcript': 1, 'no-template': 1, context: 1, 'no-effort': 1 }, written: 8, existing: 0, skippedLines: 0,
    });
  } finally { f.cleanup(); }
});

test('a dispatch whose version has no template, a prefix over the context limit and a dispatch without effort write nothing', () => {
  const f = fixture();
  try {
    harvest(f);
    const ids = casesOf(f.paths).map((n) => n.slice(0, n.indexOf('-')));
    assert.ok(!ids.includes('ccc3'), 'no template for the version of C');
    assert.ok(!ids.includes('fff6'), 'no effort for F');
    assert.ok(!casesOf(f.paths).includes('eee5-claim-done.json'), 'E claim-done is over the context limit');
  } finally { f.cleanup(); }
});

test('an agent id that is not hex writes nothing outside the cases directory and counts no-transcript', () => {
  const f = fixture();
  try {
    const before = filesUnder(f.dir);
    const r = harvest(f);
    const added = filesUnder(f.dir).filter((p) => !before.includes(p));
    assert.ok(added.length > 0);
    for (const p of added) assert.ok(p.startsWith(`${f.paths.cases}/`), `${p} is outside the cases directory`);
    assert.equal(r.excluded['no-transcript'], 1);
  } finally { f.cleanup(); }
});

test('a version that climbs out of the templates directory is no template', () => {
  const f = fixture();
  try {
    writeLines(join(f.root, 'proj', 'sess', 'subagents', 'agent-aaa1.jsonl'), subagent({ version: '../escape', at: '2026-11-20T10:30:00Z' }));
    mkdirSync(join(f.paths.root, 'escape'), { recursive: true });
    writeFileSync(join(f.paths.root, 'escape', `${ROLE}.json`), JSON.stringify(TEMPLATE('x')));
    harvest(f);
    assert.ok(!casesOf(f.paths).some((n) => n.startsWith('aaa1-')));
  } finally { f.cleanup(); }
});

test('a rerun counts existing and leaves the case files byte-identical; modes are 0600 and 0700', () => {
  const f = fixture();
  try {
    harvest(f);
    const names = casesOf(f.paths);
    const before = names.map((n) => readFileSync(join(f.paths.cases, n), 'utf8'));
    const again = harvest(f);
    assert.equal(again.written, 0);
    assert.equal(again.existing, 8);
    assert.deepEqual(again.byKind, { 'test-write': 3, 'impl-after-red': 3, 'claim-done': 2 });
    assert.deepEqual(casesOf(f.paths), names);
    assert.deepEqual(names.map((n) => readFileSync(join(f.paths.cases, n), 'utf8')), before);
    for (const n of names) assert.equal(statSync(join(f.paths.cases, n)).mode & 0o777, 0o600);
    assert.equal(statSync(f.paths.cases).mode & 0o777, 0o700);
  } finally { f.cleanup(); }
});

test('a torn case file is written again', () => {
  const f = fixture();
  try {
    harvest(f);
    writeFileSync(join(f.paths.cases, 'aaa1-test-write.json'), '{"v":1,');
    const r = harvest(f);
    assert.equal(r.written, 1);
    assert.equal(readCase(f.paths, 'aaa1-test-write').sliceId, 'aaa1-test-write');
    assert.equal(statSync(join(f.paths.cases, 'aaa1-test-write.json')).mode & 0o777, 0o600);
  } finally { f.cleanup(); }
});

test('a dispatch counted no-template gets its cases on the next run once its template exists', () => {
  const f = fixture();
  try {
    assert.equal(harvest(f).excluded['no-template'], 1);
    assert.ok(!casesOf(f.paths).some((n) => n.startsWith('ccc3-')));
    f.addTemplate(V2);
    const r = harvest(f);
    assert.equal(r.excluded['no-template'], 0);
    assert.equal(r.written, 3);
    assert.equal(r.existing, 8);
    assert.ok(casesOf(f.paths).includes('ccc3-claim-done.json'));
    assert.equal(readCase(f.paths, 'ccc3-test-write').ccVersion, V2);
  } finally { f.cleanup(); }
});

test('malformed transcript lines are counted, never read as messages', () => {
  const f = fixture();
  try {
    const file = join(f.root, 'proj', 'sess', 'subagents', 'agent-aaa1.jsonl');
    const lines = subagent({ version: V1, at: '2026-11-20T10:30:00Z' });
    lines.splice(3, 0, '{not json', 'null');
    writeLines(file, lines);
    const r = harvest(f);
    assert.equal(r.skippedLines, 2);
    assert.equal(readCase(f.paths, 'aaa1-test-write').cutIndex, 9);
  } finally { f.cleanup(); }
});

test('main prints the spec line and no transcript text', async () => {
  const f = fixture();
  try {
    let out = '';
    let err = '';
    const deps = { env: f.env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, spawn: f.spawn, git: f.git, cwd: f.checkout };
    assert.equal(await main(['--role', ROLE], deps), 0);
    assert.equal(out, `${ROLE}: transcripts 5, slices 8 (test-write 3, impl-after-red 3, claim-done 2); excluded no-transcript 1, no-template 1, context 1, no-effort 1\n`);
    assert.ok(!out.includes(SENTINEL) && !err.includes(SENTINEL));
    assert.equal(err, '');
    assert.ok(f.spawnCalls.length > 0);
  } finally { f.cleanup(); }
});

test('main --json prints the result object; a malformed line adds the skipped-lines count to the text line', async () => {
  const f = fixture();
  try {
    let out = '';
    const deps = { env: f.env, stdout: { write: (s) => { out += s; } }, stderr: { write() {} }, spawn: f.spawn, git: f.git, cwd: f.checkout };
    assert.equal(await main(['--role', ROLE, '--json'], deps), 0);
    const parsed = JSON.parse(out);
    assert.equal(parsed.transcripts, 5);
    assert.equal(parsed.written, 8);
    out = '';
    const file = join(f.root, 'proj', 'sess', 'subagents', 'agent-bbb2.jsonl');
    const lines = subagent({ version: V1, at: '2026-11-20T10:30:00Z' });
    lines.splice(3, 0, '{not json');
    writeLines(file, lines);
    assert.equal(await main(['--role', ROLE], deps), 0);
    assert.ok(out.endsWith('; skipped lines 1\n'), out);
  } finally { f.cleanup(); }
});

test('main exits 2 on usage errors and 1 on an unreadable root or a write failure', async () => {
  const f = fixture();
  try {
    const run = async (argv, env = f.env) => {
      let err = '';
      const code = await main(argv, { env, stdout: { write() {} }, stderr: { write: (s) => { err += s; } }, spawn: f.spawn, git: f.git, cwd: f.checkout });
      return { code, err };
    };
    assert.equal((await run([])).code, 2);
    assert.equal((await run(['--since', '2026-01-01'])).code, 2);
    assert.equal((await run(['--role', ROLE, '--since', 'nope'])).code, 2);
    assert.equal((await run(['--role', 'nobody'])).code, 2);
    assert.equal((await run(['--role', ROLE, '--frob'])).code, 2);
    assert.equal((await run(['--role', ROLE, '--since', '2026-11-20T10:03:30Z', '--json'])).code, 0);
    assert.equal((await run(['--role', ROLE], { ...f.env, TRIQUAL_TRANSCRIPTS_DIR: join(f.dir, 'missing') })).code, 1);
    // cases is a file: the directory cannot be created
    rmSync(f.paths.cases, { recursive: true, force: true });
    mkdirSync(f.paths.root, { recursive: true });
    writeFileSync(f.paths.cases, 'not a directory');
    const failed = await run(['--role', ROLE]);
    assert.equal(failed.code, 1);
    assert.ok(!failed.err.includes(SENTINEL));
  } finally { f.cleanup(); }
});

test('SUMMARY describes the command', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0);
});

test('a retried task reads each dispatch its own activity row: after the dispatch, before the next of the same role and task', () => {
  const f = fixture();
  try {
    const sub = (id) => join(f.root, 'proj', 'sess', 'subagents', `agent-${id}.jsonl`);
    writeLines(sub('abc7'), subagent({ version: V1, at: '2026-11-20T10:30:00Z' }));
    const main = join(f.root, 'proj', 'sess.jsonl');
    // the second attempt of T1 at 10:07; the rows are recorded when each attempt closes
    writeLines(main, [...readFileSync(main, 'utf8').split('\n').filter((l) => l !== ''), ...dispatchLines(7, { id: 'toolu_g', task: 'T1', agentId: 'abc7' })]);
    const rows = [
      { role: ROLE, task_key: 'T1', at: '2026-11-20T10:05:00Z', effort: 'low' },
      { role: ROLE, task_key: 'T1', at: '2026-11-20T10:20:00Z', effort: 'xhigh' },
    ];
    const spawn = () => ({ code: 0, stdout: JSON.stringify(rows) });
    const effortOf = (d) => originalEffort({ ...d, checkout: f.checkout, spawn, git: f.git });
    harvest(f, { effortOf });
    assert.equal(readCase(f.paths, 'aaa1-claim-done').original.effort, 'low');
    assert.equal(readCase(f.paths, 'abc7-claim-done').original.effort, 'xhigh');
  } finally {
    f.cleanup();
  }
});

test('a malformed template file and a version that is not x.y.z both count as no-template, like run', () => {
  const f = fixture();
  try {
    // B reads a template of the right version whose body is a JSON object but not a template; A reads a valid template under a
    // version word that run (templateFile) refuses.
    writeFileSync(join(f.paths.templates, V1, `${ROLE}.json`), JSON.stringify({ hello: 'world' }));
    const r1 = harvest(f);
    assert.equal(r1.excluded['no-template'], 5, 'the four dispatches of V1 and the V2 one have no usable template');
    assert.equal(r1.written, 0);

    const g = fixture();
    try {
      writeLines(join(g.root, 'proj', 'sess', 'subagents', 'agent-aaa1.jsonl'), subagent({ version: 'nightly', at: '2026-11-20T10:30:00Z' }));
      g.addTemplate('nightly');
      const r2 = harvest(g);
      assert.ok(!casesOf(g.paths).some((n) => n.startsWith('aaa1-')), 'a template under a non-x.y.z version is not used');
      assert.equal(r2.excluded['no-template'], 2, 'aaa1 (nightly) and ccc3 (no template)');
    } finally { g.cleanup(); }
  } finally { f.cleanup(); }
});
