// The Messages API client of the evals: the credential-chain entries that can call the API directly, one request with
// the retry and limit rules, and the Message Batches calls beside it (create, read, results). A key or token is read from
// the entry when the call starts, goes only into the request headers, and never reaches a returned error: an error is the
// status and the error type, nothing else. An error that cannot have been billed (no request sent, or a 4xx answer) also
// carries `unbilled: true` on callMessages; the batch calls return `{ error }` alone.
// Files: none read or written here beyond the secret files childEnv of lib/eval-auth.mjs resolves. node: built-ins only.
import { childEnv, limitText } from './eval-auth.mjs';

const DEFAULT_BASE = 'https://api.anthropic.com';
const API_VERSION = '2023-06-01';
// The waits of the three retries when the reply names no retry-after, in milliseconds.
const BACKOFF_MS = [2000, 8000, 30000];
const KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hasCredential = (entry) => KEY_VARS.some((k) => Object.hasOwn(entry.env ?? {}, k));

// The entries that can call the Messages API (an API key or an auth token); the others (OAuth only, ambient) are counted.
export function apiChain(chain) {
  const usable = chain.filter(hasCredential);
  return { usable, skippedOauth: chain.length - usable.length };
}

// A reply body is untrusted: its error type is shown only when it is a plain identifier.
const safeType = (type) => (typeof type === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(type) ? type : 'unknown');

function waitMs(res, attempt) {
  const raw = res.headers?.get?.('retry-after');
  const seconds = raw === null || raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : BACKOFF_MS[attempt];
}

