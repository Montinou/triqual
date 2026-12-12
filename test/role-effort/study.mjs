// Offline comparison of a frozen, anonymized sample. No credentials or model calls.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { codexAgentToml, parseRole } from '../../plugins/methodology/cli/lib/agents.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
export const cases = JSON.parse(read('cases.json'));
const columns = 'suite,exercise,run,model,effort,ms,input,read,write1h,output,thinking,failure,audit';
const numeric = ['run', 'ms', 'input', 'read', 'write1h', 'output', 'thinking'];
const outcomes = new Set(['pass', 'shared', 'closing', 'behavioral_red_then_green', 'untouched']);
const review = 'final-adversarial-reviewer';
const selected = { astra: { review: 'high', other: 'medium' }, opus: { review: 'low', other: 'medium' } };

export function inputFor(key) {
  assert.ok(Object.hasOwn(cases, key), 'unknown exercise');
  const task = cases[key];
  const role = parseRole(read('../../plugins/roles/agents/' + task.role + '.md'));
  const profile = codexAgentToml(role, { rolesVersion: '0.12.0', xhigh: true, readOnly: false });
  const instructions = JSON.parse(profile.match(/^developer_instructions = (.+)$/m)[1]);
  return { ...task, instructions };
}

// All figures are standard list-price equivalents in USD. Reasoning is a subset of output.
// No Astra cache writes or five-minute Claude writes were observed in this snapshot.
export function price({ model, input, read, write1h, output }) {
  if (model === 'astra' && write1h === 0) return (80 * input + 4 * read + 400 * output) / 1e7;
  if (model === 'opus') return (40 * input + 2 * read + 80 * write1h + 200 * output) / 1e7;
  throw new Error('Unsupported model or write bucket');
}

export function validate(rows) {
  const remaining = new Set();
  for (const [exercise, { role }] of Object.entries(cases)) {
    const levels = role === review
      ? { astra: ['high', 'xhigh', 'max'], opus: ['low', 'high'] }
      : { astra: ['medium', 'high', 'xhigh'], opus: ['medium', 'high'] };
    for (const [model, efforts] of Object.entries(levels)) {
      for (const effort of efforts) {
        const key = [exercise, model, effort].join('/');
        for (const run of [1, 2, 3]) remaining.add('primary/' + key + '/' + run);
        if (role === 'planner') remaining.add('native/' + key + '/1');
      }
    }
  }
  for (const r of rows) {
    assert.equal(Object.keys(r).join(','), columns);
    assert.ok(remaining.delete([r.suite, r.exercise, r.model, r.effort, r.run].join('/')), 'unknown or duplicate trial');
    assert.ok(numeric.every(k => Number.isSafeInteger(r[k]) && r[k] >= 0));
    assert.ok(r.ms > 0 && r.thinking <= r.output);
    assert.ok(outcomes.has(r.failure) && outcomes.has(r.audit));
    assert.ok(Number.isFinite(price(r)));
  }
  assert.equal(remaining.size, 0, 'incomplete trial matrix');
}

export function loadStudy() {
  const [header, ...lines] = read('trials.csv').trimEnd().split(/\r?\n/);
  assert.equal(header, columns);
  const fields = header.split(',');
  const rows = lines.map(line => {
    const values = line.split(',');
    assert.equal(values.length, fields.length);
    return Object.fromEntries(fields.map((name, i) => {
      if (!numeric.includes(name)) return [name, values[i]];
      assert.match(values[i], /^\d+$/);
      return [name, Number(values[i])];
    }));
  });
  validate(rows);
  return rows;
}

export function summarize(rows, scope) {
  assert.ok(['primary', 'native', 'selected', 'all'].includes(scope));
  const groups = {};
  for (const r of rows) {
    if (scope === 'selected') {
      const kind = cases[r.exercise].role === review ? 'review' : 'other';
      if (r.suite !== 'primary' || selected[r.model][kind] !== r.effort) continue;
    } else if (scope !== 'all' && scope !== r.suite) continue;
    const group = groups[r.model] ??= { runs: 0, original: 0, audited: 0, input: 0, read: 0, write1h: 0, output: 0, thinking: 0, ms: 0 };
    group.runs++;
    if (r.failure === 'pass') group.original++;
    if (r.audit === 'pass') group.audited++;
    for (const k of numeric) if (k !== 'run') group[k] += r[k];
  }
  for (const [model, g] of Object.entries(groups)) {
    g.usd = price({ ...g, model });
    g.usdPerRun = Number((g.usd / g.runs).toFixed(4));
  }
  return groups;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const key = process.argv[2];
  if (key) console.log(JSON.stringify(inputFor(key), null, 2));
  else {
    const rows = loadStudy();
    for (const scope of ['selected', 'primary', 'native', 'all']) {
      console.log(scope);
      console.table(summarize(rows, scope));
    }
  }
}
