// The non-inferiority decision rule of the slice replay report. `decide` compares a cheaper arm with the baseline:
// `insufficient` below MIN_PAIRS graded pairs or when the judge is unusable (or the bound or noise floor is unknown),
// `non-inferior` when the upper bound of the corrected `worse` rate is at most the noise floor + MARGIN and the
// newDefect rate is at most that of control-b, else `inferior`. Pure: it reads and writes nothing and prints nothing.
// Reasons are counts and rates only. Files: this module only. node: built-ins only.

export const MIN_PAIRS = 40;
export const MARGIN = 0.10;

// pairs: graded pairs of the arm; upper: upper bound of the corrected `worse` rate (null when unknown); newDefect: the
// arm's newDefect rate; floor: noise floor, the `worse` rate of control-b (null when unknown); floorNewDefect: the
// newDefect rate of control-b; judgeUsable: the judge passed validation. -> { decision, reason }
export function decide({ pairs, upper, newDefect, floor, floorNewDefect, judgeUsable }) {
  if (!(pairs >= MIN_PAIRS)) return { decision: 'insufficient', reason: `pairs ${pairs} < ${MIN_PAIRS}` };
  if (!judgeUsable || upper === null || upper === undefined || floor === null || floor === undefined) {
    return { decision: 'insufficient', reason: 'judge unusable' };
  }
  if (!(upper <= floor + MARGIN)) return { decision: 'inferior', reason: `upper ${upper} > floor ${floor} + ${MARGIN}` };
  if (!(newDefect <= floorNewDefect)) return { decision: 'inferior', reason: `newDefect ${newDefect} > floor ${floorNewDefect}` };
  return { decision: 'non-inferior', reason: `upper ${upper} <= floor ${floor} + ${MARGIN}; newDefect ${newDefect} <= ${floorNewDefect}` };
}
