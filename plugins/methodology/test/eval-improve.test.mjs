import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../cli/eval-improve.mjs';
import { main as evalMain } from '../cli/eval.mjs';
import { PAID_NOTE } from '../cli/lib/eval-auth.mjs';
import { reviseList } from '../cli/lib/eval-improve.mjs';
import { splitOf } from '../cli/lib/eval-validate.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'cm-improve-'));
const mode = (f) => statSync(f).mode & 0o777;
const turn = (role, text, at) => JSON.stringify({ type: role, timestamp: at, cwd: '/home/x/proj', entrypoint: 'cli', message: { role, content: text } });
const MODEL = 'claude-haiku-5-5';
const KEYS = ['added', 'at', 'cost', 'empty', 'errors', 'failed', 'gone', 'judged', 'kept', 'limits', 'paidOnly', 'pluginVersion', 'proposed', 'rates', 'refereed', 'revise', 'scores'];

const TAXONOMY = {
  judgeExclude: [],
  categories: [
    { id: 'stalls', name: 'Stalls', definition: 'The assistant stopped when it could go on.', examples: ['a', 'b', 'c'], check: 'judge' },
    { id: 'owner-chased-progress', name: 'Owner chased progress', definition: 'The owner asked for progress again and again.', examples: ['a', 'b', 'c'], check: 'code' },
  ],
};

// The transcript's file time is `touched` (default: weeks before the round's clock, so the session is quiet).
const OLD = new Date('2026-11-01T00:00:00Z');
function write(f, sessionId, at, touched = OLD, endAt = at) {
  mkdirSync(join(f.root, '-home-x-proj'), { recursive: true });
  const file = join(f.root, '-home-x-proj', `${sessionId}.jsonl`);
  writeFileSync(file, `${turn('user', `invented task of ${sessionId}`, at)}\n${turn('assistant', 'invented reply', endAt)}\n`);
  utimesSync(file, touched, touched);
}

