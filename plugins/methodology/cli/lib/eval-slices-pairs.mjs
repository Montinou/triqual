// Pairs the arm results of the slice replay with their same-sample control results and decides the pairs that need no
// judge. `pairsOf` builds the Pair objects of the plan's Shared Contracts; `codeCheck` returns 'same' when both turns
// normalize to the same action (and, when neither turn calls a tool, say the same text), else null (the pair goes to
// the judge; the code check never says 'worse').
// Files: this module and test/eval-slices-pairs.test.mjs; it reads and writes nothing itself. node: built-ins only.
import { isDeepStrictEqual } from 'node:util';
import { normalizeAction, turnText } from './eval-slices-action.mjs';
import { unitKey } from './eval-slices-units.mjs';

// One pair per non-control result row whose `control` row of the same slice and sample exists and whose slice has a
// case (role and kind come from the case). `a` is the control row, `b` the arm (or control-b) row.
export const pairsOf = (results, cases) => {
  const caseById = new Map(cases.map((c) => [c.sliceId, c]));
  const controls = new Map(results.filter((r) => r.arm === 'control').map((r) => [unitKey(r), r]));
  const pairs = [];
  for (const b of results) {
    if (b.arm === 'control') continue;
    const a = controls.get(unitKey({ sliceId: b.sliceId, arm: 'control', sample: b.sample }));
    const c = caseById.get(b.sliceId);
    if (!a || !c) continue;
    pairs.push({ pairId: unitKey(b), sliceId: b.sliceId, role: c.role, kind: c.kind, arm: b.arm, sample: b.sample, a, b });
  }
  return pairs;
};

const hasToolUse = (turn) => Array.isArray(turn) && turn.some((b) => b?.type === 'tool_use');
const flatText = (turn) => turnText(turn).replace(/\s+/g, ' ').trim();

// 'same' when both turns normalize to the same { tool, target, verdict } for the pair's kind, else null. Two turns
// without a tool_use always normalize alike, so they are 'same' only when their text matches up to whitespace too.
export const codeCheck = (pair) => {
  if (!isDeepStrictEqual(normalizeAction(pair.a.action, pair.kind), normalizeAction(pair.b.action, pair.kind))) return null;
  if (!hasToolUse(pair.a.action) && !hasToolUse(pair.b.action) && flatText(pair.a.action) !== flatText(pair.b.action)) return null;
  return 'same';
};
