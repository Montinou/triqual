// The owner's rulings on the judge test sessions: `triqual eval review serve --rule` shows one unruled session at a time, the
// sample rows of the test split that no judgeExclude pattern names and that have text to judge (the text the judges read:
// lib/eval-renders.mjs sessionRender), with each judge category of the taxonomy to answer present, absent or cannot tell.
// The page shows that text, the session's id and project, and those categories: no judgment, referee ruling or proposal. POST /rule
// appends one owner row per category to <evals>/rulings.jsonl (mode 0600) in one write under withStoreLock; a session with
// an owner row is never offered or written again. startGuarded (lib/eval-serve.mjs) checks Host, Origin and the token, and
// every transcript string reaches the HTML through escapeHtml. node: built-ins only.
import { appendFileSync, chmodSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ensureDir } from './eval-paths.mjs';
import { sessionRender } from './eval-renders.mjs';
import { escapeHtml, pageShell, startGuarded } from './eval-serve.mjs';
import { readJsonl } from './eval-store.mjs';
import { judgeExcluded, loadTaxonomy } from './eval-taxonomy.mjs';
import { splitOf } from './eval-validate.mjs';
import { withStoreLock } from './role-eval.mjs';

const ANSWERS = new Map([['present', true], ['absent', false], ['cannot-tell', null]]);
const CHOICES = [['present', 'Present'], ['absent', 'Absent'], ['cannot-tell', 'Cannot tell']];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The session ids with an owner row in the rulings file (a referee's row does not rule a session for the owner).
const ownerRuled = (file) => new Set(readJsonl(file).rows.filter((r) => r.source === 'owner' && typeof r.sessionId === 'string').map((r) => r.sessionId));

// The file's text ('' when absent), to know whether its last line is torn before an append.
const textOf = (file) => {
  try { return readFileSync(file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return ''; throw e; }
};

const SCRIPT = `
const HEADER = 'x-triqual-token';
const body = document.body;
const status = document.getElementById('status');
document.getElementById('save').addEventListener('click', async () => {
  const fields = document.querySelectorAll('fieldset[data-category]');
  const answers = {};
  for (const f of fields) { const c = f.querySelector('input:checked'); if (c) answers[f.dataset.category] = c.value; }
  if (Object.keys(answers).length !== fields.length) { status.textContent = 'answer every category'; return; }
  status.textContent = 'saving...';
  try {
    const res = await fetch('/rule', { method: 'POST', headers: { 'content-type': 'application/json', [HEADER]: body.dataset.auth },
      body: JSON.stringify({ sessionId: body.dataset.session, answers }) });
    if (!res.ok) { status.textContent = 'refused (' + res.status + ')'; return; }
    location.href = '/';
  } catch (e) { status.textContent = 'failed: ' + e.message; }
});`;

const rulePage = (nonce, token, row, text, categories) => {
  const fields = categories.map((c, i) => `<fieldset data-category="${escapeHtml(c.id)}"><legend>${escapeHtml(c.name)}</legend>`
    + `<p class="meta">${escapeHtml(c.definition)}</p>${CHOICES.map(([value, label]) => `<label><input type="radio" name="c${i}" value="${value}"> ${label}</label>`).join(' ')}</fieldset>`).join('\n');
  const inner = `<h1>Rule on a test session</h1>
<p class="meta">session ${escapeHtml(row.sessionId)} · project ${escapeHtml(row.project ?? 'unknown')}</p>
<h2>Transcript text</h2><div class="msg">${escapeHtml(text)}</div>
<h2>Is each failure present in this session?</h2>
${fields}
<p><button id="save" type="button">Save</button></p>
<p id="status" class="status" role="status"></p><script nonce="${nonce}">${SCRIPT}</script>`;
  return pageShell(nonce, inner, ` data-session="${escapeHtml(row.sessionId)}" data-auth="${escapeHtml(token)}"`);
};

const messagePage = (nonce, message) => pageShell(nonce, `<h1>Rule on test sessions</h1><p>${escapeHtml(message)}</p>`);

// -> the startGuarded result { url, address, close }. evals is the evals directory (<evals>/taxonomy.json,
// <evals>/review/sample.jsonl and the renders read; <evals>/rulings.jsonl written); home and platform feed judgeExcluded.
export async function startRuleServer({ evals, port = 0, token, home, platform }) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('startRuleServer needs a token');
  const taxonomy = loadTaxonomy(join(evals, 'taxonomy.json'), { examples: false });
  const categories = taxonomy.categories.filter((c) => c.check === 'judge');
  if (categories.length === 0) throw new Error('the taxonomy has no judge category to rule on');
  const rulingsFile = join(evals, 'rulings.jsonl');
  // The sample rows a ruling may be made on: the test split, not under a judgeExclude pattern.
  const testRows = readJsonl(join(evals, 'review', 'sample.jsonl')).rows
    .filter((r) => typeof r.sessionId === 'string')
    .filter((r) => splitOf(r.sessionId, r.stratum) === 'test' && !judgeExcluded(r.project ?? null, taxonomy.judgeExclude, { home, platform }));
  const byId = new Map(testRows.map((r) => [r.sessionId, r]));

  const showNext = (res, send) => {
    const ruled = ownerRuled(rulingsFile);
    for (const row of testRows) {
      if (ruled.has(row.sessionId)) continue;
      const text = sessionRender(evals, row);
      if (text.trim() === '') continue;
      send.page(res, 200, (nonce) => rulePage(nonce, token, row, text, categories));
      return;
    }
    send.page(res, 200, (nonce) => messagePage(nonce, 'No test session is left to rule on.'));
  };

  // The guard has already checked the Origin and the token of this POST. Read, check and append run under the store lock,
  // so two requests cannot both write the same session.
  const postRule = (req, res, send) => {
    send.readBody(req, res, (text) => {
      try {
        let b;
        try { b = JSON.parse(text); } catch { send.json(res, 400, { error: 'invalid JSON' }); return; }
        if (!isObject(b) || !isObject(b.answers)) { send.json(res, 400, { error: 'invalid body' }); return; }
        const shaped = Object.keys(b.answers).length === categories.length
          && categories.every((c) => Object.hasOwn(b.answers, c.id) && ANSWERS.has(b.answers[c.id]));
        if (!shaped) { send.json(res, 400, { error: 'answer present, absent or cannot-tell for every judge category' }); return; }
        const row = typeof b.sessionId === 'string' ? byId.get(b.sessionId) : undefined;
        if (row === undefined || sessionRender(evals, row).trim() === '') { send.json(res, 404, { error: 'unknown session' }); return; }
        const at = new Date().toISOString();
        const outcome = withStoreLock(`${rulingsFile}.lock`, () => {
          if (ownerRuled(rulingsFile).has(row.sessionId)) return 'already';
          ensureDir(dirname(rulingsFile));
          const before = textOf(rulingsFile);
          const lead = before !== '' && !before.endsWith('\n') ? '\n' : '';
          const lines = categories.map((c) => JSON.stringify({ sessionId: row.sessionId, category: c.id, present: ANSWERS.get(b.answers[c.id]), source: 'owner', at }));
          appendFileSync(rulingsFile, `${lead}${lines.join('\n')}\n`, { mode: 0o600 });
          chmodSync(rulingsFile, 0o600);
          return 'written';
        }, { waitMs: 30000 });
        if (outcome === 'already') send.json(res, 200, { already: true }); else send.json(res, 200, { ok: true });
      } catch {
        if (!res.headersSent) send.json(res, 500, { error: 'internal error' }); else res.end();
      }
    });
  };

  const routes = ({ method, path, req, res, send }) => {
    if (method === 'POST' && path === '/rule') { postRule(req, res, send); return; }
    if (method !== 'GET') { send.json(res, 405, { error: 'method not allowed' }, { allow: 'GET, POST' }); return; }
    if (path === '/') { showNext(res, send); return; }
    send.json(res, 404, { error: 'not found' });
  };

  return startGuarded({ port, token, routes });
}
