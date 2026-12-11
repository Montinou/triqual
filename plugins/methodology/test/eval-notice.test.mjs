import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { evalsCheckout, evalsNotice, slicesNotice } from '../cli/lib/eval-notice.mjs';
import { countNewDispatches, readState, roundDue, writeState } from '../cli/lib/eval-slices-state.mjs';
import { sessionContext } from '../cli/drift.mjs';

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const R1 = '2026-11-15T100000Z.json';
const R2 = '2026-11-16T100000Z.json';

function withEvals(fn) {
  const base = mkdtempSync(join(tmpdir(), 'cm-notice-'));
  try {
    const evals = join(base, 'evals');
    mkdirSync(join(evals, 'rounds'), { recursive: true });
    return fn(evals, base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const report = (evals, name, body) => writeFileSync(join(evals, 'rounds', name), typeof body === 'string' ? body : JSON.stringify(body));
const revisions = (evals, lines) => writeFileSync(join(evals, 'revisions.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

test('a report with two judges to revise gives the line with the count and the ids', () => {
  withEvals((evals) => {
    report(evals, R1, { revise: ['x', 'y'] });
    assert.equal(evalsNotice({ evals }), 'evals: 2 judge(s) below the bar (x, y): run methodology:improving-evals');
  });
});

test('a revision line for x in that round leaves y pending', () => {
  withEvals((evals) => {
    report(evals, R1, { revise: ['x', 'y'] });
    revisions(evals, [{ round: R1, category: 'x', kept: true }]);
    assert.equal(evalsNotice({ evals }), 'evals: 1 judge(s) below the bar (y): run methodology:improving-evals');
  });
});

test('a revision line for a different round does not count', () => {
  withEvals((evals) => {
    report(evals, R2, { revise: ['x'] });
    revisions(evals, [{ round: R1, category: 'x' }]);
    assert.equal(evalsNotice({ evals }), 'evals: 1 judge(s) below the bar (x): run methodology:improving-evals');
  });
});

test('lines for both judges give null', () => {
  withEvals((evals) => {
    report(evals, R1, { revise: ['x', 'y'] });
    revisions(evals, [{ round: R1, category: 'x' }, { round: R1, category: 'y' }]);
    assert.equal(evalsNotice({ evals }), null);
  });
});

test('an empty revise, a missing directory, a file that is not JSON and a revise that is a string give null', () => {
  withEvals((evals, base) => {
    report(evals, R1, { revise: [] });
    assert.equal(evalsNotice({ evals }), null);
    assert.equal(evalsNotice({ evals: join(base, 'missing') }), null);
    report(evals, R2, 'not json');
    assert.equal(evalsNotice({ evals }), null);
    report(evals, R2, { revise: 'x' });
    assert.equal(evalsNotice({ evals }), null);
    report(evals, R2, { revise: ['x', 3] });
    assert.equal(evalsNotice({ evals }), null);
  });
});

test('a rounds directory with no file gives null', () => {
  withEvals((evals) => {
    assert.equal(evalsNotice({ evals }), null);
  });
});

test('with two reports only the one whose name sorts last counts', () => {
  withEvals((evals) => {
    report(evals, R1, { revise: ['old'] });
    report(evals, R2, { revise: ['new'] });
    assert.equal(evalsNotice({ evals }), 'evals: 1 judge(s) below the bar (new): run methodology:improving-evals');
    report(evals, '2026-11-17T100000Z.json', { revise: [] });
    assert.equal(evalsNotice({ evals }), null);
  });
});

test('failed steps with nothing to revise give the failed-steps line with the report path', () => {
  withEvals((evals) => {
    report(evals, R2, { failed: ['propose'], revise: [] });
    assert.equal(evalsNotice({ evals }), `evals: the last round had failed steps (propose): see ${join(evals, 'rounds', R2)}`);
  });
});

test('failed steps and a pending judge give both lines, the failed-steps line first', () => {
  withEvals((evals) => {
    report(evals, R2, { failed: ['review sample', 'judge x'], revise: ['x'] });
    assert.equal(
      evalsNotice({ evals }),
      `evals: the last round had failed steps (review sample, judge x): see ${join(evals, 'rounds', R2)}\nevals: 1 judge(s) below the bar (x): run methodology:improving-evals`,
    );
  });
});

test('failed steps with a revise that is not an array still announce the failure', () => {
  withEvals((evals) => {
    report(evals, R2, { failed: ['referee'], revise: 'x' });
    assert.match(evalsNotice({ evals }), /^evals: the last round had failed steps \(referee\)/);
  });
});

test('an empty failed, or one that is not an array of strings, adds nothing', () => {
  withEvals((evals) => {
    for (const failed of [[], 'propose', ['propose', 2], { a: 1 }, null]) {
      report(evals, R2, { failed, revise: ['x'] });
      assert.equal(evalsNotice({ evals }), 'evals: 1 judge(s) below the bar (x): run methodology:improving-evals');
      report(evals, R2, { failed, revise: [] });
      assert.equal(evalsNotice({ evals }), null);
    }
  });
});

test('a revisions file that is not JSON on every line does not throw', () => {
  withEvals((evals) => {
    report(evals, R1, { revise: ['x'] });
    writeFileSync(join(evals, 'revisions.jsonl'), 'garbage\n{"round":"' + R1 + '","category":"x"}\n');
    assert.equal(evalsNotice({ evals }), null);
  });
});

test('no argument at all gives null instead of throwing', () => {
  assert.equal(evalsNotice(), null);
  assert.equal(evalsNotice({}), null);
});

const JUDGES = join('plugins', 'methodology', 'evals', 'judges');
const LINE = 'evals: 1 judge(s) below the bar (x): run methodology:improving-evals';
const FAILED_LINE = (evals) => `evals: the last round had failed steps (propose): see ${join(evals, 'rounds', R2)}`;

// A temp tree: <base>/home (with .claude and the CLI shim), <base>/repo (a checkout), <base>/other (not a checkout),
// <base>/evals/rounds. fn gets { home, evals, repo, other, base }.
function withTree(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cm-checkout-')));
  try {
    const home = join(base, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(home, '.local', 'bin', 'triqual.mjs'), '// The `triqual` shim.\n');
    const repo = join(base, 'repo');
    mkdirSync(join(repo, JUDGES), { recursive: true });
    mkdirSync(join(repo, 'plugins', 'methodology', 'cli'), { recursive: true });
    const other = join(base, 'other');
    mkdirSync(other);
    const evals = join(base, 'evals');
    mkdirSync(join(evals, 'rounds'), { recursive: true });
    return fn({ home, evals, repo, other, base });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('evalsCheckout gives the root for the root itself and for a nested directory', () => {
  withTree(({ home, repo }) => {
    assert.equal(evalsCheckout(repo, home), repo);
    assert.equal(evalsCheckout(join(repo, 'plugins', 'methodology', 'cli'), home), repo);
  });
});

test('evalsCheckout gives null for a directory outside any checkout', () => {
  withTree(({ home, other, base }) => {
    assert.equal(evalsCheckout(other, home), null);
    assert.equal(evalsCheckout(base, home), null);
  });
});

test('evalsCheckout gives null for a tree under the harness plugin directories of the home', () => {
  withTree(({ home }) => {
    for (const parts of [['.claude', 'plugins', 'marketplaces', 'x'], ['.claude', 'plugins', 'cache', 'x', 'y'], ['.codex', '.tmp', 'marketplaces', 'x']]) {
      const root = join(home, ...parts);
      mkdirSync(join(root, JUDGES), { recursive: true });
      mkdirSync(join(root, 'plugins', 'methodology', 'cli'), { recursive: true });
      assert.equal(evalsCheckout(root, home), null, root);
      assert.equal(evalsCheckout(join(root, 'plugins', 'methodology', 'cli'), home), null, root);
    }
  });
});

test('evalsCheckout is not defeated by a symlinked home', () => {
  withTree(({ home, base }) => {
    const link = join(base, 'home-link');
    symlinkSync(home, link);
    const root = join(home, '.claude', 'plugins', 'marketplaces', 'x');
    mkdirSync(join(root, JUDGES), { recursive: true });
    assert.equal(evalsCheckout(root, link), null);
    assert.equal(evalsCheckout(join(link, '.claude', 'plugins', 'marketplaces', 'x'), home), null);
  });
});

test('evalsCheckout gives null for a non-string and for a path that does not exist', () => {
  withTree(({ home, base }) => {
    for (const dir of [undefined, null, 3, {}, ['a'], '']) assert.equal(evalsCheckout(dir, home), null);
    assert.equal(evalsCheckout(join(base, 'missing', 'dir'), home), null);
    assert.equal(evalsCheckout(join(base, 'repo'), undefined), join(base, 'repo'));
  });
});

const context = ({ home, evals }, extra) => sessionContext({ home, pluginRoot: PLUGIN_ROOT, source: 'resume', env: { TRIQUAL_EVALS_DIR: evals }, ...extra });

test('sessionContext contains the notice line once when cwd is inside a checkout', () => {
  withTree((t) => {
    report(t.evals, R1, { revise: ['x'] });
    for (const harness of [null, 'codex']) {
      for (const cwd of [t.repo, join(t.repo, 'plugins', 'methodology', 'cli')]) {
        const out = context(t, { harness, cwd });
        assert.ok(out.includes(LINE));
        assert.equal(out.split(LINE).length, 2);
      }
    }
  });
});

test('sessionContext has no evals text when cwd is another directory, absent or inside a plugin directory', () => {
  withTree((t) => {
    report(t.evals, R1, { revise: ['x'] });
    const cache = join(t.home, '.claude', 'plugins', 'marketplaces', 'triqual');
    const codex = join(t.home, '.codex', '.tmp', 'marketplaces', 'triqual');
    for (const root of [cache, codex]) mkdirSync(join(root, JUDGES), { recursive: true });
    for (const harness of [null, 'codex']) {
      for (const cwd of [t.other, undefined, null, cache, codex, join(t.base, 'missing')]) {
        const out = context(t, { harness, cwd });
        assert.ok(!/evals:/.test(out ?? ''), `${harness} ${cwd}`);
      }
    }
  });
});

test('the failed-steps line is gated the same way', () => {
  withTree((t) => {
    report(t.evals, R2, { failed: ['propose'], revise: [] });
    assert.ok(context(t, { cwd: t.repo }).includes(FAILED_LINE(t.evals)));
    assert.ok(context(t, { harness: 'codex', cwd: t.repo }).includes(FAILED_LINE(t.evals)));
    for (const cwd of [t.other, undefined]) {
      assert.ok(!/evals:/.test(context(t, { cwd }) ?? ''));
      assert.ok(!/evals:/.test(context(t, { harness: 'codex', cwd }) ?? ''));
    }
  });
});

test('sessionContext with nothing to revise has no evals line and equals the output for a missing directory', () => {
  withTree((t) => {
    report(t.evals, R1, { revise: [] });
    const withReport = context(t, { source: 'startup', cwd: t.repo });
    assert.ok(!/^evals:/m.test(withReport ?? ''));
    assert.equal(withReport, context({ ...t, evals: join(t.base, 'does-not-exist') }, { source: 'startup', cwd: t.repo }));
  });
});

test('the entry point reads cwd from the stdin payload: the line in a checkout, none elsewhere', () => {
  withTree((t) => {
    report(t.evals, R1, { revise: ['x'] });
    const { CLAUDE_PLUGIN_DATA: _, XDG_CONFIG_HOME: __, ...env } = process.env;
    const run = (input, args = []) => {
      const r = spawnSync(process.execPath, [join(PLUGIN_ROOT, 'cli', 'drift.mjs'), ...args], {
        env: { ...env, HOME: t.home, TRIQUAL_EVALS_DIR: t.evals }, input, encoding: 'utf8', cwd: t.other,
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout === '' ? '' : JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    };
    assert.ok(run(JSON.stringify({ source: 'resume', cwd: t.repo })).includes(LINE));
    assert.ok(run(JSON.stringify({ source: 'resume', cwd: t.repo }), ['--harness', 'codex']).includes(LINE));
    assert.ok(!/^evals:/m.test(run(JSON.stringify({ source: 'resume', cwd: t.other }))));
    assert.ok(!/^evals:/m.test(run(JSON.stringify({ source: 'resume', cwd: t.other }), ['--harness', 'codex'])));
    // No cwd in the payload (or no payload): the process's own working directory decides; it is not a checkout here.
    assert.ok(!/^evals:/m.test(run(JSON.stringify({ source: 'resume' }))));
    assert.ok(!/^evals:/m.test(run(''))); // startup: the skill's own text mentions `evals:`, mid-line
  });
});

// --- slices round: state, due check and the session-start line ---

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const SLICES_LINE = (reason) => `evals: a slices round is due (${reason}): run triqual eval slices round`;
const reportName = (ms) => `${new Date(ms).toISOString().replaceAll(':', '-')}.json`;

// A temp evals dir, a roles file naming review-fixer, and a transcripts root.
function withSlices(fn) {
  const base = mkdtempSync(join(tmpdir(), 'cm-slices-'));
  try {
    const evals = join(base, 'evals');
    const slices = join(evals, 'slices');
    mkdirSync(join(slices, 'reports'), { recursive: true });
    const rolesFile = join(base, 'slice-roles.json');
    writeFileSync(rolesFile, JSON.stringify({ 'review-fixer': { arms: {} } }));
    const root = join(base, 'projects');
    mkdirSync(join(root, 'proj'), { recursive: true });
    const addReport = (ms) => writeFileSync(join(slices, 'reports', reportName(ms)), '{}');
    const transcript = (name, dispatches, mtimeMs, role = 'review-fixer') => {
      const file = join(root, 'proj', name);
      writeFileSync(file, Array.from({ length: dispatches }, () => JSON.stringify({ input: { subagent_type: `roles:${role}` } })).join('\n'));
      utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
      return file;
    };
    return fn({ base, evals, slices, rolesFile, root, addReport, transcript, state: join(slices, 'state.json') });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const notice = (t, now = NOW) => slicesNotice({ evals: t.evals, rolesFile: t.rolesFile, root: t.root, now });

test('slicesNotice is null when the roles file is absent', () => {
  withSlices((t) => {
    assert.equal(slicesNotice({ evals: t.evals, rolesFile: join(t.base, 'nope.json'), root: t.root, now: NOW }), null);
  });
});

test('slicesNotice says a round is due when no report exists yet', () => {
  withSlices((t) => {
    assert.equal(notice(t), SLICES_LINE('no report yet'));
  });
});

test('slicesNotice names the age of a report older than 14 days', () => {
  withSlices((t) => {
    t.addReport(NOW - 15 * DAY);
    assert.equal(notice(t), SLICES_LINE('last report 15 days ago'));
  });
});

test('slicesNotice is null for a report 14 days old and for a recent one', () => {
  withSlices((t) => {
    t.addReport(NOW - 14 * DAY);
    assert.equal(notice(t), null);
    t.addReport(NOW - 3 * DAY);
    assert.equal(notice(t), null);
  });
});

test('slicesNotice counts 30 new dispatches of a configured role, and 29 are not enough', () => {
  withSlices((t) => {
    t.addReport(NOW - 3 * DAY);
    t.transcript('a.jsonl', 29, NOW - DAY);
    assert.equal(notice(t), null);
    t.transcript('b.jsonl', 1, NOW - DAY);
    assert.equal(notice(t), SLICES_LINE('30 new review-fixer dispatches'));
  });
});

test('slicesNotice ignores dispatches of a role the roles file does not name', () => {
  withSlices((t) => {
    t.addReport(NOW - 3 * DAY);
    t.transcript('a.jsonl', 40, NOW - DAY, 'tdd-implementer');
    assert.equal(notice(t), null);
  });
});

test('slicesNotice does not read transcripts older than lastRoundAt', () => {
  withSlices((t) => {
    t.addReport(NOW - 3 * DAY);
    writeState(t.state, { v: 1, lastRoundAt: new Date(NOW - 2 * DAY).toISOString(), counts: {} });
    t.transcript('old.jsonl', 40, NOW - 3 * DAY);
    assert.equal(notice(t), null);
    t.transcript('new.jsonl', 30, NOW - DAY);
    assert.equal(notice(t), SLICES_LINE('30 new review-fixer dispatches'));
  });
});

test('slicesNotice gives null for a corrupt state.json and does not throw', () => {
  withSlices((t) => {
    t.addReport(NOW - 20 * DAY);
    writeFileSync(t.state, '{not json');
    assert.equal(notice(t), null);
  });
});

test('slicesNotice gives null for a corrupt roles file, an unreadable root and a missing evals directory', () => {
  withSlices((t) => {
    writeFileSync(t.rolesFile, '{nope');
    assert.equal(notice(t), null);
    writeFileSync(t.rolesFile, JSON.stringify({ 'review-fixer': {} }));
    t.addReport(NOW - 3 * DAY);
    assert.equal(slicesNotice({ evals: t.evals, rolesFile: t.rolesFile, root: join(t.base, 'missing'), now: NOW }), null);
    assert.equal(slicesNotice({ evals: join(t.base, 'missing'), rolesFile: join(t.base, 'nope'), root: t.root, now: NOW }), null);
  });
});

test('readState gives the state, and null for a missing, corrupt or wrongly shaped file', () => {
  withSlices((t) => {
    assert.equal(readState(t.state), null);
    writeFileSync(t.state, JSON.stringify({ v: 1, lastRoundAt: '2026-12-01T00:00:00.000Z', counts: { a: 3 } }));
    assert.deepEqual(readState(t.state), { v: 1, lastRoundAt: '2026-12-01T00:00:00.000Z', counts: { a: 3 } });
    for (const body of ['{x', 'null', '[]', '{"v":2,"lastRoundAt":"x","counts":{}}', '{"v":1,"lastRoundAt":5,"counts":{}}', '{"v":1,"lastRoundAt":"x","counts":[]}']) {
      writeFileSync(t.state, body);
      assert.equal(readState(t.state), null, body);
    }
  });
});

test('writeState writes mode 0600 through an atomic replace and readState reads it back', () => {
  withSlices((t) => {
    const state = { v: 1, lastRoundAt: '2026-12-01T00:00:00.000Z', counts: { 'review-fixer': 7 } };
    writeState(t.state, state);
    assert.equal(statSync(t.state).mode & 0o777, 0o600);
    assert.deepEqual(readState(t.state), state);
    writeState(t.state, { ...state, counts: { 'review-fixer': 8 } });
    assert.equal(statSync(t.state).mode & 0o777, 0o600);
    assert.equal(readState(t.state).counts['review-fixer'], 8);
  });
});

test('countNewDispatches counts newer main transcripts only, per role, and skips subagent files', () => {
  withSlices((t) => {
    t.transcript('a.jsonl', 2, NOW - DAY);
    t.transcript('old.jsonl', 5, NOW - 10 * DAY);
    mkdirSync(join(t.root, 'proj', 'sess', 'subagents'), { recursive: true });
    writeFileSync(join(t.root, 'proj', 'sess', 'subagents', 'agent-ab.jsonl'), '"subagent_type":"roles:review-fixer"');
    const since = new Date(NOW - 2 * DAY).toISOString();
    assert.deepEqual(countNewDispatches({ root: t.root, since, roles: ['review-fixer', 'tdd-implementer'] }), { 'review-fixer': 2, 'tdd-implementer': 0 });
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'] }), { 'review-fixer': 7 });
    assert.deepEqual(countNewDispatches({ root: join(t.base, 'missing'), since, roles: ['review-fixer'] }), { 'review-fixer': 0 });
  });
});

test('countNewDispatches stops reading once a role reaches the limit', () => {
  withSlices((t) => {
    for (const name of ['a.jsonl', 'b.jsonl', 'c.jsonl']) t.transcript(name, 30, NOW - DAY);
    const reads = [];
    const read = (file, start, length) => (reads.push(file), readFileSync(file).subarray(start, start + length));
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], limit: 30, readRange: read }), { 'review-fixer': 30 });
    assert.equal(reads.length, 1);
    reads.length = 0;
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], readRange: read }), { 'review-fixer': 90 });
    assert.equal(reads.length, 3);
  });
});

test('countNewDispatches caps a role at the limit and keeps reading while no role has reached it', () => {
  withSlices((t) => {
    t.transcript('a.jsonl', 40, NOW - DAY);
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], limit: 30 }), { 'review-fixer': 30 });
    t.transcript('a.jsonl', 10, NOW - DAY);
    t.transcript('b.jsonl', 10, NOW - DAY);
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], limit: 30 }), { 'review-fixer': 20 });
  });
});

