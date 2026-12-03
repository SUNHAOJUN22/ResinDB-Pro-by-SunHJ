import { describe, expect, it } from 'vitest';
import { materialEngine } from '@/lib/materialScience';

describe('descriptive statistics across finite measurement scales', () => {
  // Adjusted sample moments for [1, 2, 3, 5, 8], independently evaluated
  // from the rational central moments (Decimal, 80-digit precision).
  const skewness = 0.9266785330582892;
  const kurtosis = 0.12987012987012986;

  it.each([1, 1e-100, 1e100, 1e-200, 1e200, 1e-300, 1e300])(
    'preserves dimensionless distribution moments at scale %s', scale => {
      const result = materialEngine.calculateDistributionMoments([1, 2, 3, 5, 8].map(value => value * scale));
      expect(result).not.toBeNull();
      expect(result!.skewness).toBeCloseTo(skewness, 12);
      expect(result!.kurtosis).toBeCloseTo(kurtosis, 12);
      expect(result!.count).toBe(5);
    },
  );

  it.each([1, 1e-100, 1e100, 1e-200, 1e200, 1e-300, 1e300])(
    'preserves sample-standardized outlier decisions at scale %s', scale => {
      expect(materialEngine.findOutliers([1, 1, 1, 1, 9].map(value => value * scale), 1.5))
        .toEqual([9 * scale]);
    },
  );

  it('retains a finite mean when the unreduced sum would overflow', () => {
    const result = materialEngine.getStats([Number.MAX_VALUE, Number.MAX_VALUE]);
    expect(result!.mean).toBe(Number.MAX_VALUE);
    expect(result!.stdDev).toBe(0);
    expect(result!.median).toBe(Number.MAX_VALUE);
  });

  it('retains representable population spread and interpolated quantiles across opposite extremes', () => {
    const maximum = Number.MAX_VALUE;
    const result = materialEngine.getStats([-maximum, maximum]);
    expect(result!.mean).toBe(0);
    expect(result!.median).toBe(0);
    expect(result!.q1 / maximum).toBeCloseTo(-0.5, 15);
    expect(result!.q3 / maximum).toBeCloseTo(0.5, 15);
    expect(result!.stdDev).toBe(maximum);
    // The actual range is unrepresentable; do not clamp it to a finite value.
    expect(result!.range).toBe(Number.POSITIVE_INFINITY);
  });

  it('does not collapse a representable tiny population spread', () => {
    const result = materialEngine.getStats([-1e-200, 1e-200]);
    expect(result!.mean).toBe(0);
    expect(result!.stdDev / 1e-200).toBeCloseTo(1, 15);
  });

  it('rounds a subnormal population spread after centering in scaled coordinates', () => {
    const result = materialEngine.getStats([0, Number.MIN_VALUE]);
    expect(result!.mean).toBe(0);
    expect(result!.stdDev).toBe(0);
    expect(result!.median).toBe(0);
  });

  it.each([
    [-Number.MIN_VALUE, 0, -0],
    [Number.MIN_VALUE, 2 * Number.MIN_VALUE, 2 * Number.MIN_VALUE],
  ])('rounds the complete subnormal midpoint for [%s, %s]', (left, right, midpoint) => {
    expect(materialEngine.getStats([left, right])!.median).toBe(midpoint);
  });

  it('rounds subnormal quartiles once, including ties with an odd endpoint', () => {
    const result = materialEngine.getStats([Number.MIN_VALUE, 3 * Number.MIN_VALUE]);
    expect(result!.q1).toBe(2 * Number.MIN_VALUE);
    expect(result!.median).toBe(2 * Number.MIN_VALUE);
    expect(result!.q3).toBe(2 * Number.MIN_VALUE);
  });

  it('preserves a small spread around a large offset', () => {
    const origin = 2 ** 500;
    const step = 2 ** 448;
    const result = materialEngine.getStats([origin, origin + step, origin + 2 * step]);
    expect(result!.mean).toBe(origin + step);
    expect(result!.stdDev / step).toBeCloseTo(Math.sqrt(2 / 3), 15);
  });

  it('recognizes a constant near the largest finite value', () => {
    expect(materialEngine.calculateDistributionMoments(Array(4).fill(Number.MAX_VALUE)))
      .toEqual({ skewness: 0, kurtosis: 0, count: 4 });
  });

  it('retains the finite-value filtering and insufficient-observation contracts', () => {
    expect(materialEngine.getStats([Number.NaN, Number.POSITIVE_INFINITY])).toBeNull();
    expect(materialEngine.calculateDistributionMoments([1, Number.NaN, 2])).toBeNull();
    expect(materialEngine.findOutliers([1, 1, Number.POSITIVE_INFINITY], 0)).toEqual([]);
  });
});
