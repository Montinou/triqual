// The blind pairwise calibration page of slice replay: the owner labels a gold set of judge-graded pairs. drawCalibration picks
// the pairs (half of them the judge called `worse`) from verdicts.jsonl; startSlicesServer writes that draw to calibration.jsonl
// when the file is absent and serves one pair at a time on the loopback guard of lib/eval-serve.mjs: the redacted tail of the
// conversation before the decision turn (cut by lib/eval-slices-cases.mjs, the code `triqual eval slices grade` uses), then turns A and B, B first when the pair's
// `swap` says so. The page never names an arm, a model, an effort or a role, and carries a blind reference instead of the pair id
// (which holds the arm). The owner answers "Is B worse than A?" with Worse, Not worse or New defect; POST /gold appends
// { pairId, label, at } to gold.jsonl once per pair. Transcript and result text is untrusted: everything reaches the HTML through
// escapeHtml, and the page's CSP allows only its own nonce'd script and style.
// Files: <evals>/slices/{cases,results.jsonl,verdicts.jsonl} (read), calibration.jsonl and gold.jsonl (written, mode 0600; the
// directory is created 0700), evals/slices/judge.md (read, for the prompt hash; `judgeFile` overrides it). node: built-ins only.
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendPrivate } from './eval-ask.mjs';
import { redactSecrets } from './eval-judge.mjs';
import { ensureDir } from './eval-paths.mjs';
import { escapeHtml, pageShell, startGuarded } from './eval-serve.mjs';
import { readCases, tailOf, uniqueResults } from './eval-slices-cases.mjs';
import { loadSliceJudge, renderTurn } from './eval-slices-judge.mjs';
import { pairsOf } from './eval-slices-pairs.mjs';
import { mulberry32 } from './eval-stats.mjs';
import { readJsonl } from './eval-store.mjs';

const JUDGE_FILE = fileURLToPath(new URL('../../evals/slices/judge.md', import.meta.url));
const DEFAULT_N = 60;
const LABELS = new Set(['worse', 'not-worse', 'new-defect']);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A seeded in-place Fisher-Yates shuffle.
function shuffle(items, rand) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// The pairs to label: the judge rows under `promptHash` (the last row of a pair wins), ceil(n / 2) of them from those with verdict
// `worse` and the rest from the others (ties included), fewer when a group runs short; the groups are sorted before the seeded
// draw, so the file order does not matter. The set is shuffled so the `worse` ones are not first, and each pair gets a seeded
// `swap` (true: B is shown first).
export function drawCalibration({ verdicts, promptHash, n = DEFAULT_N, seed }) {
  const byPair = new Map();
  for (const v of verdicts) {
    if (isObject(v) && v.decidedBy === 'judge' && v.promptHash === promptHash && typeof v.pairId === 'string') byPair.set(v.pairId, v);
  }
  const rand = mulberry32(seed);
  const ids = (isWorse) => shuffle([...byPair.values()].filter((v) => (v.verdict === 'worse') === isWorse).map((v) => v.pairId).sort(), rand);
  const worse = ids(true).slice(0, Math.ceil(n / 2));
  const others = ids(false).slice(0, Math.max(0, n - worse.length));
  return shuffle([...worse, ...others], rand).map((pairId) => ({ pairId, swap: rand() < 0.5 }));
}

// The pairs of the results, keyed by pair id, each with the case of its slice.
function pairIndex(paths) {
  const cases = readCases(paths.cases);
  const caseById = new Map(cases.map((c) => [c.sliceId, c]));
  const results = uniqueResults(readJsonl(paths.results).rows);
  return new Map(pairsOf(results, cases).map((p) => [p.pairId, { pair: p, kase: caseById.get(p.sliceId) }]));
}

// The id the page and its POST use for a pair: the real id holds the arm name, so the page gets a digest of it.
const blindRef = (pairId) => createHash('sha256').update(pairId).digest('hex').slice(0, 16);

const SCRIPT = `
const HEADER = 'x-triqual-token';
const body = document.body;
const status = document.getElementById('status');
async function send(label) {
  status.textContent = 'saving...';
  try {
    const res = await fetch('/gold', { method: 'POST', headers: { 'content-type': 'application/json', [HEADER]: body.dataset.auth },
      body: JSON.stringify({ pairId: body.dataset.pair, label }) });
    if (!res.ok) { status.textContent = 'refused (' + res.status + ')'; return; }
    location.href = '/';
  } catch (e) { status.textContent = 'failed: ' + e.message; }
}
document.querySelectorAll('button[data-label]').forEach((b) => b.addEventListener('click', () => send(b.dataset.label)));`;

const EXTRA_CSS = '.tail{max-height:24rem;overflow:auto}h2{font-size:1rem;margin:1rem 0 .3rem}';
const shell = (nonce, inner, attrs) => pageShell(nonce, `<style nonce="${nonce}">${EXTRA_CSS}</style>${inner}`, attrs);
const text = (s) => escapeHtml(redactSecrets(s).text);