// --- incremental scan: <evals>/slices/scan.json, a read budget, a reset when `since` changes ---

const DISPATCH = (role = 'review-fixer') => `${JSON.stringify({ input: { subagent_type: `roles:${role}` } })}\n`;
// A transcript of `n` complete lines (ending in a newline, as real ones do); `append` adds `n` more lines to it.
const lines = (t, name, n, mtimeMs, mode = 'w') => {
  const file = join(t.root, 'proj', name);
  (mode === 'a' ? appendFileSync : writeFileSync)(file, DISPATCH().repeat(n));
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
};
// A range reader that records (file, start, length) of every read.
const spy = () => {
  const reads = [];
  return { reads, readRange: (file, start, length) => (reads.push({ file, start, length }), readFileSync(file).subarray(start, start + length)) };
};
const scan = (t, extra = {}) => countNewDispatches({ root: t.root, since: new Date(NOW - 2 * DAY).toISOString(), roles: ['review-fixer'], cacheFile: join(t.slices, 'scan.json'), ...extra });
const lineBytes = Buffer.byteLength(DISPATCH());

test('a second scan reads only the bytes appended since the first, and counts old plus new', () => {
  withSlices((t) => {
    const a = lines(t, 'a.jsonl', 3, NOW - DAY);
    const first = spy();
    assert.deepEqual(scan(t, first), { 'review-fixer': 3 });
    assert.deepEqual(first.reads, [{ file: a, start: 0, length: 3 * lineBytes }]);
    const cache = JSON.parse(readFileSync(join(t.slices, 'scan.json'), 'utf8'));
    assert.deepEqual(cache, { since: new Date(NOW - 2 * DAY).toISOString(), files: { [a]: { size: 3 * lineBytes, counts: { 'review-fixer': 3 } } } });
    assert.equal(statSync(join(t.slices, 'scan.json')).mode & 0o777, 0o600);
    const unchanged = spy();
    assert.deepEqual(scan(t, unchanged), { 'review-fixer': 3 });
    assert.deepEqual(unchanged.reads, []);
    lines(t, 'a.jsonl', 2, NOW - DAY / 2, 'a');
    const second = spy();
    assert.deepEqual(scan(t, second), { 'review-fixer': 5 });
    assert.deepEqual(second.reads, [{ file: a, start: 3 * lineBytes, length: 2 * lineBytes }]);
  });
});

