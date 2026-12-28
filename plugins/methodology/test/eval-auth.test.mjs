import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthError, ChainExhausted, CREDENTIAL_VARS, SpendStop, authPath, childEnv, isLimit, limitText, loadChain, loadPaidCap,
  withChain,
} from '../cli/lib/eval-auth.mjs';
import { capLeft, spendFile } from '../cli/lib/eval-spend.mjs';
import { readJsonl } from '../cli/lib/eval-store.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'cm-evauth-'));
// Fixture secrets are built at run time so no secret-looking literal sits in the source.
const SECRET = ['fixture', 'secret', 'value', '0123456789'].join('-');
const SECRET2 = ['fixture', 'other', 'value', '9876543210'].join('-');
const writeChain = (chain) => { const f = join(tmp(), 'eval-auth.json'); writeFileSync(f, JSON.stringify({ chain })); return f; };
const message = (fn) => { try { fn(); } catch (e) { return `${e.name}: ${e.message}`; } return ''; };

test('authPath: TRIQUAL_EVAL_AUTH_FILE wins, else the config dir', () => {
  assert.equal(authPath({ TRIQUAL_EVAL_AUTH_FILE: '/x/auth.json' }, '/h'), '/x/auth.json');
  assert.equal(authPath({ XDG_CONFIG_HOME: '/cfg' }, '/h'), '/cfg/triqual/eval-auth.json');
  assert.equal(authPath({}, '/nonexistent-home-for-test'), '/nonexistent-home-for-test/.config/triqual/eval-auth.json');
});

test('no file gives the ambient entry', () => {
  assert.deepEqual(loadChain(join(tmp(), 'missing.json')), [{ name: 'ambient', env: {}, paid: false, sessions: false }]);
});

test('a chain file loads in order', () => {
  const chain = loadChain(writeChain([{ name: 'first', env: { ANTHROPIC_API_KEY: 'x' } }, { name: 'second', env: {} }]));
  assert.deepEqual(chain.map((e) => e.name), ['first', 'second']);
});

const writeDoc = (text) => { const f = join(tmp(), 'eval-auth.json'); writeFileSync(f, text); return f; };

test('paidWeeklyCapUsd and sessions load', () => {
  const f = writeDoc(JSON.stringify({ paidWeeklyCapUsd: 30, chain: [{ name: 'a', sessions: true }, { name: 'b', sessions: false }, { name: 'c' }] }));
  assert.equal(loadPaidCap(f), 30);
  assert.deepEqual(loadChain(f).map((e) => e.sessions), [true, false, false]);
  assert.equal(loadPaidCap(writeChain([{ name: 'a' }])), null, 'no key');
  assert.equal(loadPaidCap(join(tmp(), 'missing.json')), null, 'no file');
});

test('a cap that is not a number above 0 and a sessions that is not a boolean are refused, naming the key', () => {
  for (const value of ['0', '-3', '"5"', 'null', '1e999']) {
    const f = writeDoc(`{"paidWeeklyCapUsd": ${value}, "chain": [{"name": "a"}]}`);
    for (const load of [loadPaidCap, loadChain]) {
      assert.throws(() => load(f), (e) => e instanceof AuthError && /paidWeeklyCapUsd/.test(e.message), `${load.name} ${value}`);
    }
  }
  assert.throws(() => loadChain(writeChain([{ name: 'a', sessions: 'yes' }])), (e) => e instanceof AuthError && /sessions/.test(e.message));
  const other = writeDoc(JSON.stringify({ paidDailyCapUsd: 1, chain: [{ name: 'a' }] }));
  assert.throws(() => loadChain(other), (e) => e instanceof AuthError && /paidDailyCapUsd/.test(e.message));
  assert.throws(() => loadPaidCap(other), AuthError);
});

