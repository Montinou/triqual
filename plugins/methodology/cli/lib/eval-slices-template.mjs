// Request templates of the slice replay: the system prompt and tool list a role's dispatch sends, captured once per
// Claude Code version, redacted, and stored for the replay to reuse. Files: <evals>/slices/templates/<ccVersion>/<role>.json
// (mode 0600, directories 0700, replaced atomically). A template is { v: 1, ccVersion, role, system, tools, capturedAt };
// `system` is the recorded value as sent (string or text-block array), `tools` the recorded array. Every string in them
// (values and object keys) passes redactSecrets before it is stored or returned. Exports: parseClaudeVersion, templateFile,
// buildTemplate, writeTemplate, readTemplate. No exit codes (a library). node: built-ins only.
import { chmodSync, closeSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redactSecrets } from './eval-judge.mjs';
import { ensureDir } from './eval-paths.mjs';
import { writeAtomic } from './fsx.mjs';
import { ROLE_NAME } from './role-eval.mjs';

const VERSION = /^\d+\.\d+\.\d+$/;
const FIRST_VERSION = /\d+\.\d+\.\d+/;

// The first x.y.z of the output of `claude --version`, or null.
export function parseClaudeVersion(stdout) {
  const m = FIRST_VERSION.exec(typeof stdout === 'string' ? stdout : '');
  return m ? m[0] : null;
}

// <evals>/slices/templates/<ccVersion>/<role>.json. Throws for a version or role that is not a plain name, so no
// caller can build a path that leaves the templates directory.
export function templateFile(evals, ccVersion, role) {
  if (typeof ccVersion !== 'string' || !VERSION.test(ccVersion)) throw new Error('template: invalid ccVersion');
  if (typeof role !== 'string' || !ROLE_NAME.test(role)) throw new Error('template: invalid role');
  return join(evals, 'slices', 'templates', ccVersion, role + '.json');
}

// A deep copy of `value` in which every string (and every object key) is the .text of redactSecrets.
const redactDeep = (value) => {
  if (typeof value === 'string') return redactSecrets(value).text;
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[redactSecrets(k).text] = redactDeep(v);
    return out;
  }
  return value;
};

// The contract object; `now` is a clock function returning a Date.
export function buildTemplate({ ccVersion, role, system, tools, now }) {
  return { v: 1, ccVersion, role, system: redactDeep(system), tools: redactDeep(tools), capturedAt: now().toISOString() };
}

// Creates the directories (0700), makes sure the file exists with mode 0600, then replaces it atomically.
export function writeTemplate(file, template) {
  ensureDir(dirname(file));
  closeSync(openSync(file, 'a', 0o600)); // creates it 0600; writeAtomic keeps the mode of an existing file
  chmodSync(file, 0o600);
  writeAtomic(file, JSON.stringify(template) + '\n');
}

// The stored template, or null when the file is missing, unparsable or not of the contract shape.
export function readTemplate(evals, ccVersion, role) {
  const file = templateFile(evals, ccVersion, role);
  let t;
  try { t = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (t === null || typeof t !== 'object' || t.v !== 1) return null;
  if (typeof t.ccVersion !== 'string' || typeof t.role !== 'string' || typeof t.capturedAt !== 'string') return null;
  if (typeof t.system !== 'string' && !Array.isArray(t.system)) return null;
  if (!Array.isArray(t.tools)) return null;
  return t;
}