test('a last line still being written is counted now but read again from its start, so it is never counted twice', () => {
  withSlices((t) => {
    const a = join(t.root, 'proj', 'a.jsonl');
    const whole = DISPATCH();
    writeFileSync(a, whole + whole.slice(0, -2)); // the second line has its needle but no closing and no newline yet
    utimesSync(a, (NOW - DAY) / 1000, (NOW - DAY) / 1000);
    assert.deepEqual(scan(t), { 'review-fixer': 2 });
    appendFileSync(a, whole.slice(-2) + whole);
    utimesSync(a, (NOW - DAY / 2) / 1000, (NOW - DAY / 2) / 1000);
    const s = spy();
    assert.deepEqual(scan(t, s), { 'review-fixer': 3 });
    assert.equal(s.reads[0].start, lineBytes);
  });
});

test('a file that shrank is read again from the start', () => {
  withSlices((t) => {
    lines(t, 'a.jsonl', 4, NOW - DAY);
    assert.deepEqual(scan(t), { 'review-fixer': 4 });
    lines(t, 'a.jsonl', 1, NOW - DAY / 2);
    assert.deepEqual(scan(t), { 'review-fixer': 1 });
  });
});

test('the read budget stops the scan; the saved progress lets later calls finish and reach the limit', () => {
  withSlices((t) => {
    for (const name of ['a.jsonl', 'b.jsonl', 'c.jsonl']) lines(t, name, 20, NOW - DAY);
    const size = 20 * lineBytes;
    let calls = 0;
    let counts;
    const totals = [];
    do {
      const s = spy();
      counts = scan(t, { limit: 30, readBudget: size, readRange: s.readRange });
      totals.push(s.reads.reduce((n, r) => n + r.length, 0));
      calls += 1;
    } while (counts['review-fixer'] < 30 && calls < 10);
    assert.ok(totals.every((n) => n <= size), totals.join(','));
    assert.deepEqual(totals, [size, size]);
    assert.equal(calls, 2);
    assert.equal(counts['review-fixer'], 30);
  });
});

