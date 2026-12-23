import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { startRuleServer } from '../cli/lib/eval-serve-rule.mjs';
import { splitOf } from '../cli/lib/eval-validate.mjs';

const GUARD = randomBytes(16).toString('hex');
const JUDGE_IDS = ['stopped-early', 'ignored-instruction', 'wrong-tool', 'false-claim', 'scope-creep', 'loop'];
const CODE_ID = 'secret-leak';

const roots = [];
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// The first id `<prefix><k>` whose split (a random-stratum row) is `want`, not in `skip`.
function idWith(want, prefix, skip = new Set()) {
  for (let k = 0; ; k += 1) {
    const id = `${prefix}${k}`;
    if (!skip.has(id) && splitOf(id, 'random') === want) return id;
  }
}

const taxonomy = () => ({
  judgeExclude: ['/clients/acme'],
  categories: [
    ...JUDGE_IDS.map((id) => ({ id, name: `Name ${id}`, definition: `Definition of ${id}.`, examples: [], check: 'judge' })),
    { id: CODE_ID, name: 'Secret leak', definition: 'A secret is printed.', examples: [], check: 'code' },
  ],
});

// An evals directory with the taxonomy, the sample rows (one transcript each), and optional judgments, rulings and proposals.
function fixture({ sessions, judgments = {}, rulings = [], proposals = [] }) {
  const root = mkdtempSync(join(tmpdir(), 'eval-serve-rule-'));
  roots.push(root);
  const evals = join(root, 'evals');
  mkdirSync(join(evals, 'review'), { recursive: true });
  writeFileSync(join(evals, 'taxonomy.json'), JSON.stringify(taxonomy()));
  const rows = sessions.map(({ id, text, project = '/work/one', stratum = 'random' }) => {
    const file = join(root, `${id}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
    return { sessionId: id, project, file, stratum, usd: 1, turns: 1 };
  });
  writeFileSync(join(evals, 'review', 'sample.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  if (Object.keys(judgments).length > 0) {
    mkdirSync(join(evals, 'judgments'), { recursive: true });
    for (const [id, list] of Object.entries(judgments)) {
      writeFileSync(join(evals, 'judgments', `${id}.jsonl`), list.map((j) => JSON.stringify(j)).join('\n') + '\n');
    }
  }
  if (rulings.length > 0) writeFileSync(join(evals, 'rulings.jsonl'), rulings.map((r) => JSON.stringify(r)).join('\n') + '\n');
  if (proposals.length > 0) writeFileSync(join(evals, 'review', 'reference.jsonl'), proposals.map((p) => JSON.stringify(p)).join('\n') + '\n');
  return { evals, home: join(root, 'home'), rows };
}

async function start(f) {
  const server = await startRuleServer({ evals: f.evals, port: 0, token: GUARD, home: f.home, platform: 'linux' });
  servers.push(server);
  return { ...server, base: server.url.replace(/\/$/, '') };
}

const rulesOf = (f) => {
  const file = join(f.evals, 'rulings.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const answers = (value = 'absent', overrides = {}) => Object.fromEntries(JUDGE_IDS.map((id) => [id, overrides[id] ?? value]));

const post = (base, body, token = GUARD) => fetch(`${base}/rule`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-triqual-token': token },
  body: JSON.stringify(body),
});

test('one unruled test session is shown, escaped, with six choices', async () => {
  const id = idWith('test', 's');
  const s = await start(fixture({ sessions: [{ id, text: '<script>x</script>' }] }));
  const page = await (await fetch(`${s.base}/`)).text();
  assert.match(page, /&lt;script&gt;x/);
  assert.doesNotMatch(page, /<script>x/);
  for (const judgeId of JUDGE_IDS) assert.ok(page.includes(judgeId));
  assert.doesNotMatch(page, new RegExp(CODE_ID));
  assert.equal(page.match(/<fieldset/g).length, 6);
  assert.equal(page.match(/type="radio"/g).length, 18);
});

test('the page never shows a judge, referee or proposed answer', async () => {
  const MARK = 'MARKER-7f3a';
  const id = idWith('test', 's');
  const s = await start(fixture({
    sessions: [{ id, text: 'plain owner text' }],
    judgments: { [id]: [{ sessionId: id, category: JUDGE_IDS[0], promptHash: 'h', result: 'fail', critique: MARK }] },
    // a referee ruling is not the owner's: the session is still offered
    rulings: [{ sessionId: id, category: JUDGE_IDS[0], present: true, source: 'referee', rationale: MARK, at: '2026-12-01T00:00:00Z' }],
    proposals: [{ sessionId: id, label: 'bad', categories: [JUDGE_IDS[0]], note: MARK }],
  }));
  const page = await (await fetch(`${s.base}/`)).text();
  assert.match(page, /plain owner text/);
  assert.doesNotMatch(page, new RegExp(MARK));
});

test('POST /rule appends one owner row per category, cannot tell as present null', async () => {
  const id = idWith('test', 's');
  const f = fixture({ sessions: [{ id, text: 'hello' }] });
  const s = await start(f);
  const short = await post(s.base, { sessionId: id, answers: { loop: 'present' } });
  assert.equal(short.status, 400);
  assert.equal(rulesOf(f).length, 0);
  const res = await post(s.base, { sessionId: id, answers: answers('absent', { 'stopped-early': 'cannot-tell', loop: 'present' }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const rows = rulesOf(f);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.source === 'owner'));
  assert.equal(rows.find((r) => r.category === 'stopped-early').present, null);
  assert.equal(rows.find((r) => r.category === 'loop').present, true);
  assert.equal(rows.find((r) => r.category === 'scope-creep').present, false);
  assert.equal(statSync(join(f.evals, 'rulings.jsonl')).mode & 0o777, 0o600);
});

test('a ruled session is not offered or written again; a dev or unknown session is refused', async () => {
  const ruled = idWith('test', 's');
  const other = idWith('test', 't');
  const dev = idWith('dev', 'd');
  const client = idWith('test', 'c');
  const f = fixture({
    sessions: [
      { id: ruled, text: 'first' },
      { id: dev, text: 'dev text' },
      { id: client, text: 'client text', project: '/clients/acme/app' },
      { id: other, text: 'second' },
    ],
  });
  const s = await start(f);
  assert.match(await (await fetch(`${s.base}/`)).text(), new RegExp(`data-session="${ruled}"`));
  assert.equal((await post(s.base, { sessionId: ruled, answers: answers() })).status, 200);
  assert.equal(rulesOf(f).length, 6);

  const next = await (await fetch(`${s.base}/`)).text();
  assert.doesNotMatch(next, new RegExp(`data-session="${ruled}"`));
  assert.match(next, new RegExp(`data-session="${other}"`));

  const again = await post(s.base, { sessionId: ruled, answers: answers('present') });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { already: true });
  assert.equal(rulesOf(f).length, 6);
  assert.ok(rulesOf(f).every((r) => r.present === false));

  for (const bad of [dev, client, 'nope']) {
    assert.equal((await post(s.base, { sessionId: bad, answers: answers() })).status, 404, bad);
  }
  assert.equal(rulesOf(f).length, 6);
});
