import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skill = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'auditing-performance');
const SKILL = readFileSync(join(skill, 'SKILL.md'), 'utf8');
const CALIBRATION = readFileSync(join(skill, 'references', 'calibration.md'), 'utf8');

test('the audit skill checks role model and effort with slice replay', () => {
  assert.ok(SKILL.includes('triqual eval slices round'));
  assert.ok(SKILL.includes('review serve --slices'));
});

test('no mention of the retired whole-task replay or its gaps remains', () => {
  for (const [name, text] of [['SKILL.md', SKILL], ['references/calibration.md', CALIBRATION]]) {
    for (const gone of ['triqual eval replay', 'Fixer: no replay', 'Safety gate model and effort: not replayed']) {
      assert.ok(!text.includes(gone), `${name} still contains ${gone}`);
    }
  }
});

test('both files say what round does with PRs and when an audit may run it', () => {
  for (const [name, text] of [['SKILL.md', SKILL], ['references/calibration.md', CALIBRATION]]) {
    const flat = text.replace(/\s+/g, ' ');
    assert.ok(flat.includes('never merges'), `${name} must say round never merges`);
    assert.ok(flat.includes('only when the owner asked for effort PRs'), `${name} must say when round may run`);
    assert.ok(flat.includes('draft effort PR citing the report file'), `${name} must say round opens the draft PR`);
    assert.ok(flat.includes('opens no PRs when it runs the steps alone'), `${name} must say the steps alone open no PRs`);
  }
});