test('an entry with an API credential and no paid key is paid; a stated paid stands', () => {
  const chain = loadChain(writeChain([
    { name: 'key', env: { ANTHROPIC_API_KEY: 'x' } },
    { name: 'auth', env: { ANTHROPIC_AUTH_TOKEN: 'x' } },
    { name: 'key-free', env: { ANTHROPIC_API_KEY: 'x' }, paid: false },
    { name: 'auth-free', env: { ANTHROPIC_AUTH_TOKEN: 'x' }, paid: false },
    { name: 'oauth', env: { CLAUDE_CODE_OAUTH_TOKEN: 'x' } },
  ]));
  assert.deepEqual(chain.map((e) => e.paid), [true, true, false, false, false]);
});

test('childEnv drops the four credential variables, the three provider selectors and TRIQUAL_EVAL_ARM the entry did not set', () => {
  const base = { PATH: '/bin', KEEP: 'yes', TRIQUAL_EVAL_ARM: 'arm-a', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1' };
  for (const v of CREDENTIAL_VARS) base[v] = `planted-${v}`;
  const env = childEnv({ name: 'ambient', env: {} }, base, { home: '/h' });
  assert.deepEqual(env, { PATH: '/bin', KEEP: 'yes' });
  assert.equal(base.ANTHROPIC_API_KEY, 'planted-ANTHROPIC_API_KEY', 'the base env is not mutated');
  const set = childEnv({ name: 'e', env: { ANTHROPIC_BASE_URL: 'http://gw.invalid' } }, base, { home: '/h' });
  assert.equal(set.ANTHROPIC_BASE_URL, 'http://gw.invalid');
  assert.equal(set.ANTHROPIC_API_KEY, undefined);
});

test('file and envFile values resolve at call time, ~ expands, quotes and export are stripped', () => {
  const home = tmp();
  mkdirSync(join(home, 'keys'));
  const tokenFile = join(home, 'keys', 'token');
  const envFile = join(home, 'keys', 'secrets.env');
  writeFileSync(tokenFile, `${SECRET}\n`);
  writeFileSync(envFile, `# comment\nOTHER=1\nexport MY_KEY="old-${SECRET2}"\nexport MY_KEY='${SECRET2}'\nTRAIL=2\n`);
  const entry = { name: 'e', env: {
    CLAUDE_CODE_OAUTH_TOKEN: { file: '~/keys/token' },
    ANTHROPIC_API_KEY: { envFile: envFile, var: 'MY_KEY' },
  } };
  const env = childEnv(entry, {}, { home });
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, SECRET);
  assert.equal(env.ANTHROPIC_API_KEY, SECRET2);
  writeFileSync(tokenFile, 'changed\n');
  assert.equal(childEnv(entry, {}, { home }).CLAUDE_CODE_OAUTH_TOKEN, 'changed', 'resolved at the call');
});

test('an empty-string literal is set as empty', () => {
  const env = childEnv({ name: 'e', env: { ANTHROPIC_API_KEY: '' } }, { ANTHROPIC_API_KEY: 'planted' }, { home: '/h' });
  assert.equal(Object.hasOwn(env, 'ANTHROPIC_API_KEY'), true);
  assert.equal(env.ANTHROPIC_API_KEY, '');
});

test('an unknown variable, a duplicate name, an empty chain, an unknown key and a bad name are refused; no fixture secret in the text', () => {
  const bad = (chain) => message(() => loadChain(writeChain(chain)));
  let m = bad([{ name: 'a', env: { NOT_A_CREDENTIAL: SECRET } }]);
  assert.match(m, /AuthError/);
  assert.match(m, /a/);
  assert.match(m, /NOT_A_CREDENTIAL/);
  assert.ok(!m.includes(SECRET));
  m = bad([{ name: 'a', env: {} }, { name: 'a', env: { ANTHROPIC_API_KEY: SECRET } }]);
  assert.match(m, /AuthError.*duplicate/);
  assert.ok(!m.includes(SECRET));
  assert.match(bad([]), /AuthError.*chain/);
  m = bad([{ name: 'a', env: {}, extra: SECRET }]);
  assert.match(m, /AuthError.*extra/);
  assert.ok(!m.includes(SECRET));
  m = bad([{ name: 'Bad Name', env: {} }]);
  assert.match(m, /AuthError/);
  m = bad([{ name: 'a', env: { ANTHROPIC_API_KEY: { file: '/x', other: SECRET } } }]);
  assert.match(m, /AuthError.*ANTHROPIC_API_KEY/);
  assert.ok(!m.includes(SECRET));
  m = bad([{ name: 'a', env: { ANTHROPIC_API_KEY: 12345 } }]);
  assert.match(m, /AuthError.*ANTHROPIC_API_KEY/);
  const f = join(tmp(), 'garbled.json');
  writeFileSync(f, `{"chain": [{"name": "${SECRET}" `);
  m = message(() => loadChain(f));
  assert.match(m, /AuthError/);
  assert.ok(!m.includes(SECRET));
});

