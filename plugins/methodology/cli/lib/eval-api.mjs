// The Messages API client of the evals: the credential-chain entries that can call the API directly, and one
// request with the retry and limit rules. A key or token is read from the entry when the call starts, goes only into
// the request headers, and never reaches a returned error: an error is the status and the error type, nothing else.
// An error that cannot have been billed (no request sent, or a 4xx answer) also carries `unbilled: true`.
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

// POSTs `request` to <ANTHROPIC_BASE_URL or https://api.anthropic.com>/v1/messages with the entry's credential.
// -> { response } | { limit: true } | { error, unbilled? }. A 429 or 400 whose message is a usage limit or a spent credit balance is
// a limit (the caller moves to the next entry, no wait). A 429, 529 or 5xx is retried up to 3 times, waiting retry-after
// seconds or 2, 8 and 30 seconds. Anything else that is not a 2xx, a network error or a body that is not JSON is an error.
export async function callMessages(request, entry, { fetch = globalThis.fetch, home, sleep = realSleep } = {}) {
  let env;
  try {
    env = childEnv(entry, {}, { home });
  } catch (err) {
    // AuthError messages name the entry and the field, never a value.
    return { error: err?.name === 'AuthError' ? err.message : `chain entry ${entry?.name}: credential unresolved`, unbilled: true };
  }
  const headers = { 'content-type': 'application/json', 'anthropic-version': API_VERSION };
  if (env.ANTHROPIC_API_KEY) headers['x-api-key'] = env.ANTHROPIC_API_KEY;
  else if (env.ANTHROPIC_AUTH_TOKEN) headers.authorization = `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`;
  else return { error: `chain entry ${entry.name}: no API key or auth token`, unbilled: true };
  const url = `${(env.ANTHROPIC_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '')}/v1/messages`;
  const body = JSON.stringify(request);

  for (let attempt = 0; ; attempt++) {
    let res;
    let doc;
    try {
      res = await fetch(url, { method: 'POST', headers, body });
      const text = await res.text();
      try { doc = JSON.parse(text); } catch { doc = undefined; }
    } catch {
      return { error: 'network error' };
    }
    const { status } = res;
    if (status >= 200 && status < 300) return doc === undefined ? { error: `${status} non-JSON body` } : { response: doc };
    const message = doc?.error?.message;
    if ((status === 429 || status === 400) && typeof message === 'string' && (limitText(message) || /credit balance/i.test(message))) {
      return { limit: true };
    }
    if ((status === 429 || status === 529 || status >= 500) && attempt < BACKOFF_MS.length) {
      await sleep(waitMs(res, attempt));
      continue;
    }
    const error = `${status} ${doc === undefined ? 'non-JSON body' : safeType(doc?.error?.type)}`;
    return status >= 400 && status < 500 ? { error, unbilled: true } : { error };
  }
}
