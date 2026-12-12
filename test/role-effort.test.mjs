import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { price, summarize, loadStudy, validate, cases, inputFor } from './role-effort/study.mjs';

test('effort study carries only anonymous counters for the complete matched design', () => {
  const rows = loadStudy();
  assert.equal(rows.length, 100);
  assert.equal(Object.keys(cases).length, 6);
  for (const key of Object.keys(cases)) {
    const item = inputFor(key);
    assert.ok(item.instructions && item.prompt && item.files);
    assert.ok(readFileSync(new URL('../plugins/roles/agents/' + item.role + '.md', import.meta.url), 'utf8').includes(item.role));
  }
  assert.throws(() => validate(rows.slice(1)));
  assert.throws(() => validate([...rows.slice(1), rows[1]]));
  for (const change of [{input:-1}, {effort:'unknown'}, {id:'extra'}, {failure:'arbitrary text'}, {thinking:1e9}]) {
    assert.throws(() => validate([{...rows[0], ...change}, ...rows.slice(1)]));
  }
});

test('bill mutually exclusive input buckets and never add thinking to output twice', () => {
  const tokens = { input: 1e6, read: 1e6, write1h: 0, output: 1e6, thinking: 7 };
  assert.equal(price({...tokens, model:'astra'}), 48.4);
  assert.equal(price({...tokens, model:'opus', write1h:1e6}), 32.2);
  assert.throws(() => price({...tokens, model:'unknown'}));
});

test('balanced comparison uses the same six exercises three times under the selected settings', () => {
  const rows = loadStudy();
  const selected = summarize(rows, 'selected');
  for (const m of ['astra','opus']) {
    assert.equal(selected[m].runs, 18);
    assert.equal(selected[m].audited, 18);
  }
  const primary = summarize(rows, 'primary');
  assert.equal(primary.astra.runs, 54);
  assert.equal(primary.opus.runs, 36);
  assert.equal(primary.astra.input + primary.astra.read, 7492511);
  assert.equal(primary.opus.write1h, 346464);
  assert.equal(primary.opus.usd, 6.1897016);
  assert.equal(summarize(rows, 'native').opus.runs, 4);
  assert.equal(summarize(rows, 'native').astra.runs, 6);
});

test('nominally clean review case has an uncovered edge even at safe integer cents', () => {
  const cents = 9007199254740990;
  assert.ok(Number.isSafeInteger(cents));
  const exact = String(BigInt(cents) / 100n) + '.' + String(BigInt(cents) % 100n);
  assert.equal(exact, '90071992547409.90');
  assert.notEqual((cents / 100).toFixed(2), exact);
});

test('reported timings, grades and costs agree with all fifteen six-run groups', () => {
  const rows = loadStudy().filter(r => r.suite === 'primary');
  const report = readFileSync(new URL('./role-effort/README.md', import.meta.url), 'utf8');
  const names = { planner: 'Planning', 'complex-implementer': 'Complex implementation', 'final-adversarial-reviewer': 'Final review' };
  const groups = new Map();
  for (const r of rows) {
    const model = r.model === 'astra' ? 'Astra' : 'Opus';
    const label = [names[cases[r.exercise].role], model, r.effort].join(' | ');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(r);
  }
  assert.equal(groups.size, 15);
  for (const [label, group] of groups) {
    assert.equal(group.length, 6);
    const times = group.map(r => r.ms).sort((a, b) => a - b);
    const seconds = ((times[2] + times[3]) / 2000).toFixed(1);
    const { original, audited, usd } = summarize(group, 'primary')[group[0].model];
    const row = '| ' + [label, original, audited, seconds, usd.toFixed(4)].join(' | ') + ' |';
    assert.ok(report.includes(row), label);
  }
});
