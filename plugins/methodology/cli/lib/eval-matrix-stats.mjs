// The statistics of the matrix report: the bootstrap interval of a mean over the cases (the clusters of the pass rate).
// node: built-ins only.
import { mulberry32, quantile } from './eval-stats.mjs';

// The percentile bootstrap interval [lower, upper] of the mean of `values` at `level`, from `iters` resamples drawn with the
// seeded PRNG, so the same values and seed give the same interval. No values: null.
export function bootstrapMean(values, { iters = 10000, level = 0.95, seed = 1 } = {}) {
  const n = values.length;
  if (n === 0) return null;
  const rand = mulberry32(seed);
  const means = [];
  for (let i = 0; i < iters; i += 1) {
    let sum = 0;
    for (let j = 0; j < n; j += 1) sum += values[Math.floor(rand() * n)];
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return [quantile(means, tail), quantile(means, 1 - tail)];
}
