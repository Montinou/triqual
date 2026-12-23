// role-defaults.json is what `triqual roles` restores a role to, so it must say what the agent files ship with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// One `key: value` line of the frontmatter block.
const field = (text, key) => new RegExp(`^${key}: *(\\S+)`, 'm').exec(text.split(/^---\r?$/m)[1])?.[1];

test('role-defaults equals the shipped frontmatter', () => {
  const fromAgentFiles = Object.fromEntries(readdirSync(join(ROOT, 'agents')).filter((f) => f.endsWith('.md')).map((f) => {
    const text = readFileSync(join(ROOT, 'agents', f), 'utf8');
    return [f.slice(0, -3), { model: field(text, 'model'), effort: field(text, 'effort') }];
  }));
  assert.equal(Object.keys(fromAgentFiles).length, 10);
  const defaults = JSON.parse(readFileSync(join(ROOT, 'role-defaults.json'), 'utf8'));
  assert.deepEqual(defaults, fromAgentFiles);
});