test('a budget hit with no role at the limit returns what was counted and saves the progress', () => {
  withSlices((t) => {
    for (const name of ['a.jsonl', 'b.jsonl']) lines(t, name, 20, NOW - DAY);
    const s = spy();
    assert.deepEqual(scan(t, { limit: 30, readBudget: 5 * lineBytes, readRange: s.readRange }), { 'review-fixer': 5 });
    assert.equal(s.reads.length, 1);
    const cache = JSON.parse(readFileSync(join(t.slices, 'scan.json'), 'utf8'));
    assert.equal(Object.values(cache.files)[0].counts['review-fixer'], 5);
    assert.equal(Object.values(cache.files)[0].size, 5 * lineBytes);
  });
});

test('a changed since resets the cache', () => {
  withSlices((t) => {
    lines(t, 'a.jsonl', 3, NOW - DAY);
    scan(t);
    const s = spy();
    assert.deepEqual(scan(t, { since: new Date(NOW - 3 * DAY).toISOString(), ...s }), { 'review-fixer': 3 });
    assert.equal(s.reads.length, 1);
    assert.equal(s.reads[0].start, 0);
    assert.equal(JSON.parse(readFileSync(join(t.slices, 'scan.json'), 'utf8')).since, new Date(NOW - 3 * DAY).toISOString());
  });
});

