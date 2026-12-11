import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../cli/eval.mjs';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');

// A stream that keeps what is written to it.
function sink() {
  const s = { text: '', write(chunk) { s.text += chunk; return true; } };
  return s;
}

// Every .mjs file under dir, recursively.
function mjsFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...mjsFiles(p));
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

test('triqual eval replay is an unknown command', async () => {
  const stdout = sink();
  const stderr = sink();
  assert.equal(await main(['replay', '--help'], { stdout, stderr }), 2);
  assert.match(stderr.text, /unknown command/);
});

test('no .mjs file under cli or skills names an eval-replay- module', () => {
  for (const dir of ['cli', 'skills']) {
    for (const file of mjsFiles(join(PLUGIN, dir))) {
      assert.ok(!readFileSync(file, 'utf8').includes('eval-replay-'), `${file} names an eval-replay- module`);
    }
  }
});

test('triqual eval slices harvest still answers --help', async () => {
  const stdout = sink();
  const stderr = sink();
  assert.equal(await main(['slices', 'harvest', '--help'], { stdout, stderr }), 0);
});