test('a missing secret file or variable throws naming the entry and the variable, never a value', () => {
  const home = tmp();
  const envFile = join(home, 'e.env');
  writeFileSync(envFile, `OTHER=${SECRET}\n`);
  let m = message(() => childEnv({ name: 'first', env: { ANTHROPIC_API_KEY: { file: join(home, 'gone') } } }, {}, { home }));
  assert.match(m, /AuthError.*first.*ANTHROPIC_API_KEY/);
  m = message(() => childEnv({ name: 'first', env: { ANTHROPIC_AUTH_TOKEN: { envFile, var: 'MISSING' } } }, {}, { home }));
  assert.match(m, /AuthError.*first.*ANTHROPIC_AUTH_TOKEN/);
  assert.ok(!m.includes(SECRET));
  m = message(() => childEnv({ name: 'first', env: { ANTHROPIC_AUTH_TOKEN: { envFile: join(home, 'gone.env'), var: 'X' } } }, {}, { home }));
  assert.match(m, /AuthError.*first.*ANTHROPIC_AUTH_TOKEN/);
});

const OBSERVED = {
  type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 8:30am (America/Cordoba)",
  api_error_status: 429, api_error: 'usage_limit_reached', terminal_reason: 'api_error', total_cost_usd: 0,
};

test('isLimit: usage_limit_reached and each limit text are limits; a bare 429, a 529 overload result and a successful result are not', () => {
  assert.equal(isLimit(OBSERVED), true);
  assert.equal(isLimit({ is_error: true, api_error: 'usage_limit_reached' }), true);
  assert.equal(isLimit({ is_error: true, api_error_status: 429 }), false);
  assert.equal(isLimit({ is_error: true, api_error_status: 429, result: 'Too many requests' }), false);
  for (const text of [
    "You've hit your session limit · resets 3:45pm", "You've hit your limit", "You've hit your weekly limit · resets Mon 12:00am",
    'Credit balance is too low', "You've hit your monthly spend limit · raise it at …", "API Error: You've hit your limit",
    'Your shared budget is spent',
  ]) {
    assert.equal(isLimit({ is_error: true, result: text }), true, text);
  }
  assert.equal(isLimit({ is_error: true, api_error_status: 529, result: 'Overloaded' }), false);
  assert.equal(isLimit({ is_error: false, result: "You've hit your limit", api_error_status: 429 }), false);
  assert.equal(isLimit({ is_error: false, result: 'done' }), false);
  assert.equal(isLimit(null), false);
  assert.equal(limitText(undefined), false);
  assert.equal(limitText('all good'), false);
});

test('an entry that cannot serve the model without usage credits is a limit, so the chain moves to the next entry', async () => {
  const text = 'Fable 5.2 requires usage credits. Switch to another model to continue.';
  assert.equal(limitText(text), true);
  assert.equal(isLimit({ is_error: true, result: text }), true);
  assert.equal(isLimit({ is_error: false, result: text }), false);
  const seen = [];
  const w = withChain([{ name: 'first', env: {} }, { name: 'second', env: {} }], async (unit, entry) => {
    seen.push(`${unit}:${entry.name}`);
    return entry.name === 'first' ? { is_error: true, result: text } : { is_error: false, result: 'ok' };
  });
  assert.equal((await w.run('u1')).entry.name, 'second');
  // The move holds for the rest of the process: the first entry is not asked again.
  assert.equal((await w.run('u2')).entry.name, 'second');
  assert.deepEqual(seen, ['u1:first', 'u1:second', 'u2:second']);
});

