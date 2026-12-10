// Validates the slice judge against the owner's gold labels: the confusion counts of the judge verdicts of one prompt hash
// over the gold pairs, and the usability rule of lib/eval-validate.mjs (usability). Pure: no I/O; rows come from the caller.
// Files: lib/eval-slices-gold.mjs (gold.jsonl rows { pairId, label, at }, verdicts.jsonl rows of lib/eval-slices-judge.mjs).
// node: built-ins only.
import { usability } from './eval-validate.mjs';

const POSITIVE = new Set(['worse', 'new-defect']);

// Per gold pair (the last row per pairId wins): positive = label `worse` or `new-defect`. The prediction is the last judge row
// of the pair under `promptHash` (code rows carry no hash and never match): verdict `worse` -> positive, `not-worse` ->
// negative, `tie` or no row -> undecided, counted in no rate.
// -> { tp, fn, tn, fp, undecided, positives, negatives, tpr, tnr, tprCI, tnrCI, usable, reason }
export function validateJudge({ gold, verdicts, promptHash }) {
  const labels = new Map();
  for (const g of gold ?? []) if (typeof g?.pairId === 'string' && typeof g.label === 'string') labels.set(g.pairId, g.label);
  const predicted = new Map();
  for (const v of verdicts ?? []) {
    if (v?.decidedBy === 'judge' && typeof v.promptHash === 'string' && v.promptHash === promptHash && typeof v.pairId === 'string') predicted.set(v.pairId, v.verdict);
  }
  let tp = 0; let fn = 0; let tn = 0; let fp = 0; let undecided = 0;
  for (const [pairId, label] of labels) {
    const positive = POSITIVE.has(label);
    const verdict = predicted.get(pairId);
    if (verdict !== 'worse' && verdict !== 'not-worse') undecided += 1;
    else if (positive) { if (verdict === 'worse') tp += 1; else fn += 1; }
    else if (verdict === 'not-worse') tn += 1;
    else fp += 1;
  }
  return { tp, fn, tn, fp, undecided, ...usability({ tp, fn, tn, fp }) };
}
