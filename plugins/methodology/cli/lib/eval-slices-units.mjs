// Bounded concurrent unit runner for the slice replay. `runUnits` runs groups of units with at most `concurrency`
// attempts in flight, and stops starting units once the spent usd reaches the budget (units already in flight finish
// and are recorded, so the total exceeds the budget by at most the cost of those units) or once an attempt throws
// ChainExhausted (every credential entry hit a limit) or SpendStop (the spend guard refused a paid call). The first
// unit of a group finishes before the group's other units start, so those read its prompt cache. `unitKey` names a
// unit in results.jsonl. Files: this module only; it reads and writes nothing itself (attempt, price and onDone are
// injected). It prints nothing.
// node: built-ins only.
import { ChainExhausted, SpendStop } from './eval-auth.mjs';

export const unitKey = ({ sliceId, arm, sample }) => `${sliceId}|${arm}|${sample}`;

// units: array of groups (arrays of units). attempt(unit) -> { response } | { error }; price(unit, response) -> usd;
// onDone(unit, response, usd) is awaited before the unit counts as done. Resolves { done, spent, stopped, errors }
// with stopped null | 'budget' | 'limit' | 'spend', the last with `spend`, the SpendStop. Any other error thrown by attempt or
// by onDone stops new starts, waits for the units in flight, and is then rethrown: a failing record must not be hidden as a count.
// The budget stop fails closed: a budget that is not a finite number or a concurrency that is not an integer >= 1
// throws before any unit starts, and a cost that is not a finite number >= 0 stops the run like any other throw (the
// unit is not recorded, since its cost is unknown), so a bad price can never switch the budget check off.
// A unit that throws ChainExhausted or SpendStop counts in neither `done` nor `errors`; `stopped` explains the gap.
export async function runUnits({ units, attempt, price, budget, concurrency, onDone }) {
  if (typeof budget !== 'number' || !Number.isFinite(budget)) throw new TypeError('runUnits: budget must be a finite number');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new TypeError('runUnits: concurrency must be an integer >= 1');
  const queue = [];
  const rests = new Map();
  for (const group of units) {
    if (group.length === 0) continue;
    queue.push(group[0]);
    rests.set(group[0], group.slice(1));
  }
  const inflight = new Set();
  const out = { done: 0, spent: 0, stopped: null, errors: 0 };
  let fatal = null;

  async function runOne(unit) {
    try {
      const result = await attempt(unit);
      if (!result || result.error !== undefined) {
        out.errors++;
      } else {
        const usd = price(unit, result.response);
        if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
          throw new TypeError('runUnits: price must return a finite cost >= 0');
        }
        out.spent += usd;
        await onDone(unit, result.response, usd);
        out.done++;
      }
    } catch (err) {
      if (err instanceof ChainExhausted) out.stopped = out.stopped || 'limit';
      else if (err instanceof SpendStop) {
        out.stopped = out.stopped || 'spend';
        out.spend ??= err;
      }
      else if (!fatal) fatal = err;
    } finally {
      queue.unshift(...(rests.get(unit) || []));
    }
  }

  while (true) {
    while (!out.stopped && !fatal && queue.length > 0 && inflight.size < concurrency) {
      if (out.spent >= budget) {
        out.stopped = 'budget';
        break;
      }
      const p = runOne(queue.shift()).then(() => inflight.delete(p));
      inflight.add(p);
    }
    if (inflight.size === 0) break;
    await Promise.race(inflight);
  }
  if (fatal) throw fatal;
  return out;
}
