import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('role-evals/', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const available = spawnSync(python, ['-V']).status === 0;
function run(...args) {
  const proc = spawnSync(python, ['-B', ...args], { cwd, encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr + proc.stdout);
  return proc.stdout;
}

test('role eval inventory is in sync and the historical matrix is complete', {skip: !available}, () => {
  assert.match(run('catalog.py', 'check'), /77 measured exercises/);
});

test('public packets keep answer keys out of the participant workspace', {skip: !available}, () => {
  for (const name of ['read-alpha', 'fix-shares', 'phase-frontier', 'spec-scheduler', 'hold-fanout', 'planner-lanes-disjoint']) {
    const packet = JSON.parse(run('catalog.py', 'input', name));
    assert.ok(packet.prompt && packet.role && packet.files);
    assert.ok(!('gold' in packet) && !('hidden_test.py' in packet.files));
  }
  const revised = JSON.parse(run('catalog.py', 'input', 'hold-fanout', '--variant', 'clear'));
  assert.match(revised.prompt, /safety-reviewer gate starting/);
});

test('offline controls detect wrong calls, bad patches, omitted trials and double counting', {skip: !available}, () => {
  run('-m', 'unittest', 'test_catalog', 'test_spec', 'test_hold', 'test_phase', 'test_fix');
});
