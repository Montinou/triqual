// The replay case store of the model x effort matrix: one directory per case under <evals>/replay/cases/<id>, with case.json.
// A case that cannot be read is skipped, never a failure of the whole listing. node: built-ins only.
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// <evals>/replay/cases: where the cases of every role are kept.
export function casesDir(evals) {
  return join(evals, 'replay', 'cases');
}

// A complex-implementer dispatch is a tdd-implementer case: the two roles share one brief and one grading.
export function caseRole(role) {
  return role === 'complex-implementer' ? 'tdd-implementer' : role;
}

// The readable cases of the store, each as { ...case, dir }, sorted by id. With `role`, only the cases whose role is that role
// (after caseRole). A missing store lists nothing; a case.json that is unreadable or not an object is skipped.
export function loadCases(evals, { role } = {}) {
  const cases = casesDir(evals);
  let names;
  try {
    names = readdirSync(cases);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const dir = join(cases, name);
    let kase;
    try {
      kase = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
    } catch {
      continue;
    }
    if (!isObject(kase)) continue;
    if (role !== undefined && caseRole(kase.role) !== caseRole(role)) continue;
    out.push({ ...kase, dir });
  }
  return out.sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
}

// Writes dir/case.json through a temporary file that is renamed into place, so a reader never sees a half-written case. The
// file is mode 0600. The `dir` key that loadCases adds is not written.
export function writeCaseJson(dir, kase) {
  const { dir: _dir, ...doc } = kase;
  const file = join(dir, 'case.json');
  const tmp = join(dir, `.case.json.${process.pid}.tmp`);
  rmSync(tmp, { force: true });
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}
