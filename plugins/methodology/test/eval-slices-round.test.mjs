// Tests for `triqual eval slices round` (cli/eval-slices-round.mjs). A temp evals dir holds results, verdicts and gold rows already
// written (no unrecorded unit is left and every gold pair is judged under the current prompt hash, so no model call is made); the
// transcripts root is empty, `git` and `run` are fakes, `fetch` fails the test when called. No real git, gh, network or home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSliceJudge } from '../cli/lib/eval-slices-judge.mjs';
import { slicesPaths } from '../cli/lib/eval-slices-paths.mjs';
import { main, SUMMARY } from '../cli/eval-slices-round.mjs';

const ROLE = 'tdd-implementer';
const NOW = new Date('2026-12-11T09:30:00.000Z');
const AT = NOW.toISOString();
const KEY = ['fixture', 'api', 'key', '1234567890'].join('-');
const JUDGE = loadSliceJudge(fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url)));
const CONTROL = { model: 'claude-sonnet-5-5', effort: 'high' };

// results/verdicts of an arm: `pairs` judged pairs, the first `worse` of them worse; every unit costs `usd`.
function armRows(arm, { pairs, worse = 0, usd }) {
  const verdicts = [];
  const results = [];
  for (let i = 0; i < pairs; i += 1) {
    const sliceId = `${ROLE}-${i}`;
    verdicts.push({
      pairId: `${sliceId}|${arm}|1`, sliceId, role: ROLE, kind: 'test-write', arm, sample: 1, decidedBy: 'judge', verdict: i < worse ? 'worse' : 'same',
      newDefect: false, promptHash: JUDGE.hash, model: JUDGE.model, usd: 0.1, at: AT,
    });
    results.push({ sliceId, arm, sample: 1, action: [], usage: null, usd, at: AT });
  }
  return { verdicts, results };
}

function goldRows() {
  const gold = [];
  const verdicts = [];
  for (let i = 0; i < 30; i += 1) {
    const positive = i < 15;
    const pairId = `gold-${i}|control-b|1`;
    gold.push({ pairId, label: positive ? 'worse' : 'fine', at: AT });
    verdicts.push({
      pairId, sliceId: `gold-${i}`, role: 'gold-role', kind: 'test-write', arm: 'control-b', sample: 1, decidedBy: 'judge',
      verdict: positive ? 'worse' : 'not-worse', newDefect: false, promptHash: JUDGE.hash, model: JUDGE.model, usd: 0.1, at: AT,
    });
  }
  return { gold, verdicts };
}

const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

// A fake `run` for proposeEffort: records every call, creates the role file where `worktree add` puts it, answers `gh` with a URL.
function fakeRun() {
  const calls = [];
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    if (cmd === 'git' && args[0] === 'symbolic-ref') return { status: 0, stdout: 'origin/main\n', stderr: '' };
    if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      mkdirSync(join(args[4], 'plugins', 'roles', 'agents'), { recursive: true });
      writeFileSync(join(args[4], 'plugins', 'roles', 'agents', `${args[3].split('-effort-')[0].replace('eval-slices/', '')}.md`), '---\nname: x\neffort: high\n---\nbody\n');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'gh') return { status: 0, stdout: 'https://github.com/o/r/pull/9\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, prs: () => calls.filter((c) => c.cmd === 'gh') };
}

