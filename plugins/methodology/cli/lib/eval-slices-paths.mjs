// Where the slice-replay data lives: every path under <evals>/slices (templates, cases, results, verdicts, gold labels, calibration,
// reports, state, arms files) and the slice-roles file. Pure: no I/O, so a test never reads the real env or home; callers create
// directories with ensureDir of lib/eval-paths.mjs (mode 0700). Files: this module. node: built-ins only.
import { join } from 'node:path';
import { brandDir } from './brand.mjs';
import { evalsDir } from './eval-paths.mjs';

// <evals>/slices and what lives in it, where <evals> is evalsDir(env, home).
export function slicesPaths(env, home) {
  const root = join(evalsDir(env, home), 'slices');
  return {
    root,
    templates: join(root, 'templates'),
    cases: join(root, 'cases'),
    results: join(root, 'results.jsonl'),
    verdicts: join(root, 'verdicts.jsonl'),
    gold: join(root, 'gold.jsonl'),
    calibration: join(root, 'calibration.jsonl'),
    reports: join(root, 'reports'),
    state: join(root, 'state.json'),
    arms: join(root, 'arms'),
  };
}

// TRIQUAL_SLICE_ROLES_FILE, else brandDir($XDG_CONFIG_HOME or home/.config)/slice-roles.json.
export function sliceRolesPath(env, home) {
  if (env.TRIQUAL_SLICE_ROLES_FILE) return env.TRIQUAL_SLICE_ROLES_FILE;
  return join(brandDir(env.XDG_CONFIG_HOME || join(home, '.config')), 'slice-roles.json');
}