// The request headers and base URL of an entry's credential -> { headers, base } | { error } (the error names no value).
function credential(entry, home) {
  let env;
  try {
    env = childEnv(entry, {}, { home });
  } catch (err) {
    // AuthError messages name the entry and the field, never a value.
    return { error: err?.name === 'AuthError' ? err.message : `chain entry ${entry?.name}: credential unresolved` };
  }
  const headers = { 'content-type': 'application/json', 'anthropic-version': API_VERSION };
  if (env.ANTHROPIC_API_KEY) headers['x-api-key'] = env.ANTHROPIC_API_KEY;
  else if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`;
  else return { error: `chain entry ${entry.name}: no API key or auth token` };
  return { headers, base: (env.ANTHROPIC_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '') };
}

// One round trip: the status, the response, its text and its JSON body (undefined when the text is not JSON); null when
// no reply came (the fetch threw or the body could not be read).
async function exchange(fetch, url, init) {
  let res;
  let text;
  try {
    res = await fetch(url, init);
    text = await res.text();
  } catch {
    return null;
  }
  let doc;
  try { doc = JSON.parse(text); } catch { doc = undefined; }
  return { status: res.status, res, text, doc };
}

// A 429 or 400 whose message is a usage limit or a spent credit balance.
const isLimitReply = (status, doc) => {
  const message = doc?.error?.message;
  return (status === 429 || status === 400) && typeof message === 'string' && (limitText(message) || /credit balance/i.test(message));
};

// The error of a failed reply: its status and its error type (or non-JSON body), never its message.
const httpError = (status, doc) => `${status} ${doc === undefined ? 'non-JSON body' : safeType(doc?.error?.type)}`;

// POSTs `request` to <ANTHROPIC_BASE_URL or https://api.anthropic.com>/v1/messages with the entry's credential.
// -> { response } | { limit: true } | { error, unbilled? }. A 429 or 400 whose message is a usage limit or a spent credit balance is
// a limit (the caller moves to the next entry, no wait). A 429, 529 or 5xx is retried up to 3 times, waiting retry-after
// seconds or 2, 8 and 30 seconds. Anything else that is not a 2xx, a network error or a body that is not JSON is an error.
export async function callMessages(request, entry, { fetch = globalThis.fetch, home, sleep = realSleep } = {}) {
  const cred = credential(entry, home);
  if (cred.error) return { error: cred.error, unbilled: true };
  const url = `${cred.base}/v1/messages`;
  const body = JSON.stringify(request);

  for (let attempt = 0; ; attempt++) {
    const got = await exchange(fetch, url, { method: 'POST', headers: cred.headers, body });
    if (!got) return { error: 'network error' };
    const { status, doc } = got;
    if (status >= 200 && status < 300) return doc === undefined ? { error: `${status} non-JSON body` } : { response: doc };
    if (isLimitReply(status, doc)) return { limit: true };
    if ((status === 429 || status === 529 || status >= 500) && attempt < BACKOFF_MS.length) {
      await sleep(waitMs(got.res, attempt));
      continue;
    }
    const error = httpError(status, doc);
    return status >= 400 && status < 500 ? { error, unbilled: true } : { error };
  }
}

// GET with the reads' retries: a 429, 529, 5xx or network error waits (retry-after, else BACKOFF_MS) and is tried again,
// up to 3 times. -> the exchange of a 2xx | { error } (a status and an error type, or 'network error').
async function readRetrying(url, headers, { fetch, sleep }) {
  for (let attempt = 0; ; attempt++) {
    const got = await exchange(fetch, url, { method: 'GET', headers, redirect: 'error' });
    const retry = !got || got.status === 429 || got.status === 529 || got.status >= 500;
    if (retry && attempt < BACKOFF_MS.length) {
      await sleep(got ? waitMs(got.res, attempt) : BACKOFF_MS[attempt]);
      continue;
    }
    if (!got) return { error: 'network error' };
    if (got.status >= 200 && got.status < 300) return got;
    return { error: httpError(got.status, got.doc) };
  }
}

// Creates a Message Batch of `requests` ([{ custom_id, params }]) -> { id } | { limit: true } | { unknown: true } | { error }.
// A 429 or 529 is retried with the waits of callMessages; nothing else is sent again. A 529 that outlasts the retries, a
// 5xx, a network error, a redirect or a 200 without a string id is unknown: the batch may exist, and only the Console
// can say. The batch requests follow no redirect: fetch would take the API key and the body to the other host.
export async function createBatch(requests, entry, { fetch = globalThis.fetch, home, sleep = realSleep } = {}) {
  const cred = credential(entry, home);
  if (cred.error) return { error: cred.error };
  const url = `${cred.base}/v1/messages/batches`;
  const init = { method: 'POST', headers: cred.headers, body: JSON.stringify({ requests }), redirect: 'error' };

  for (let attempt = 0; ; attempt++) {
    const got = await exchange(fetch, url, init);
    if (!got) return { unknown: true };
    const { status, doc } = got;
    if (status >= 200 && status < 300) return typeof doc?.id === 'string' ? { id: doc.id } : { unknown: true };
    if (isLimitReply(status, doc)) return { limit: true };
    if ((status === 429 || status === 529) && attempt < BACKOFF_MS.length) {
      await sleep(waitMs(got.res, attempt));
      continue;
    }
    if (status === 529 || status >= 500) return { unknown: true };
    return { error: httpError(status, doc) };
  }
}

// Reads a Message Batch by id -> { status, counts: { processing, succeeded, errored, canceled, expired } } | { error }.
// `status` is the reply's processing_status and `counts` its request_counts.
export async function getBatch(id, entry, { fetch = globalThis.fetch, home, sleep = realSleep } = {}) {
  const cred = credential(entry, home);
  if (cred.error) return { error: cred.error };
  const got = await readRetrying(`${cred.base}/v1/messages/batches/${encodeURIComponent(id)}`, cred.headers, { fetch, sleep });
  if (got.error) return { error: got.error };
  if (got.doc === undefined) return { error: `${got.status} non-JSON body` };
  const { processing_status: status, request_counts: counts } = got.doc ?? {};
  if (typeof status !== 'string' || typeof counts !== 'object' || counts === null) return { error: `${got.status} unexpected body` };
  const { processing, succeeded, errored, canceled, expired } = counts;
  return { status, counts: { processing, succeeded, errored, canceled, expired } };
}

// One line of the results file as the caller reads it: the custom_id, the outcome type, the message of a succeeded one,
// the error type of an errored one. An error reply's text is not kept.
function resultOf(row) {
  const outcome = row.result ?? {};
  const result = { id: row.custom_id, type: outcome.type };
  if (outcome.type === 'succeeded') result.message = outcome.message;
  if (outcome.type === 'errored') result.errorType = safeType(outcome.error?.error?.type);
  return result;
}

// Reads a Message Batch's results (JSON lines, in any order) -> { results: [{ id, type, message?, errorType? }] } | { error }.
// The results URL the reply names is not followed: the request goes to the URL built from the id.
export async function batchResults(id, entry, { fetch = globalThis.fetch, home, sleep = realSleep } = {}) {
  const cred = credential(entry, home);
  if (cred.error) return { error: cred.error };
  const got = await readRetrying(`${cred.base}/v1/messages/batches/${encodeURIComponent(id)}/results`, cred.headers, { fetch, sleep });
  if (got.error) return { error: got.error };
  const results = [];
  for (const line of got.text.split('\n')) {
    if (line.trim() === '') continue;
    let row;
    try { row = JSON.parse(line); } catch { return { error: `${got.status} non-JSON line` }; }
    if (row === null || typeof row !== 'object') return { error: `${got.status} non-JSON line` };
    results.push(resultOf(row));
  }
  return { results };
}