// `low`: the arm under test (`lowUsd` per unit against 1 for control); `lowWorse` of its 40 pairs are worse (40 pairs, floor 2/40).
function setup({ lowPairs = 40, lowWorse = 2, lowUsd = 0.25, arms, roles, withRoles = true, withGold = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'triqual-round-'));
  const evals = join(root, 'evals');
  const config = join(root, 'config');
  mkdirSync(config, { recursive: true });
  const checkout = join(root, 'checkout');
  mkdirSync(join(checkout, 'plugins', 'roles', 'agents'), { recursive: true });
  const transcripts = join(root, 'projects');
  mkdirSync(transcripts, { recursive: true });
  const authFile = join(root, 'auth.json');
  writeFileSync(authFile, JSON.stringify({ paidWeeklyCapUsd: 1000, chain: [{ name: 'key', env: { ANTHROPIC_API_KEY: KEY }, paid: true, sessions: true }] }));
  const rolesFile = join(config, 'slice-roles.json');
  const env = {
    TRIQUAL_EVALS_DIR: evals, TRIQUAL_EVAL_AUTH_FILE: authFile, TRIQUAL_TRANSCRIPTS_DIR: transcripts, TRIQUAL_SLICE_ROLES_FILE: rolesFile, HOME: root,
  };
  const paths = slicesPaths(env, root);
  mkdirSync(paths.root, { recursive: true });
  const low = armRows('low', { pairs: lowPairs, worse: lowWorse, usd: lowUsd });
  const base = armRows('control-b', { pairs: 40, worse: 2, usd: 1 });
  const control = Array.from({ length: 40 }, (_, i) => ({ sliceId: `${ROLE}-${i}`, arm: 'control', sample: 1, action: [], usage: null, usd: 1, at: AT }));
  const g = withGold ? goldRows() : { gold: [], verdicts: [] };
  writeFileSync(paths.results, jsonl([...low.results, ...base.results, ...control]));
  writeFileSync(paths.verdicts, jsonl([...low.verdicts, ...base.verdicts, ...g.verdicts]));
  writeFileSync(paths.gold, jsonl(g.gold));
  const armsOf = arms ?? { control: CONTROL, low: { model: CONTROL.model, effort: 'low' } };
  if (withRoles) writeFileSync(rolesFile, JSON.stringify(roles ?? { [ROLE]: { arms: armsOf } }));
  const fake = fakeRun();
  const out = [];
  const err = [];
  const fetchCalls = [];
  const git = (dir, args) => (args[0] === 'rev-parse' ? { status: 0, stdout: `${checkout}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' });
  const deps = {
    env, home: root, run: fake.run, git, spawn: () => ({ code: 1, stdout: '' }), cwd: root, now: () => NOW, sleep: async () => {},
    fetch: async () => { fetchCalls.push(1); throw new Error('no network in tests'); },
    judgeFile: fileURLToPath(new URL('../evals/slices/judge.md', import.meta.url)),
    stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) },
  };
  return { root, env, paths, rolesFile, fake, deps, out, err, fetchCalls, text: () => out.join(''), errText: () => err.join('') };
}

const reportFiles = (s) => (existsSync(s.paths.reports) ? readdirSync(s.paths.reports) : []);

test('SUMMARY is a one-line description', () => {
  assert.equal(typeof SUMMARY, 'string');
  assert.ok(SUMMARY.length > 0 && !SUMMARY.includes('\n'));
});

test('a non-inferior cheaper arm of the same model opens exactly one PR citing the report file', async () => {
  const s = setup();
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 0, `${s.text()}\n${s.errText()}`);
  assert.equal(s.fetchCalls.length, 0);
  const files = reportFiles(s);
  assert.equal(files.length, 1);
  const reportFile = join(s.paths.reports, files[0]);
  const gh = s.fake.prs();
  assert.equal(gh.length, 1);
  assert.ok(gh[0].args.includes(`perf(roles): ${ROLE} effort high -> low`));
  const body = gh[0].args[gh[0].args.indexOf('--body') + 1];
  assert.ok(body.includes(reportFile));
  assert.ok(body.includes(`${ROLE}/low/all`));
  assert.ok(s.text().includes(`round: prs 1, report ${reportFile}`), s.text());
  assert.ok(s.text().includes('https://github.com/o/r/pull/9'));
  // the report on disk is the one cited
  assert.equal(JSON.parse(readFileSync(reportFile, 'utf8')).v, 1);
});

test('the arms file of the role is written 0600 from the roles file', async () => {
  const s = setup();
  await main(['--paid'], s.deps);
  const file = join(s.paths.arms, `${ROLE}.json`);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { control: CONTROL, low: { model: CONTROL.model, effort: 'low' } });
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('an insufficient arm (too few pairs) opens no PR', async () => {
  const s = setup({ lowPairs: 10 });
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 0, `${s.text()}\n${s.errText()}`);
  assert.equal(s.fake.prs().length, 0);
  assert.ok(s.text().includes('round: prs 0, report '));
});

test('an inferior arm opens no PR', async () => {
  const s = setup({ lowWorse: 30 });
  await main(['--paid'], s.deps);
  const report = JSON.parse(readFileSync(join(s.paths.reports, reportFiles(s)[0]), 'utf8'));
  assert.equal(report.rows.find((r) => r.id === `${ROLE}/low/all`).decision, 'inferior');
  assert.equal(s.fake.prs().length, 0);
});

test('an arm with another model than control opens no PR even when non-inferior and cheaper', async () => {
  const s = setup({ arms: { control: CONTROL, low: { model: 'claude-haiku-4-5', effort: 'low' } } });
  await main(['--paid'], s.deps);
  const report = JSON.parse(readFileSync(join(s.paths.reports, reportFiles(s)[0]), 'utf8'));
  assert.equal(report.rows.find((r) => r.id === `${ROLE}/low/all`).decision, 'non-inferior');
  assert.equal(s.fake.prs().length, 0);
});

test('an arm that is not cheaper than control opens no PR', async () => {
  const s = setup({ lowUsd: 1 });
  await main(['--paid'], s.deps);
  assert.equal(s.fake.prs().length, 0);
});

test('a failed PR step is a failed round (exit 1) but the report and the state are written', async () => {
  const s = setup();
  s.deps.run = (cmd, args, opts) => (cmd === 'gh' ? { status: 1, stdout: '', stderr: 'SECRET-STDERR' } : s.fake.run(cmd, args, opts));
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 1);
  assert.equal(reportFiles(s).length, 1);
  assert.ok(existsSync(s.paths.state));
  assert.ok(s.text().includes('round: prs 0, report '));
  assert.ok(s.text().includes('gh pr create failed'));
  assert.ok(!s.text().includes('SECRET-STDERR') && !s.errText().includes('SECRET-STDERR'));
});

// proposeEffort's pre-checks answer through `run`: `show` is what the role file at origin prints, `remote` what ls-remote prints.
const withOrigin = (s, { show = '---\nname: x\neffort: high\n---\n', remote = '' } = {}) => {
  s.deps.run = (cmd, args, opts) => {
    if (cmd === 'git' && args[0] === 'show') return { status: 0, stdout: show, stderr: '' };
    if (cmd === 'git' && args[0] === 'ls-remote') return { status: 0, stdout: remote, stderr: '' };
    return s.fake.run(cmd, args, opts);
  };
};

test('a proposal origin already has is printed as its own skip line and is not a failure (exit 0, state written)', async () => {
  const s = setup();
  withOrigin(s, { show: '---\nname: x\neffort: low\n---\n' });
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 0, `${s.text()}\n${s.errText()}`);
  assert.ok(s.text().includes(`[pr] ${ROLE} effort high -> low: skipped (already applied)`), s.text());
  assert.ok(s.text().includes('round: prs 0, report '));
  assert.equal(s.fake.prs().length, 0);
  assert.ok(existsSync(s.paths.state));
});

test('a proposal an earlier round already pushed is skipped as already proposed: exit 0, no PR, no worktree', async () => {
  const s = setup();
  withOrigin(s, { remote: 'abc\trefs/heads/eval-slices/x-effort-low-20261201\n' });
  const calls = [];
  const inner = s.deps.run;
  s.deps.run = (cmd, args, opts) => (calls.push([cmd, ...args]), inner(cmd, args, opts));
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 0, `${s.text()}\n${s.errText()}`);
  assert.ok(s.text().includes(`[pr] ${ROLE} effort high -> low: skipped (already proposed)`), s.text());
  assert.ok(s.text().includes('round: prs 0, report '));
  assert.equal(calls.some((c) => c[0] === 'gh' || c[1] === 'worktree'), false);
});

test('a skip does not hide a real failure of another step: the round still exits 1', async () => {
  const s = setup();
  withOrigin(s, { remote: 'abc\trefs/heads/eval-slices/x-effort-low-20261201\n' });
  s.deps.steps = { validate: async () => 1 };
  assert.equal(await main(['--paid'], s.deps), 1);
  assert.ok(s.text().includes('skipped (already proposed)'));
});

test('an arm with the same effort as control opens no PR and runs no git or gh at all', async () => {
  const s = setup({ arms: { control: CONTROL, same: { model: CONTROL.model, effort: CONTROL.effort } } });
  const calls = [];
  const inner = s.deps.run;
  s.deps.run = (cmd, args, opts) => (calls.push([cmd, ...args]), inner(cmd, args, opts));
  await main(['--paid'], s.deps);
  assert.equal(calls.length, 0);
  assert.equal(s.fake.prs().length, 0);
});

test('state.json is written with lastRoundAt and the per-role dispatch counts, mode 0600', async () => {
  const s = setup();
  const project = join(s.env.TRIQUAL_TRANSCRIPTS_DIR, 'proj');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'a.jsonl'), `{"subagent_type":"roles:${ROLE}"}\n{"subagent_type":"roles:${ROLE}"}\n{"subagent_type":"roles:other"}\n`);
  await main(['--paid'], s.deps);
  const state = JSON.parse(readFileSync(s.paths.state, 'utf8'));
  assert.deepEqual(state, { v: 1, lastRoundAt: AT, counts: { [ROLE]: 2 } });
  assert.equal(statSync(s.paths.state).mode & 0o777, 0o600);
});

test('a missing roles file exits 2 and does nothing', async () => {
  const s = setup({ withRoles: false });
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 2);
  assert.equal(s.fake.calls.length, 0);
  assert.equal(reportFiles(s).length, 0);
  assert.ok(!existsSync(s.paths.state));
});

test('an invalid roles file exits 2: not JSON, no roles, unknown role, invalid arms', async () => {
  const bad = [
    'not json',
    JSON.stringify({}),
    JSON.stringify([]),
    JSON.stringify({ 'no-such-role': { arms: { control: CONTROL } } }),
    JSON.stringify({ [ROLE]: {} }),
    JSON.stringify({ [ROLE]: { arms: { low: CONTROL } } }),
    JSON.stringify({ [ROLE]: { arms: { control: { model: 'claude-sonnet-5-5', effort: 'turbo' } } } }),
  ];
  for (const text of bad) {
    const s = setup();
    writeFileSync(s.rolesFile, text);
    const code = await main(['--paid'], s.deps);
    assert.equal(code, 2, text);
    assert.equal(reportFiles(s).length, 0, text);
  }
});

test('usage errors exit 2; --help exits 0', async () => {
  for (const argv of [['--nope'], ['--budget'], ['--budget', 'x'], ['--budget', '-1']]) {
    const s = setup();
    assert.equal(await main(argv, s.deps), 2, argv.join(' '));
  }
  const s = setup();
  assert.equal(await main(['--help'], s.deps), 0);
  assert.ok(s.text().includes('triqual eval slices round'));
});

test('without --paid the run step fails (exit 1) but grade, validate and report still run', async () => {
  const s = setup();
  const code = await main([], s.deps);
  assert.equal(code, 1);
  assert.equal(reportFiles(s).length, 1);
  assert.ok(s.text().includes('[run]') && s.text().includes('[report]'));
});

test('a round with no verdicts writes no report: exit 1, no state', async () => {
  const s = setup();
  writeFileSync(s.paths.verdicts, '');
  writeFileSync(s.paths.gold, '');
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 1);
  assert.equal(reportFiles(s).length, 0);
  assert.ok(!existsSync(s.paths.state));
  assert.equal(s.fake.prs().length, 0);
});

test('the run step gets the budget left: spent counts only result rows appended since the round started; a role with nothing left is skipped', async () => {
  const roles = Object.fromEntries(['tdd-implementer', 'review-fixer', 'safety-reviewer'].map((r) => [r, { arms: { control: CONTROL, low: { model: CONTROL.model, effort: 'low' } } }]));
  const s = setup({ roles });
  const runs = [];
  // A fake run step that records its arguments and appends one result row of 0.6 USD, as a paid unit would.
  const steps = {
    run: async (argv, d) => {
      runs.push(argv);
      writeFileSync(s.paths.results, `${readFileSync(s.paths.results, 'utf8')}${JSON.stringify({ sliceId: 'new', arm: 'control', sample: 1, action: [], usage: null, usd: 0.6, at: AT })}\n`);
      d.stdout.write(`run ${argv[1]}: units 1, done 1, recorded 0, errors 0; usd 0.6 of ${argv[argv.indexOf('--budget') + 1]}\n`);
      return 0;
    },
  };
  const code = await main(['--budget', '1', '--paid'], { ...s.deps, steps });
  assert.equal(code, 0, `${s.text()}\n${s.errText()}`);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[0], ['--role', 'tdd-implementer', '--arms', join(s.paths.arms, 'tdd-implementer.json'), '--budget', '1.000000', '--paid']);
  assert.equal(runs[1][runs[1].indexOf('--budget') + 1], '0.400000');
  assert.ok(s.text().includes('[run] safety-reviewer: skipped, nothing left of the round budget'), s.text());
});

test('a failing step exits 1 and the later steps still run', async () => {
  const s = setup();
  const seen = [];
  const steps = {
    harvest: async () => { seen.push('harvest'); return 1; },
    run: async () => { seen.push('run'); return 1; },
    grade: async () => { seen.push('grade'); return 0; },
    validate: async () => { seen.push('validate'); return 1; },
  };
  const code = await main(['--paid'], { ...s.deps, steps });
  assert.equal(code, 1);
  assert.deepEqual(seen, ['harvest', 'run', 'grade', 'validate']);
  assert.equal(reportFiles(s).length, 1);
});

test('grade gets the judge budget left after every result row appended this round, paired or not', async () => {
  const s = setup();
  const graded = [];
  const steps = {
    // appends one result row of 0.6 USD that belongs to no pair (a control sample with no sibling), as a paid run cut mid-slice would
    run: async () => {
      writeFileSync(s.paths.results, `${readFileSync(s.paths.results, 'utf8')}${JSON.stringify({ sliceId: 'orphan', arm: 'control', sample: 1, action: [], usage: null, usd: 0.6, at: AT })}\n`);
      return 0;
    },
    grade: async (argv) => { graded.push(argv); return 0; },
  };
  await main(['--budget', '1', '--paid'], { ...s.deps, steps });
  assert.equal(graded.length, 1);
  assert.ok(!graded[0].includes('--budget'), 'the round passes the judge budget itself, never --budget (grade would subtract the ungraded rows again)');
  const budget = Number(graded[0][graded[0].indexOf('--judge-budget') + 1]);
  assert.ok(Math.abs(budget - 0.4) < 1e-9, `grade judge budget ${budget} is not 1 - 0.6`);
});

test('grade gets a zero budget, never a negative one, when the runs spent more than the round budget', async () => {
  const s = setup();
  const graded = [];
  const steps = {
    run: async () => {
      writeFileSync(s.paths.results, `${readFileSync(s.paths.results, 'utf8')}${JSON.stringify({ sliceId: 'orphan', arm: 'control', sample: 1, action: [], usage: null, usd: 3, at: AT })}\n`);
      return 0;
    },
    grade: async (argv) => { graded.push(argv); return 0; },
  };
  await main(['--budget', '1', '--paid'], { ...s.deps, steps });
  assert.equal(Number(graded[0][graded[0].indexOf('--judge-budget') + 1]), 0);
});

test('an invalid entry exits 2 and leaves every existing arms file byte-identical, earlier roles included', async () => {
  const other = 'review-fixer';
  const s = setup({
    roles: {
      [ROLE]: { arms: { control: CONTROL, other: { model: CONTROL.model, effort: 'medium' } } },
      [other]: { arms: { control: { model: CONTROL.model, effort: 'turbo' } } },
    },
  });
  mkdirSync(s.paths.arms, { recursive: true });
  const before = {};
  for (const role of [ROLE, other]) {
    const file = join(s.paths.arms, `${role}.json`);
    writeFileSync(file, `${JSON.stringify({ control: { model: 'claude-opus-5-5', effort: 'low' } })}\n`, { mode: 0o600 });
    before[role] = readFileSync(file);
  }
  const code = await main(['--paid'], s.deps);
  assert.equal(code, 2);
  for (const role of [ROLE, other]) assert.deepEqual(readFileSync(join(s.paths.arms, `${role}.json`)), before[role], role);
  assert.deepEqual(readdirSync(s.paths.arms).sort(), [`${other}.json`, `${ROLE}.json`].sort());
});

test('an invalid entry creates no arms file for any role when none existed', async () => {
  const s = setup({
    roles: {
      [ROLE]: { arms: { control: CONTROL } },
      'review-fixer': { arms: { low: CONTROL } },
    },
  });
  rmSync(s.paths.arms, { recursive: true, force: true });
  assert.equal(await main(['--paid'], s.deps), 2);
  assert.ok(!existsSync(s.paths.arms) || readdirSync(s.paths.arms).length === 0);
});

const append = (file, row) => writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify(row)}\n`);
const argAfter = (argv, flag) => Number(argv[argv.indexOf(flag) + 1]);

test('the judge gets B - S through the real grade even when earlier rounds left ungraded pairs whose rows cost more than the rest', async () => {
  const s = setup();
  // an earlier round left one ungraded pair that needs the judge: a case with a transcript, a control and a differing arm row of 1 USD each.
  mkdirSync(s.paths.cases, { recursive: true });
  const rec = (o) => JSON.stringify({ cwd: '/w', version: '2.1.100', timestamp: '2026-11-20T10:00:00Z', ...o });
  const transcript = join(s.root, 'agent-xxx1.jsonl');
  writeFileSync(transcript, [
    rec({ type: 'user', message: { role: 'user', content: 'implement the task' } }),
    rec({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'plan' }] } }),
    rec({ type: 'user', message: { role: 'user', content: 'go on' } }),
    rec({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'decision' }] } }),
  ].join('\n') + '\n');
  writeFileSync(join(s.paths.cases, 'old.json'), JSON.stringify({ v: 1, sliceId: 'old', role: ROLE, kind: 'test-write', transcript, cutIndex: 3, ccVersion: '2.1.100', original: { model: 'm', effort: 'high' } }));
  const tool = (path) => [{ type: 'tool_use', id: 'tu', name: 'Write', input: { file_path: path } }];
  append(s.paths.results, { sliceId: 'old', arm: 'control', sample: 1, action: tool('/w/test/a.test.mjs'), usage: null, usd: 1, at: AT });
  append(s.paths.results, { sliceId: 'old', arm: 'low', sample: 1, action: tool('/w/src/a.mjs'), usd: 1, at: AT });
  const verdictsBefore = readFileSync(s.paths.verdicts, 'utf8').split('\n').filter((l) => l !== '').length;
  const judgeCalls = [];
  s.deps.fetch = async (url, init) => {
    judgeCalls.push(JSON.parse(init.body).model);
    return {
      status: 200, headers: { get: () => null },
      text: async () => JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: JUDGE.model, usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify({ worse: false, newDefect: false }) }] }),
    };
  };
  const steps = { run: async () => 0, harvest: async () => 0 };
  // B = 2.01 and S = 0: the two ungraded rows (2 USD) would leave 0.01, below one judge call, if grade subtracted them again.
  await main(['--budget', '2.01', '--paid'], { ...s.deps, steps });
  assert.equal(judgeCalls.length, 2, `${s.text()}\n${s.errText()}`);
  assert.match(s.text(), /\[grade\] grade: pairs \d+, code \d+, judged \d+, ties \d+, errors 0; usd [\d.]+ of 2\.01\n/);
  assert.equal(readFileSync(s.paths.verdicts, 'utf8').split('\n').filter((l) => l !== '').length, verdictsBefore + 1);
});