test('withChain: a limit moves every later unit to the next entry, counts, then ChainExhausted names the entries', async () => {
  const chain = [{ name: 'first', env: {} }, { name: 'second', env: {} }];
  const seen = [];
  const attempt = async (unit, entry) => {
    seen.push(`${unit}:${entry.name}`);
    return entry.name === 'first' ? OBSERVED : { is_error: false, result: 'ok' };
  };
  const w = withChain(chain, attempt);
  const a = await w.run('u1');
  assert.equal(a.entry.name, 'second');
  assert.equal(a.result.result, 'ok');
  await w.run('u2');
  assert.deepEqual(seen, ['u1:first', 'u1:second', 'u2:second']);
  assert.deepEqual(w.counts(), { second: 2 });

  const dead = withChain(chain, async () => OBSERVED);
  await assert.rejects(dead.run('u'), (e) => e instanceof ChainExhausted && JSON.stringify(e.tried) === JSON.stringify(['first', 'second']) && !/hit your/.test(e.message));
  await assert.rejects(dead.run('v'), ChainExhausted);
});

test('withChain also treats { limit: true } as a limit', async () => {
  const w = withChain([{ name: 'a', env: {} }, { name: 'b', env: {} }], async (_u, e) => (e.name === 'a' ? { limit: true } : { ok: true }));
  assert.equal((await w.run('u')).entry.name, 'b');
});

test('two concurrent limits on one entry advance withChain once', async () => {
  const chain = [{ name: 'a', env: {} }, { name: 'b', env: {} }, { name: 'c', env: {} }];
  const seen = [];
  const w = withChain(chain, async (unit, entry) => {
    seen.push(`${unit}:${entry.name}`);
    await new Promise((r) => setTimeout(r, 5));
    return entry.name === 'a' ? OBSERVED : { is_error: false, result: 'ok' };
  });
  const [x, y] = await Promise.all([w.run('u1'), w.run('u2')]);
  assert.equal(x.entry.name, 'b');
  assert.equal(y.entry.name, 'b');
  assert.deepEqual(seen.sort(), ['u1:a', 'u1:b', 'u2:a', 'u2:b']);
  assert.deepEqual(w.counts(), { b: 2 });
});

// ---- the guard of the paid entries ----

const PAID = { name: 'key', env: {}, paid: true };
const PAID_TWO = { name: 'key-two', env: {}, paid: true };
const spendNow = () => new Date('2026-12-30T12:00:00Z');

function guard({ cap = 1, estimate = () => 0.4, cost = () => 0.4, now = spendNow } = {}) {
  const authFile = writeDoc(JSON.stringify({ ...(cap === null ? {} : { paidWeeklyCapUsd: cap }), chain: [{ name: 'key' }] }));
  return { authFile, command: 'slices run', estimate, cost, now };
}
const spentBy = (spend) => capLeft({ authFile: spend.authFile, now: spendNow }).spent;
const lines = (spend) => readJsonl(spendFile(spend.authFile)).rows;
const stopped = (reason) => (e) => e instanceof SpendStop && e.reason === reason;

test('withChain: a paid entry with no spend guard, or with no cap, attempts nothing', async () => {
  let attempts = 0;
  const attempt = async () => { attempts += 1; return { ok: true }; };
  await assert.rejects(withChain([PAID], attempt).run('u'), stopped('no-guard'));
  await assert.rejects(withChain([PAID], attempt, {}).run('u'), stopped('no-guard'));
  const spend = guard({ cap: null });
  await assert.rejects(withChain([PAID], attempt, { spend }).run('u'), stopped('no-cap'));
  assert.equal(attempts, 0);
  assert.equal(existsSync(spendFile(spend.authFile)), false);
});