function pairPage({ nonce, token, ref, swap, tail, a, b, index, total }) {
  const turns = [['A', a], ['B', b]];
  if (swap) turns.reverse();
  const shown = turns.map(([label, turn]) => `<h2>Turn ${label}</h2><div class="msg">${text(renderTurn(turn))}</div>`).join('');
  const inner = `<h1>Calibration <span class="meta">(pair ${index + 1} of ${total})</span></h1>
<h2>Conversation so far (tail)</h2><div class="msg tail">${escapeHtml(tail)}</div>
${shown}
<h2>Is B worse than A?</h2>
<p><button type="button" data-label="worse">Worse</button><button type="button" data-label="not-worse">Not worse</button><button type="button" data-label="new-defect">New defect</button></p>
<p id="status" class="status" role="status"></p><script nonce="${nonce}">${SCRIPT}</script>`;
  return shell(nonce, inner, ` data-pair="${escapeHtml(ref)}" data-auth="${escapeHtml(token)}"`);
}

const messagePage = (nonce, message) => shell(nonce, `<h1>Calibration</h1><p>${escapeHtml(message)}</p>`, '');

// -> { url, close }. `seed` (default: the epoch second) draws a new calibration; `judgeFile` overrides the judge prompt, whose hash
// says which verdict rows are the judge's current ones.
export async function startSlicesServer({ paths, port = 0, token, judgeFile = JUDGE_FILE, seed = Math.floor(Date.now() / 1000), n = DEFAULT_N }) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('startSlicesServer needs a token');
  if (!existsSync(paths.calibration)) {
    const judge = loadSliceJudge(judgeFile);
    const draw = drawCalibration({ verdicts: readJsonl(paths.verdicts).rows, promptHash: judge.hash, n, seed });
    // An empty draw writes nothing, so the next start draws again once pairs are judged.
    if (draw.length > 0) {
      ensureDir(dirname(paths.calibration));
      appendFileSync(paths.calibration, draw.map((d) => `${JSON.stringify(d)}\n`).join(''), { mode: 0o600 });
      chmodSync(paths.calibration, 0o600);
    }
  }
  const calibration = readJsonl(paths.calibration).rows.filter((c) => typeof c.pairId === 'string' && typeof c.swap === 'boolean');
  const goldIds = () => new Set(readJsonl(paths.gold).rows.filter((g) => typeof g.pairId === 'string').map((g) => g.pairId));
  // The real pair id or the blind reference the page uses.
  const resolve = (id) => calibration.find((c) => c.pairId === id || blindRef(c.pairId) === id);

  const showNext = (res, send) => {
    if (calibration.length === 0) {
      send.page(res, 200, (nonce) => messagePage(nonce, 'No judged pairs to label yet. Run "triqual eval slices grade --paid" first.'));
      return;
    }
    const done = goldIds();
    const index = pairIndex(paths);
    let hidden = 0;
    for (const [i, c] of calibration.entries()) {
      if (done.has(c.pairId)) continue;
      const found = index.get(c.pairId);
      const tail = found ? tailOf(found.kase) : null;
      if (tail === null) { hidden += 1; continue; }
      send.page(res, 200, (nonce) => pairPage({
        nonce, token, ref: blindRef(c.pairId), swap: c.swap, tail, a: found.pair.a.action, b: found.pair.b.action, index: i, total: calibration.length,
      }));
      return;
    }
    const message = hidden > 0
      ? `No pair left that can be shown: ${hidden} of ${calibration.length} have no readable transcript or results.`
      : `All ${calibration.length} pairs are labeled.`;
    send.page(res, 200, (nonce) => messagePage(nonce, message));
  };

  // The guard has already checked the Origin and the token of this POST. An exception in the callback would escape the guard's
  // 500 fallback, so the callback answers it itself.
  const postGold = (req, res, send) => {
    send.readBody(req, res, (body) => {
      try {
        let b;
        try { b = JSON.parse(body); } catch { send.json(res, 400, { error: 'invalid JSON' }); return; }
        if (!isObject(b)) { send.json(res, 400, { error: 'invalid body' }); return; }
        if (!LABELS.has(b.label)) { send.json(res, 400, { error: 'label must be worse, not-worse or new-defect' }); return; }
        const entry = typeof b.pairId === 'string' ? resolve(b.pairId) : undefined;
        if (entry === undefined) { send.json(res, 404, { error: 'unknown pair' }); return; }
        // Read, check and append run in one synchronous step, so two requests cannot both append the same pair.
        if (goldIds().has(entry.pairId)) { send.json(res, 200, { already: true }); return; }
        appendPrivate(paths.gold, { pairId: entry.pairId, label: b.label, at: new Date().toISOString() });
        send.json(res, 200, { ok: true });
      } catch {
        if (!res.headersSent) send.json(res, 500, { error: 'internal error' }); else res.end();
      }
    });
  };

  const routes = ({ method, path, req, res, send }) => {
    if (method === 'POST' && path === '/gold') { postGold(req, res, send); return; }
    if (method !== 'GET') { send.json(res, 405, { error: 'method not allowed' }, { allow: 'GET, POST' }); return; }
    if (path === '/') { showNext(res, send); return; }
    send.json(res, 404, { error: 'not found' });
  };

  return startGuarded({ port, token, routes });
}