test('validate gets the budget left after the run rows and the judge spend of this round, never a negative one', async () => {
  const s = setup();
  const seen = {};
  const steps = {
    run: async () => { append(s.paths.results, { sliceId: 'new', arm: 'control', sample: 1, action: [], usage: null, usd: 0.6, at: AT }); return 0; },
    grade: async (argv, d) => {
      seen.grade = argv;
      // a judge verdict row of 0.3 USD, as a judged pair of this round
      append(s.paths.verdicts, { pairId: 'new|low|1', sliceId: 'new', role: ROLE, kind: 'test-write', arm: 'low', sample: 1, decidedBy: 'judge', verdict: 'same', newDefect: false, promptHash: JUDGE.hash, model: JUDGE.model, usd: 0.3, at: AT });
      d.stdout.write('grade: pairs 1, code 0, judged 1, ties 0, errors 0; usd 0.3 of 0.4\n');
      return 0;
    },
    validate: async (argv) => { seen.validate = argv; return 0; },
  };
  await main(['--budget', '1', '--paid'], { ...s.deps, steps });
  assert.ok(Math.abs(argAfter(seen.grade, '--judge-budget') - 0.4) < 1e-9);
  assert.ok(Math.abs(argAfter(seen.validate, '--budget') - 0.1) < 1e-9, `validate budget ${seen.validate}`);
  assert.ok(seen.validate.includes('--paid'));

  const t = setup();
  const seenT = {};
  await main(['--budget', '1', '--paid'], {
    ...t.deps,
    steps: {
      run: async () => { append(t.paths.results, { sliceId: 'new', arm: 'control', sample: 1, action: [], usage: null, usd: 0.6, at: AT }); return 0; },
      // the judge spent 0.7 although 0.4 was left: error outcomes cost money without a verdict row, so only the printed spend knows it
      grade: async (argv, d) => { d.stdout.write('grade: pairs 1, code 0, judged 0, ties 0, errors 1; usd 0.7 of 0.4\n'); return 1; },
      validate: async (argv) => { seenT.validate = argv; return 0; },
    },
  });
  assert.equal(argAfter(seenT.validate, '--budget'), 0);
});
