// The arms file of a slice replay and the seeded stratified sample of slice cases. loadArms validates the file (an ArmsError names the
// arm and the field, never a value); armUnits lists the (arm, sample) units of a run; matchesControl tells whether a case was recorded
// at the control arm's model and effort; sampleSlices picks up to perKind cases of each kind with a seeded shuffle. Files: this module
// and test/eval-slices-sample.test.mjs. node: built-ins only.
import { readFileSync } from 'node:fs';
import { EFFORTS } from './role-eval.mjs';
import { mulberry32 } from './eval-stats.mjs';
import { bareModel } from './eval-slices-request.mjs';

export class ArmsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArmsError';
  }
}

const ARM_NAME = /^[a-z][a-z0-9-]{0,30}$/;
// A model id as the API takes it, a `[1m]` context suffix included (the original model of a case may carry one).
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}(\[1m\])?$/;
const RESERVED = 'control-b';

const fail = (path, why) => { throw new ArmsError(`arms: ${path} ${why}`); };

// Read and validate an arms file: { control: { model, effort }, <name>: { model, effort }, ... }.
export function loadArms(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new ArmsError('arms: the file cannot be read');
  }
  let arms;
  try {
    arms = JSON.parse(raw);
  } catch {
    throw new ArmsError('arms: the file is not valid JSON');
  }
  if (arms === null || typeof arms !== 'object' || Array.isArray(arms)) fail('arms', 'must be an object of arms');
  if (!Object.hasOwn(arms, 'control')) fail('control', 'is missing');
  for (const [name, arm] of Object.entries(arms)) {
    if (name === RESERVED) fail(name, 'is a reserved arm name');
    if (!ARM_NAME.test(name)) fail(name, 'is not a valid arm name');
    if (arm === null || typeof arm !== 'object' || Array.isArray(arm)) fail(name, 'must be an object');
    for (const key of Object.keys(arm)) if (key !== 'model' && key !== 'effort') fail(`${name}.${key}`, 'is not a known field');
    if (typeof arm.model !== 'string' || !MODEL_ID.test(arm.model)) fail(`${name}.model`, 'is not a model id');
    if (!EFFORTS.includes(arm.effort)) fail(`${name}.effort`, `is not one of ${EFFORTS.join(', ')}`);
  }
  return arms;
}

// The units of a run: control 1..k, control-b 1..k (control's settings), then every other arm 1..k.
export function armUnits(arms, k) {
  const { control } = arms;
  const settings = [
    ['control', control],
    [RESERVED, control],
    ...Object.entries(arms).filter(([name]) => name !== 'control'),
  ];
  const units = [];
  for (const [arm, { model, effort }] of settings) {
    for (let sample = 1; sample <= k; sample++) units.push({ arm, model, effort, sample });
  }
  return units;
}

// Whether the case was recorded at the control arm's model and effort; a trailing `[...]` suffix (`[1m]`) of either model is ignored,
// because the request sends the bare id.
export function matchesControl(sliceCase, arms) {
  const o = sliceCase?.original;
  return Boolean(o) && bareModel(o.model) === bareModel(arms.control.model) && o.effort === arms.control.effort;
}

// Up to perKind cases of each kind: a seeded Fisher-Yates shuffle of the cases sorted by sliceId, then the first perKind.
export function sampleSlices(cases, perKind, seed) {
  const sorted = [...cases].sort((a, b) => (a.sliceId < b.sliceId ? -1 : a.sliceId > b.sliceId ? 1 : 0));
  const byKind = new Map();
  for (const c of sorted) {
    if (!byKind.has(c.kind)) byKind.set(c.kind, []);
    byKind.get(c.kind).push(c);
  }
  const rand = mulberry32(seed);
  const picks = new Map();
  for (const [kind, list] of byKind) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    picks.set(kind, list.slice(0, perKind));
  }
  return picks;
}