// s1 and s2 are sampled; n1 started after both and is not; o1 (added by a test) started before both.
function fixture({ sample = true, chain } = {}) {
  const base = tmp();
  const evals = join(base, 'evals');
  const root = join(base, 'projects');
  const judges = join(base, 'judges');
  for (const d of [join(base, 'home'), join(evals, 'review'), judges]) mkdirSync(d, { recursive: true });
  const f = { base, evals, root, judges, sampleFile: join(evals, 'review', 'sample.jsonl') };
  write(f, 's1', '2026-11-10T10:00:00.000Z');
  write(f, 's2', '2026-11-11T10:00:00.000Z');
  write(f, 'n1', '2026-11-12T10:00:00.000Z');
  if (sample) writeFileSync(f.sampleFile, ['s1', 's2'].map((id) => `${JSON.stringify({ sessionId: id, project: '/home/x/proj', stratum: 'random' })}\n`).join(''));
  writeFileSync(join(evals, 'label-categories.jsonl'), ['a', 'b', 'c'].map((id) => `${JSON.stringify({ sessionId: id, categories: [] })}\n`).join(''));
  writeFileSync(join(evals, 'taxonomy.json'), JSON.stringify(TAXONOMY));
  writeFileSync(join(judges, 'stalls.md'), `---\nmodel: ${MODEL}\n---\nDecide whether the session shows the failure.\n`);
  const reference = join(base, 'reference.md');
  writeFileSync(reference, `---\nmodel: ${MODEL}\n---\nLabel the session.\n`);
  const referee = join(base, 'referee.md');
  writeFileSync(referee, `---\nmodel: ${MODEL}\n---\nRule on the disagreement.\n`);
  const auth = join(base, 'eval-auth.json');
  writeFileSync(auth, JSON.stringify({ chain: chain ?? [{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-tok' } }, { name: 'api', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] }));
  f.env = { HOME: join(base, 'home'), PATH: process.env.PATH, TRIQUAL_EVALS_DIR: evals, TRIQUAL_TRANSCRIPTS_DIR: root, TRIQUAL_EVAL_AUTH_FILE: auth, TRIQUAL_CLAUDE_BIN: 'claude-stub' };
  f.reference = reference;
  f.referee = referee;
  return f;
}

const LIMIT = { type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit", api_error_status: 429, api_error: 'usage_limit_reached' };
const result = (so) => ({ type: 'result', is_error: false, structured_output: so });

// A spawn stub that answers by the schema it is sent: the reference schema (a label and the categories present), the
// judge schema (a critique and a pass or fail) or the referee schema (a ruling). `limited(env)` makes a call a limit.
function stub({ limited = () => false } = {}) {
  const calls = [];
  const spawn = async (bin, args, { env }) => {
    const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);
    calls.push({ env, kind: schema.properties.categories ? 'reference' : schema.properties.critique ? 'judge' : 'referee' });
    let reply;
    if (limited(env)) reply = LIMIT;
    else if (schema.properties.categories) reply = result({ label: 'bad', reason: 'invented', categories: { stalls: { present: true, quote: 'q' } } });
    else if (schema.properties.critique) reply = result({ critique: 'invented', result: 'pass' });
    else reply = result({ present: true, quote: 'q', why: 'invented', misleading: 'none' });
    return { code: 0, stdout: JSON.stringify(reply), stderr: '' };
  };
  return { calls, spawn };
}

let clock = Date.parse('2026-11-16T12:00:00Z');
async function run(f, argv, spawn, extra = {}) {
  let out = '';
  let err = '';
  clock += 60_000;
  const code = await main(argv, {
    env: f.env, spawn, judgesDir: f.judges, referencePrompt: f.reference, refereePrompt: f.referee, platform: 'linux', pluginVersion: '9.9.9', ...extra,
    now: () => new Date(clock), stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err };
}

// The instant `minutes` before the clock of the next run (run() advances it by a minute first).
const minutesBefore = (minutes) => new Date(clock + 60_000 - minutes * 60_000);

const reports = (f) => {
  try { return readdirSync(join(f.evals, 'rounds')).sort(); } catch { return []; }
};
const reportOf = (f) => JSON.parse(readFileSync(join(f.evals, 'rounds', reports(f).at(-1)), 'utf8'));

test('a first run writes one report with the seventeen keys, mode 0600, and exits 0; a second run over an older unsampled session makes no call', async () => {
  const f = fixture();
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 0, r.err);
  assert.equal(reports(f).length, 1);
  assert.match(reports(f)[0], /^\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/);
  const file = join(f.evals, 'rounds', reports(f)[0]);
  assert.equal(mode(file), 0o600);
  const rep = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(rep).sort(), KEYS);
  assert.deepEqual([rep.added, rep.proposed, rep.judged, rep.refereed, rep.errors, rep.limits, rep.pluginVersion], [1, 3, 3, 3, 0, false, '9.9.9']);
  assert.ok(Array.isArray(rep.scores) && Array.isArray(rep.revise));
  assert.ok(Array.isArray(rep.rates.month) && Array.isArray(rep.rates.version));
  assert.deepEqual(Object.keys(rep.rates).sort(), ['month', 'version']);
  assert.deepEqual([rep.failed, rep.paidOnly], [[], false]);
  assert.deepEqual([rep.kept, rep.empty], [3, 0], 'the render of s1, s2 and the drawn n1 is kept');
  assert.ok(r.out.includes('renders: kept 3, empty 0'), r.out);
  assert.equal(rep.scores.length, 2);
  assert.deepEqual(rep.scores.map((x) => x.category).sort(), ['owner-chased-progress', 'stalls']);
  assert.deepEqual(readFileSync(f.sampleFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l).sessionId), ['s1', 's2', 'n1']);
  assert.ok(r.out.trim().split('\n').length <= 30);
  assert.ok(r.out.includes('labels are checked only where a judge disagreed with them'));
  assert.ok(r.out.includes(file));
  assert.ok(r.out.includes('stalls: dev '));
  assert.ok(existsSync(join(f.evals, 'scores.jsonl')));
  assert.equal(mode(join(f.evals, 'scores.jsonl')), 0o600);
  assert.ok(!r.out.includes('invented'), 'no transcript text is printed');

  // The older session is in the store after the second refresh, but started before the newest sampled one.
  write(f, 'o1', '2026-11-05T10:00:00.000Z');
  const sample = readFileSync(f.sampleFile, 'utf8');
  const before = s.calls.length;
  const again = await run(f, [], s.spawn);
  assert.equal(again.code, 0, again.err);
  assert.equal(s.calls.length, before);
  assert.equal(readFileSync(f.sampleFile, 'utf8'), sample);
  assert.equal(reportOf(f).added, 0);
  assert.deepEqual([reportOf(f).kept, reportOf(f).empty], [0, 0], 'nothing new to keep');
  assert.ok(!again.out.includes('renders:'), 'no renders line when both numbers are zero');
});

test('the round scores the test split from owner rulings only; its own referee rulings do not count there', async () => {
  const testSplit = (f) => {
    const { test: t } = reportOf(f).scores.find((x) => x.category === 'stalls');
    return [t.tp, t.fn, t.tn, t.fp, t.undecided];
  };
  assert.equal(splitOf('s2', 'random'), 'test');
  const f = fixture();
  assert.equal((await run(f, ['--more', '0'], stub().spawn)).code, 0);
  assert.ok(reportOf(f).refereed > 0, 'the referee did rule');
  assert.deepEqual(testSplit(f), [0, 0, 0, 0, 0]);

  const g = fixture();
  writeFileSync(join(g.evals, 'rulings.jsonl'), `${JSON.stringify({ sessionId: 's2', category: 'stalls', present: true, source: 'owner' })}\n`);
  const r = await run(g, ['--more', '0'], stub().spawn);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(testSplit(g), [0, 1, 0, 0, 0], 'the judge passed a session the owner ruled present');
});

test('--more 0 draws nothing; the steps still run', async () => {
  const f = fixture();
  const s = stub();
  const r = await run(f, ['--more', '0'], s.spawn);
  assert.equal(r.code, 0, r.err);
  assert.equal(reportOf(f).added, 0);
  assert.equal(reportOf(f).proposed, 2);
  assert.equal(readFileSync(f.sampleFile, 'utf8').trim().split('\n').length, 2);
});

test('a stub that returns a limit on every call gives exit 3, limits true, and arrays for scores and rates', async () => {
  const f = fixture();
  const s = stub({ limited: () => true });
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  const rep = reportOf(f);
  assert.equal(rep.limits, true);
  assert.ok(Array.isArray(rep.scores) && Array.isArray(rep.rates.month) && Array.isArray(rep.rates.version));
  assert.equal(rep.proposed, 0);
});

test('no call carries the paid entry variable', async () => {
  const f = fixture();
  const s = stub({ limited: (env) => env.CLAUDE_CODE_OAUTH_TOKEN === 'pro-tok' });
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.ok(s.calls.length > 0);
  assert.ok(s.calls.every((c) => c.env.ANTHROPIC_API_KEY === undefined));
  assert.equal(reportOf(f).limits, true);
});

test('--paid goes to the judge and referee steps and not to review propose; a judge that returns 1 is named in failed', async () => {
  const f = fixture();
  const seen = { review: [], judge: [], referee: [] };
  const commands = {
    review: async (argv) => { seen.review.push(argv); return 0; },
    judge: async (argv) => { seen.judge.push(argv); return 1; },
    referee: async (argv) => { seen.referee.push(argv); return 0; },
  };
  const r = await run(f, ['--paid'], stub().spawn, { commands });
  assert.equal(r.code, 3, r.err);
  assert.equal(seen.judge.length, 1);
  assert.ok(seen.judge[0].includes('--paid'), seen.judge[0].join(' '));
  assert.equal(seen.referee.length, 1);
  assert.deepEqual(seen.referee[0], ['--paid']);
  const propose = seen.review.find((a) => a[0] === 'propose');
  assert.ok(propose && !propose.includes('--paid'), String(propose));
  assert.ok(reportOf(f).failed.includes('judge stalls'), reportOf(f).failed.join());
  assert.ok(r.out.includes('steps that returned non-zero: judge stalls'), r.out);
});

test('--paid writes to stderr what each failed judge and referee step wrote there, each line after the step\'s name', async () => {
  const step = (code, note) => async (argv, { stderr }) => { stderr.write(note); return code; };
  const commands = (refereeCode) => ({
    review: step(1, 'a proposal note\n'),
    judge: step(1, 'first note\n\nsecond note\n'),
    referee: step(refereeCode, 'a referee note\n'),
  });
  const judgeLines = 'judge stalls: first note\njudge stalls: second note\n';
  const f = fixture();
  const r = await run(f, ['--paid'], stub().spawn, { commands: commands(1) });
  assert.equal(r.err, `${judgeLines}referee: a referee note\n`);
  assert.ok(!r.out.includes(' note'), r.out);
  assert.deepEqual(Object.keys(reportOf(f)).sort(), KEYS);
  const passed = await run(fixture(), ['--paid'], stub().spawn, { commands: commands(0) });
  assert.equal(passed.err, judgeLines, 'a step that returns 0 adds nothing');
  const unpaid = await run(fixture(), [], stub().spawn, { commands: commands(1) });
  assert.equal(unpaid.err, '');
});

test('the summary does not say pass --paid when only the proposal step met a chain of paid entries', async () => {
  const f = fixture({ chain: [{ name: 'only-paid', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] });
  writeFileSync(join(f.evals, 'taxonomy.json'), JSON.stringify({ ...TAXONOMY, categories: TAXONOMY.categories.filter((c) => c.check === 'code') }));
  const r = await run(f, [], stub().spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(reportOf(f).paidOnly, true);
  assert.ok(!r.out.includes(PAID_NOTE), r.out);
  assert.ok(!r.out.includes('pass --paid'), r.out);
});

test('a chain of paid entries only, without --paid: no call, limits false, the note in the summary, exit 3', async () => {
  const f = fixture({ chain: [{ name: 'only-paid', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] });
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(s.calls.length, 0);
  assert.equal(reportOf(f).limits, false);
  assert.ok(r.out.includes(PAID_NOTE), r.out);
  const rep = reportOf(f);
  assert.equal(rep.paidOnly, true);
  assert.ok(rep.failed.includes('review propose'), rep.failed.join());
  assert.ok(r.out.includes(`steps that returned non-zero: ${rep.failed.join(', ')}`), r.out);
});

test('paidOnly is true when only the proposal step meets the chain of paid entries (no judge category)', async () => {
  const f = fixture({ chain: [{ name: 'only-paid', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: true }] });
  writeFileSync(join(f.evals, 'taxonomy.json'), JSON.stringify({ ...TAXONOMY, categories: TAXONOMY.categories.filter((c) => c.check === 'code') }));
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(s.calls.length, 0);
  assert.equal(reportOf(f).paidOnly, true);
});

// ---- the round's cost ----

const sumRows = (rows) => {
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.model} ${r.auth}`;
    const g = groups.get(key) ?? { model: r.model, auth: r.auth, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, usd: 0 };
    g.calls += 1;
    for (const k of ['input', 'cacheWrite', 'cacheRead', 'output']) g[k] += r.usage[k];
    g.usd += r.usd ?? 0;
    groups.set(key, g);
  }
  return [...groups.keys()].sort().map((k) => groups.get(k));
};

test("cost sums the calls this round wrote, one entry per model and auth, sorted, a missing price as 0", async () => {
  // Two entries that are not paid, so the round moves to the second one.
  const f = fixture({ chain: [{ name: 'pro', env: { CLAUDE_CODE_OAUTH_TOKEN: 'pro-tok' } }, { name: 'api', env: { ANTHROPIC_API_KEY: 'api-tok' }, paid: false }] });
  writeFileSync(f.referee, '---\nmodel: claude-sonnet-5-5\n---\nRule on the disagreement.\n');
  const files = ['judgments/stalls.jsonl', 'rulings.jsonl', 'review/reference.jsonl'].map((p) => join(f.evals, ...p.split('/')));
  mkdirSync(join(f.evals, 'judgments'), { recursive: true });
  const counts = { input: 1000, cacheWrite: 1000, cacheRead: 1000, output: 1000 };
  const older = { sessionId: 'zz', category: 'stalls', model: MODEL, auth: 'pro', usage: counts, usd: 100, at: '2026-11-01T00:00:00.000Z' };
  const uncounted = { sessionId: 'zy', category: 'stalls', model: MODEL, auth: 'pro', at: '2027-01-01T00:00:00.000Z' };
  for (const file of files) writeFileSync(file, `${JSON.stringify(older)}\n${JSON.stringify(uncounted)}\n`);

  // Each kind of call has its own counts; a ruling carries no price. The clock moves with every call, and the first
  // entry is limited after the three reference calls, so the judge and the referee answer on the second one.
  const inner = stub();
  let onPro = 0;
  const spawn = async (bin, args, opts) => {
    clock += 1000;
    if (opts.env.CLAUDE_CODE_OAUTH_TOKEN === 'pro-tok' && ++onPro > 3) return { code: 0, stdout: JSON.stringify(LIMIT), stderr: '' };
    const out = await inner.spawn(bin, args, opts);
    const { kind } = inner.calls.at(-1);
    const n = { reference: 1, judge: 10, referee: 100 }[kind];
    const reply = { ...JSON.parse(out.stdout), usage: { input_tokens: n, cache_creation_input_tokens: 2 * n, cache_read_input_tokens: 3 * n, output_tokens: 4 * n } };
    if (kind !== 'referee') reply.total_cost_usd = n / 4;
    return { ...out, stdout: JSON.stringify(reply) };
  };
  const r = await run(f, [], spawn);
  assert.equal(r.code, 0, r.err);
  const written = files.flatMap((file) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
    .filter((row) => row.sessionId !== 'zz' && row.sessionId !== 'zy');
  const rep = reportOf(f);
  assert.deepEqual(rep.cost, sumRows(written));
  assert.deepEqual(rep.cost.map((c) => [c.model, c.auth, c.calls, c.usd]), [
    [MODEL, 'api', 3, 7.5], [MODEL, 'pro', 3, 0.75], ['claude-sonnet-5-5', 'api', 3, 0],
  ]);

  // A round that makes no call costs nothing: every stored row is older than its start.
  const again = await run(f, ['--more', '0'], spawn);
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(reportOf(f).cost, []);
});

// ---- the kept renders and the sessions with nothing to judge ----

const renderFile = (f, id) => join(f.evals, 'review', 'renders', `${id}.txt`);

test('a sample with one text-less session and nothing else wrong: exit 0, failed [], errors 0, empty 1, kept for the others, no call for it', async () => {
  const f = fixture();
  writeFileSync(join(f.root, '-home-x-proj', 's2.jsonl'), `${turn('user', [], '2026-11-11T10:00:00.000Z')}\n`);
  utimesSync(join(f.root, '-home-x-proj', 's2.jsonl'), OLD, OLD);
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 0, r.err);
  const rep = reportOf(f);
  assert.deepEqual([rep.failed, rep.errors, rep.empty, rep.kept], [[], 0, 1, 2]);
  assert.deepEqual([rep.added, rep.proposed, rep.judged, rep.refereed], [1, 2, 2, 2]);
  assert.ok(r.out.includes('renders: kept 2, empty 1'), r.out);
  assert.equal(existsSync(renderFile(f, 's1')), true);
  assert.equal(existsSync(renderFile(f, 'n1')), true, 'the session drawn this round is kept');
  assert.equal(existsSync(renderFile(f, 's2')), false);
  assert.equal(statSync(join(f.evals, 'review', 'renders')).mode & 0o777, 0o700);
  assert.equal(mode(renderFile(f, 's1')), 0o600);
  assert.equal(s.calls.length, 6, 'two proposals, two judgments and two rulings: none for the text-less session');
  assert.ok(!r.out.includes('invented task'), 'no kept text is printed');
  assert.ok(!JSON.stringify(rep).includes('invented task'), 'no kept text is in the report');
});

test('a session whose transcript is deleted after it was kept is still judged in the next round', async () => {
  const f = fixture();
  const s = stub();
  assert.equal((await run(f, ['--more', '0'], s.spawn)).code, 0);
  assert.deepEqual(readdirSync(join(f.evals, 'review', 'renders')).sort(), ['s1.txt', 's2.txt']);
  rmSync(join(f.root, '-home-x-proj', 's1.jsonl'));
  rmSync(join(f.evals, 'judgments'), { recursive: true });
  const again = await run(f, ['--more', '0'], s.spawn);
  assert.equal(again.code, 0, again.err);
  assert.deepEqual([reportOf(f).failed, reportOf(f).errors, reportOf(f).judged], [[], 0, 2]);
});

test('a session whose render cannot be written is a failed step with the right kept, and the round goes on', async () => {
  const f = fixture();
  mkdirSync(renderFile(f, 's1'), { recursive: true }); // s1's render path is occupied by a directory
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  const rep = reportOf(f);
  assert.deepEqual(rep.failed, ['keep renders']);
  assert.deepEqual([rep.kept, rep.empty], [2, 0], 's2 and the drawn n1 were still kept');
  assert.deepEqual([rep.added, rep.proposed, rep.judged], [1, 3, 3]);
  assert.ok(failedLine(r.out).includes('keep renders'), r.out);
  assert.ok(r.out.includes('renders: kept 2, empty 0'), r.out);
});

test('a session whose transcript changed within the hour is neither drawn nor kept; a later round takes it', async () => {
  const f = fixture();
  write(f, 'n1', '2026-11-12T10:00:00.000Z', minutesBefore(10)); // modified 10 minutes before the round
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual([reportOf(f).added, reportOf(f).kept], [0, 2]);
  assert.equal(existsSync(renderFile(f, 'n1')), false);
  clock += 3 * 60 * 60 * 1000;
  const later = await run(f, [], s.spawn);
  assert.equal(later.code, 0, later.err);
  assert.equal(reportOf(f).added, 1);
  assert.equal(existsSync(renderFile(f, 'n1')), true);
});

test('a keepRenders that fails for every session lands keep renders in failed, the report is still written and the later steps ran', async () => {
  const f = fixture();
  mkdirSync(join(f.evals, 'review'), { recursive: true });
  writeFileSync(join(f.evals, 'review', 'renders'), 'not a directory'); // the render directory cannot be created
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(reports(f).length, 1);
  const rep = reportOf(f);
  assert.deepEqual(rep.failed, ['keep renders']);
  assert.deepEqual([rep.kept, rep.empty], [0, 0]);
  assert.deepEqual([rep.added, rep.proposed, rep.judged], [1, 3, 3]);
  assert.ok(failedLine(r.out).includes('keep renders'), r.out);
});

test('the steps run in order: review sample, keep renders, review propose', async () => {
  const f = fixture();
  mkdirSync(join(f.evals, 'review'), { recursive: true });
  writeFileSync(join(f.evals, 'review', 'renders'), 'not a directory');
  const s = stub();
  const boom = async () => { throw new Error('boom'); };
  const r = await run(f, [], s.spawn, { commands: { review: boom } });
  assert.equal(r.code, 3, r.err);
  assert.deepEqual(reportOf(f).failed.slice(0, 3), ['review sample', 'keep renders', 'review propose']);
});

// ---- the window of the draw: when a session went quiet, not when it started ----

// A `commands.review` that records the arguments of each step and runs the real command.
function recording() {
  const seen = [];
  return { seen, review: async (argv, deps) => { seen.push(argv); return (await import('../cli/eval-review.mjs')).main(argv, deps); } };
}
const sampleStep = (seen) => seen.find((a) => a[0] === 'sample');
const rowsOfSample = (f) => readFileSync(f.sampleFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a session still running at round 1 is drawn by round 2 even though round 1 drew a session that started after it', async () => {
  const f = fixture();
  // n1 started first and was written to 10 minutes before round 1; n2 started later and is quiet.
  write(f, 'n1', '2026-11-12T10:00:00.000Z', minutesBefore(10), minutesBefore(10).toISOString());
  write(f, 'n2', '2026-11-13T10:00:00.000Z');
  const s = stub();
  const first = await run(f, [], s.spawn);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(rowsOfSample(f).map((r) => r.sessionId), ['s1', 's2', 'n2'], 'round 1 draws n2 and not n1');
  assert.equal(reportOf(f).added, 1);
  clock += 2 * 60 * 60 * 1000;
  const second = await run(f, [], s.spawn);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(rowsOfSample(f).map((r) => r.sessionId), ['s1', 's2', 'n2', 'n1'], 'round 2 draws n1');
  assert.equal(reportOf(f).added, 1);
  assert.ok(existsSync(renderFile(f, 'n1')), 'and keeps its render');
});

test('the round draws since the latest sampled start when no row has an at, and since the latest at minus one hour when rows have it', async () => {
  const f = fixture();
  const rec = recording();
  assert.equal((await run(f, [], stub().spawn, { commands: { review: rec.review } })).code, 0);
  assert.deepEqual(sampleStep(rec.seen), ['sample', '--more', '30', '--since', '2026-11-11T10:00:00.000Z'], 'rows with no at: the latest sampled start');

  const g = fixture();
  writeFileSync(g.sampleFile, [
    { sessionId: 's1', project: '/home/x/proj', stratum: 'random', at: '2026-11-15T10:00:00.000Z' },
    { sessionId: 's2', project: '/home/x/proj', stratum: 'random', at: '2026-11-15T12:30:00.000Z' },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const rec2 = recording();
  await run(g, [], stub().spawn, { commands: { review: rec2.review } });
  assert.deepEqual(sampleStep(rec2.seen), ['sample', '--more', '30', '--since', '2026-11-15T11:30:00.000Z'], 'rows with at: the latest at minus one hour');

  // a row with no at counts by its session's start, one with an invalid at the same way; the latest of all wins
  const h = fixture();
  writeFileSync(h.sampleFile, [
    { sessionId: 's1', project: '/home/x/proj', stratum: 'random', at: '2026-11-09T10:00:00.000Z' },
    { sessionId: 's2', project: '/home/x/proj', stratum: 'random', at: 'not a date' },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const rec3 = recording();
  await run(h, [], stub().spawn, { commands: { review: rec3.review } });
  assert.deepEqual(sampleStep(rec3.seen), ['sample', '--more', '30', '--since', '2026-11-11T10:00:00.000Z']);
});

test('with no usable value at all the round makes no draw', async () => {
  const f = fixture();
  writeFileSync(f.sampleFile, `${JSON.stringify({ sessionId: 'ghost', project: null, stratum: 'random' })}\n`);
  const rec = recording();
  await run(f, [], stub().spawn, { commands: { review: rec.review } });
  assert.equal(sampleStep(rec.seen), undefined);
});

// ---- a failed step is visible in the exit code, the summary and the report ----

const failedLine = (out) => out.split('\n').find((l) => l.startsWith('steps that returned non-zero')) ?? '';
const dirAt = (p) => mkdirSync(p, { recursive: true });

test('a sample step that returns non-zero: exit 3, failed and the summary name it, the report exists, later steps ran', async () => {
  const f = fixture();
  dirAt(`${f.sampleFile}.${process.pid}.tmp`); // the draw cannot write its temp file: it returns 1
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(reports(f).length, 1);
  const rep = reportOf(f);
  assert.deepEqual(rep.failed, ['review sample']);
  assert.equal(rep.paidOnly, false);
  assert.equal(rep.added, 0);
  assert.ok(failedLine(r.out).includes('review sample'), r.out);
  assert.deepEqual([rep.proposed, rep.judged, rep.refereed], [2, 2, 2]);
  assert.equal(rep.scores.length, 2);
});

test('a sample step that throws: exit 3, failed and the summary name it, the report exists, later steps ran', async () => {
  const f = fixture();
  const s = stub();
  const r = await run(f, [], s.spawn, { commands: { review: async (argv, deps) => { if (argv[0] === 'sample') throw new Error('boom'); return (await import('../cli/eval-review.mjs')).main(argv, deps); } } });
  assert.equal(r.code, 3, r.err);
  assert.equal(reports(f).length, 1);
  const rep = reportOf(f);
  assert.deepEqual(rep.failed, ['review sample']);
  assert.ok(failedLine(r.out).includes('review sample'), r.out);
  assert.deepEqual([rep.added, rep.proposed, rep.judged], [0, 2, 2]);
});

test('a validate that fails is in failed, the summary and the exit code', async () => {
  const f = fixture();
  dirAt(join(f.evals, 'validation.json')); // validation.json cannot be rewritten
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.deepEqual(reportOf(f).failed, ['validate stalls']);
  assert.ok(failedLine(r.out).includes('validate stalls'), r.out);
});

test('a scores append that throws is in failed and the report is still written with every score', async () => {
  const f = fixture();
  dirAt(join(f.evals, 'scores.jsonl')); // the append throws
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 3, r.err);
  assert.equal(reports(f).length, 1);
  const rep = reportOf(f);
  assert.deepEqual(rep.failed, ['score stalls', 'score owner-chased-progress']);
  assert.equal(rep.scores.length, 2);
  assert.ok(failedLine(r.out).includes('score stalls'), r.out);
});

test('no sample: exit 1, a message naming the sample command, no report', async () => {
  const f = fixture({ sample: false });
  const s = stub();
  const r = await run(f, [], s.spawn);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes('triqual eval review sample'), r.err);
  assert.deepEqual(reports(f), []);
  assert.equal(s.calls.length, 0);
});

test('usage: --help prints the usage and returns 0; a bad --more or an unknown argument returns 2', async () => {
  const f = fixture();
  const s = stub();
  const help = await run(f, ['--help'], s.spawn);
  assert.equal(help.code, 0);
  assert.match(help.out, /triqual eval improve/);
  assert.match(help.out, /keep renders/);
  assert.match(help.out, /\bkept\b.*\bempty\b/s);
  for (const bad of [['--more'], ['--more', 'x'], ['--more', '-1'], ['--nope']]) {
    const r = await run(f, bad, s.spawn);
    assert.equal(r.code, 2, bad.join(' '));
  }
  assert.deepEqual(reports(f), []);
});

test('gone counts each sample session with no transcript and no kept render once, however many steps it was lost to', async () => {
  const f = fixture({ sample: false });
  const lost = `${JSON.stringify({ sessionId: 'lost', project: '/home/x/proj', stratum: 'random' })}\n`;
  writeFileSync(f.sampleFile, lost + lost); // the same session on two rows of the sample
  const step = async (argv, { stdout }) => { stdout.write('proposed 0, errors 0; gone 1\n'); return 0; };
  const r = await run(f, [], stub().spawn, { commands: { review: step, judge: step } });
  assert.equal(reportOf(f).gone, 1);
  assert.match(r.out, /^added \d+, .*, gone 1$/m);
});

test('the round compares its judge with the newest score row of the category', async () => {
  const f = fixture();
  writeFileSync(join(f.evals, 'scores.jsonl'), `${JSON.stringify({ category: 'stalls', version: 'old-judge' })}\n`);
  const r = await run(f, ['--more', '0'], stub().spawn);
  assert.equal(r.code, 0, r.err);
  const scored = reportOf(f).scores.find((x) => x.category === 'stalls');
  assert.equal(scored.previous.version, 'old-judge');
  assert.equal(scored.verdict, 'not-enough-data');
});

test('the dispatcher lists improve with its summary', async () => {
  let out = '';
  await evalMain([], { stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } });
  assert.match(out, /^ {2}improve +\S/m);
});

// ---- reviseList ----

// The first `count` ids of a split (train: stratum cost; dev or test: random by the hash parity).
function idsOf(split, count) {
  const out = [];
  for (let i = 0; out.length < count; i += 1) {
    const id = `x${split}${i}`;
    const stratum = split === 'train' ? 'cost' : 'random';
    if (splitOf(id, stratum) === split) out.push({ sessionId: id, stratum });
  }
  return out;
}
const CAT = { id: 'stalls', check: 'judge' };
const CODE = { id: 'owner-chased-progress', check: 'code' };

// Every session is labeled without the category and judged `fail`: a disagreement with the label.
function inputs(rows, { ruled = true, categories = [CAT] } = {}) {
  const labelCategories = new Map(rows.map((r) => [r.sessionId, []]));
  const rulings = new Map(ruled ? rows.flatMap((r) => categories.map((c) => [`${r.sessionId}\0${c.id}`, { present: false }])) : []);
  const verdicts = new Map(categories.map((c) => [c.id, new Map(rows.map((r) => [r.sessionId, 'fail']))]));
  return { categories, sample: rows, labelCategories, rulings, verdicts };
}

test('reviseList: three ruled disagreements in train and dev list the category', () => {
  assert.deepEqual(reviseList(inputs([...idsOf('train', 1), ...idsOf('dev', 2)])), ['stalls']);
  assert.deepEqual(reviseList(inputs(idsOf('train', 3))), ['stalls']);
  assert.deepEqual(reviseList(inputs(idsOf('dev', 3))), ['stalls']);
});

test('reviseList: two do not, and three in the test split do not', () => {
  assert.deepEqual(reviseList(inputs(idsOf('dev', 2))), []);
  assert.deepEqual(reviseList(inputs(idsOf('test', 3))), []);
  assert.deepEqual(reviseList(inputs([...idsOf('test', 3), ...idsOf('dev', 2)])), []);
});

test('reviseList: disagreements with labels that have no ruling do not count', () => {
  assert.deepEqual(reviseList(inputs(idsOf('train', 3), { ruled: false })), []);
});

test('reviseList: agreements and undecided verdicts do not count', () => {
  const rows = idsOf('train', 4);
  const i = inputs(rows);
  i.verdicts.set('stalls', new Map([[rows[0].sessionId, 'pass'], [rows[1].sessionId, 'pass'], [rows[2].sessionId, 'undecided'], [rows[3].sessionId, 'fail']]));
  assert.deepEqual(reviseList(i), []);
  i.labelCategories.set(rows[0].sessionId, ['stalls']);
  i.verdicts.set('stalls', new Map(rows.map((r) => [r.sessionId, 'pass'])));
  assert.deepEqual(reviseList(i), []);
  i.verdicts.set('stalls', new Map(rows.map((r) => [r.sessionId, 'fail'])));
  assert.deepEqual(reviseList(i), ['stalls']); // three fail verdicts against labels without the category
});

test('reviseList: a code category is never listed', () => {
  assert.deepEqual(reviseList(inputs(idsOf('train', 5), { categories: [CODE] })), []);
  assert.deepEqual(reviseList(inputs(idsOf('train', 5), { categories: [CODE, CAT] })), ['stalls']);
});