test('a role added to the roles file is counted from the transcripts already scanned', () => {
  withSlices((t) => {
    const a = join(t.root, 'proj', 'a.jsonl');
    writeFileSync(a, DISPATCH() + DISPATCH('tdd-implementer') + DISPATCH('tdd-implementer'));
    utimesSync(a, (NOW - DAY) / 1000, (NOW - DAY) / 1000);
    assert.deepEqual(scan(t), { 'review-fixer': 1 });
    assert.deepEqual(scan(t, { roles: ['review-fixer', 'tdd-implementer'] }), { 'review-fixer': 1, 'tdd-implementer': 2 });
  });
});

test('a corrupt or wrongly shaped cache file is treated as empty and never throws', () => {
  withSlices((t) => {
    lines(t, 'a.jsonl', 3, NOW - DAY);
    const since = new Date(NOW - 2 * DAY).toISOString();
    for (const body of ['{nope', 'null', '[]', '{"since":1}', JSON.stringify({ since, files: [] }), JSON.stringify({ since, files: { x: 1 } }),
      JSON.stringify({ since, files: { [join(t.root, 'proj', 'a.jsonl')]: { size: -5, counts: 'x' } } }),
      JSON.stringify({ since, files: { [join(t.root, 'proj', 'a.jsonl')]: { size: 1e9, counts: { 'review-fixer': 99 } } } })]) {
      writeFileSync(join(t.slices, 'scan.json'), body);
      assert.deepEqual(scan(t), { 'review-fixer': 3 }, body);
    }
    // an unwritable cache location does not throw either
    assert.deepEqual(scan(t, { cacheFile: join(t.root, 'proj', 'a.jsonl', 'scan.json') }), { 'review-fixer': 3 });
  });
});