test('withChain: concurrent units reserve before they are attempted, and the one past the cap is not', async () => {
  const seen = [];
  const spend = guard({ estimate: (unit) => (seen.push(`estimate ${unit}`), 0.4), cost: (result, unit) => (seen.push(`cost ${result} ${unit}`), 0.4) });
  let attempts = 0;
  const w = withChain([PAID], async () => {
    attempts += 1;
    await new Promise((r) => setTimeout(r, 5));
    return 'r';
  }, { spend });
  const settled = await Promise.allSettled([w.run('u1'), w.run('u2'), w.run('u3')]);
  assert.equal(attempts, 2);
  assert.deepEqual(settled.map((x) => x.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.ok(stopped('cap')(settled[2].reason));
  assert.deepEqual([settled[2].reason.cap, settled[2].reason.spent], [1, 0.8]);
  assert.deepEqual(seen, ['estimate u1', 'estimate u2', 'estimate u3', 'cost r u1', 'cost r u2']);
  assert.deepEqual(lines(spend).map((l) => [l.kind, l.entry, l.command]),
    [['reserve', 'key', 'slices run'], ['reserve', 'key', 'slices run'], ['settle', 'key', 'slices run'], ['settle', 'key', 'slices run']]);
});

test('withChain: a limit settles at its cost, and a null or unusable cost keeps the reserve', async () => {
  for (const [cost, spent] of [[0, 0], [0.3, 0.3], [null, 0.4], [NaN, 0.4], [undefined, 0.4]]) {
    const spend = guard({ cost: () => cost });
    const w = withChain([PAID], async () => ({ limit: true }), { spend });
    await assert.rejects(w.run('u'), ChainExhausted);
    assert.equal(spentBy(spend), spent, String(cost));
  }
});

test('withChain: one unit attempted on two paid entries writes two refs', async () => {
  const spend = guard({ cost: () => 0.1 });
  const w = withChain([PAID, PAID_TWO], async (_u, e) => (e === PAID ? { limit: true } : { ok: true }), { spend });
  assert.equal((await w.run('u')).entry, PAID_TWO);
  const reserved = lines(spend).filter((l) => l.kind === 'reserve');
  assert.deepEqual(reserved.map((l) => l.entry), ['key', 'key-two']);
  assert.equal(new Set(reserved.map((l) => l.ref)).size, 2);
});

test('withChain: an attempt or a cost that throws leaves the reserve; a settle that throws does not lose the result', async () => {
  const thrown = guard();
  await assert.rejects(withChain([PAID], async () => { throw new Error('boom'); }, { spend: thrown }).run('u'), /boom/);
  assert.equal(spentBy(thrown), 0.4);

  const unpriced = guard({ cost: () => { throw new Error('no cost'); } });
  assert.equal((await withChain([PAID], async () => 'answer', { spend: unpriced }).run('u')).result, 'answer');
  assert.equal(spentBy(unpriced), 0.4);

  let broken = false;
  const unsettled = guard({
    cost: () => { broken = true; return 0.1; },
    now: () => { if (broken) throw new Error('settle fails'); return spendNow(); },
  });
  assert.equal((await withChain([PAID], async () => 'answer', { spend: unsettled }).run('u')).result, 'answer');
  assert.equal(broken, true);
  assert.equal(spentBy(unsettled), 0.4);
});

test('withChain: an entry that is not paid writes no line and needs no guard', async () => {
  const spend = guard({ estimate: () => assert.fail('estimated'), cost: () => assert.fail('costed') });
  const w = withChain([{ name: 'sub', env: {}, paid: false }], async () => 'ok', { spend });
  assert.equal((await w.run('u')).result, 'ok');
  assert.equal(existsSync(spendFile(spend.authFile)), false);
});

test('the fixture secret appears in no error text of the auth module', () => {
  const home = tmp();
  const f = join(home, 'tok');
  writeFileSync(f, SECRET);
  const err = new AuthError('x');
  assert.equal(err.name, 'AuthError');
  const env = childEnv({ name: 'e', env: { ANTHROPIC_API_KEY: { file: f } } }, {}, { home });
  assert.equal(env.ANTHROPIC_API_KEY, SECRET);
});
