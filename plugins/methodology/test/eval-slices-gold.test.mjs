import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateJudge } from '../cli/lib/eval-slices-gold.mjs';
import { usability } from '../cli/lib/eval-validate.mjs';

const H = 'hash-a';
const gold = (n, label, prefix = label) => Array.from({ length: n }, (_, i) => ({ pairId: `${prefix}${i}|treat|1`, label, at: 'x' }));
const verdictRows = (rows, verdict, promptHash = H) => rows.map((g) => ({ pairId: g.pairId, decidedBy: 'judge', verdict, newDefect: false, promptHash, model: 'm', usd: 0, at: 'x' }));

test('15 positives judged worse and 15 negatives judged not-worse are usable', () => {
  const pos = gold(15, 'worse');
  const neg = gold(15, 'not-worse');
  const r = validateJudge({ gold: [...pos, ...neg], verdicts: [...verdictRows(pos, 'worse'), ...verdictRows(neg, 'not-worse')], promptHash: H });
  assert.equal(r.usable, true);
  assert.equal(r.reason, null);
  assert.equal(r.tp, 15);
  assert.equal(r.tn, 15);
  assert.equal(r.fn + r.fp + r.undecided, 0);
  assert.ok(r.tprCI[0] >= 0.7);
  assert.ok(r.tnrCI[0] >= 0.7);
});

test('14 positives are unusable with the count as the reason', () => {
  const pos = gold(14, 'worse');
  const neg = gold(15, 'not-worse');
  const r = validateJudge({ gold: [...pos, ...neg], verdicts: [...verdictRows(pos, 'worse'), ...verdictRows(neg, 'not-worse')], promptHash: H });
  assert.equal(r.usable, false);
  assert.equal(r.positives, 14);
  assert.match(r.reason, /positives 14 < 15/);
});

test('a gold pair judged only under another hash is undecided', () => {
  const pos = gold(1, 'worse');
  const r = validateJudge({ gold: pos, verdicts: verdictRows(pos, 'worse', 'hash-b'), promptHash: H });
  assert.equal(r.undecided, 1);
  assert.equal(r.tp + r.fn, 0);
});

test('new-defect counts as a positive; tie and a code row are undecided', () => {
  const nd = gold(1, 'new-defect');
  const tie = gold(1, 'worse', 'tie');
  const code = gold(1, 'not-worse', 'code');
  const verdicts = [
    ...verdictRows(nd, 'worse'),
    ...verdictRows(tie, 'tie'),
    { pairId: code[0].pairId, decidedBy: 'code', verdict: 'not-worse', newDefect: false, promptHash: null, model: null, usd: 0, at: 'x' },
  ];
  const r = validateJudge({ gold: [...nd, ...tie, ...code], verdicts, promptHash: H });
  assert.equal(r.tp, 1);
  assert.equal(r.undecided, 2);
  assert.equal(r.positives, 1);
  assert.equal(r.negatives, 0);
});

test('the last gold row per pair wins, and a wrong prediction is a miss', () => {
  const g = [
    { pairId: 'p|a|1', label: 'worse', at: '1' },
    { pairId: 'p|a|1', label: 'not-worse', at: '2' },
    { pairId: 'q|a|1', label: 'worse', at: '1' },
  ];
  const verdicts = [...verdictRows([g[0]], 'worse'), ...verdictRows([g[2]], 'not-worse')];
  const r = validateJudge({ gold: g, verdicts, promptHash: H });
  assert.deepEqual([r.tp, r.fn, r.tn, r.fp], [0, 1, 0, 1]);
});

test('usability is the rule validateCategory applies', () => {
  const r = usability({ tp: 15, fn: 0, tn: 14, fp: 0 });
  assert.equal(r.usable, false);
  assert.equal(r.negatives, 14);
  assert.match(r.reason, /negatives 14 < 15/);
  assert.equal(r.tpr, 1);
});