test('without a cache file the scan reads everything every call (the round counts)', () => {
  withSlices((t) => {
    lines(t, 'a.jsonl', 3, NOW - DAY);
    const s = spy();
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], ...s }), { 'review-fixer': 3 });
    assert.deepEqual(countNewDispatches({ root: t.root, since: null, roles: ['review-fixer'], ...s }), { 'review-fixer': 3 });
    assert.equal(s.reads.length, 2);
  });
});

test('slicesNotice keeps its scan in <evals>/slices/scan.json: the notice is null while the budget is spent, due once the scan is finished', () => {
  withSlices((t) => {
    t.addReport(NOW - 3 * DAY);
    for (const name of ['a.jsonl', 'b.jsonl']) lines(t, name, 20, NOW - DAY);
    const size = 20 * lineBytes;
    assert.equal(slicesNotice({ evals: t.evals, rolesFile: t.rolesFile, root: t.root, now: NOW, readBudget: size }), null);
    assert.ok(existsSync(join(t.slices, 'scan.json')));
    const s = spy();
    assert.equal(slicesNotice({ evals: t.evals, rolesFile: t.rolesFile, root: t.root, now: NOW, readBudget: size, readRange: s.readRange }), SLICES_LINE('30 new review-fixer dispatches'));
    assert.equal(s.reads.length, 1);
    assert.equal(statSync(join(t.slices, 'scan.json')).mode & 0o777, 0o600);
  });
});

test('slicesNotice reads the count reached (30) rather than scanning on past it', () => {
  withSlices((t) => {
    t.addReport(NOW - 3 * DAY);
    for (const name of ['a.jsonl', 'b.jsonl', 'c.jsonl']) t.transcript(name, 30, NOW - DAY);
    assert.equal(notice(t), SLICES_LINE('30 new review-fixer dispatches'));
  });
});

test('roundDue is due when the last report is more than 14 days old by a fraction', () => {
  const at = (days) => new Date(NOW - days * DAY).toISOString();
  assert.deepEqual(roundDue({ state: null, lastReportAt: at(14.5), counts: {}, now: NOW }), { due: true, reason: 'last report 14 days ago' });
  assert.deepEqual(roundDue({ state: null, lastReportAt: at(14), counts: {}, now: NOW }), { due: false, reason: '' });
});

test('roundDue is due with no report, past 14 days, or at 30 dispatches of one role, and states why', () => {
  const day = (n) => new Date(NOW - n * DAY).toISOString();
  assert.deepEqual(roundDue({ state: null, lastReportAt: null, counts: {}, now: NOW }), { due: true, reason: 'no report yet' });
  assert.deepEqual(roundDue({ state: null, lastReportAt: day(14), counts: {}, now: NOW }), { due: false, reason: '' });
  assert.deepEqual(roundDue({ state: null, lastReportAt: day(15), counts: {}, now: NOW }), { due: true, reason: 'last report 15 days ago' });
  assert.deepEqual(roundDue({ state: null, lastReportAt: day(1), counts: { a: 29, b: 30 }, now: NOW }), { due: true, reason: '30 new b dispatches' });
  assert.deepEqual(roundDue({ state: null, lastReportAt: day(20), counts: { a: 31 }, now: NOW }), { due: true, reason: 'last report 20 days ago, 31 new a dispatches' });
});

test('sessionContext carries the slices line in a checkout when the roles file exists and a round is due', () => {
  withTree((t) => {
    const cfg = join(t.base, 'roles.json');
    writeFileSync(cfg, JSON.stringify({ 'review-fixer': { arms: {} } }));
    const env = { TRIQUAL_EVALS_DIR: t.evals, TRIQUAL_SLICE_ROLES_FILE: cfg, TRIQUAL_TRANSCRIPTS_DIR: join(t.base, 'none') };
    const out = sessionContext({ home: t.home, pluginRoot: PLUGIN_ROOT, source: 'resume', env, cwd: t.repo });
    assert.ok(out.includes(SLICES_LINE('no report yet')));
    assert.ok(!(sessionContext({ home: t.home, pluginRoot: PLUGIN_ROOT, source: 'resume', env, cwd: t.other }) ?? '').includes('slices round'));
    assert.ok(!(context(t, { cwd: t.repo }) ?? '').includes('slices round')); // no roles file
  });
});
