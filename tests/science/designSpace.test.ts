import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareDesignSpace } from '@/compute/designSpace';
import { designCohorts, measurement } from '@/lib/designCohort';
import type { Product } from '@/types';
import type { BayesResponse } from '@/workers/bayesWorker';
import type { MooResponse } from '@/workers/mooWorker';

const data = Array.from({ length: 12 }, (_, x) => ({ x, y: 10 + x * (10 - x), z: 2 + x }));
const payload = { data, features: ['x'], target: 'y', maximize: true, iterations: 500, seed: 'replay' };
const moo = { ...payload, targets: [{ name: 'y', maximize: true }, { name: 'z', maximize: false }] };
async function run<T>(input: object, multi = false) {
  vi.resetModules();
  const scope = { onmessage: (_event: MessageEvent) => {}, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  if (multi) await import('@/workers/mooWorker');
  else await import('@/workers/bayesWorker');
  scope.onmessage({ data: { type: multi ? 'RUN_MOO' : 'RUN_BAYES', payload: input } } as MessageEvent);
  return scope.postMessage.mock.calls.at(-1)![0] as T;
}
afterEach(() => vi.unstubAllGlobals());

describe('reproducible bounded design', () => {
  it.each([null, false, ' ', '', '3', NaN, Infinity])('does not coerce %s into an observation', value => {
    const invalid = { x: value, y: 99 } as { x: number; y: number };
    expect(prepareDesignSpace([...data, invalid], ['x'], ['y']).rows).toHaveLength(data.length);
  });
  it('refuses duplicate objectives, response leakage and degenerate design spaces', async () => {
    expect((await run<BayesResponse>({ ...payload, features: ['y'] })).error).toMatch(/disjoint/);
    expect((await run<MooResponse>({ ...moo, targets: [moo.targets[0], moo.targets[0]] }, true)).error).toMatch(/disjoint/);
    expect((await run<MooResponse>({ ...moo, features: ['x', 'z'] }, true)).error).toMatch(/disjoint/);
    expect(() => prepareDesignSpace(data, ['x', 'x'], ['y'])).toThrow(/disjoint/);
    expect(() => prepareDesignSpace(data.map(r => ({ ...r, y: 1 })), ['x'], ['y'])).toThrow(/variation/);
    expect(() => prepareDesignSpace([...data.slice(0, 2), ...data.slice(0, 2)], ['x'], ['y'])).toThrow(/distinct/);
    expect(() => prepareDesignSpace(Array(513).fill(data[0]), ['x'], ['y'])).toThrow(/512/);
  });
  it('keeps replicates together and calculates held-out mean baseline from training values only', () => {
    const rows = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }];
    const { checks: [check] } = prepareDesignSpace(rows, ['x'], ['y']);
    expect(check).toMatchObject({ designs: 3, observations: 4, folds: 3 });
    expect(check.baselineMae).toBeCloseTo((1.5 * 2 + 1 / 3 + 5 / 3) / 4, 12);
  });
  it('reports EI, SD and validation error in the response unit and diversifies proposals', async () => {
    const original = (await run<BayesResponse>(payload)).payload!;
    const scaled = (await run<BayesResponse>({ ...payload, data: data.map(r => ({ ...r, y: r.y * 100 })) })).payload!;
    expect(original.checks[0].mae).toBeLessThan(original.checks[0].baselineMae);
    expect(original.suggestions[0].ei).toBeGreaterThan(0);
    expect(scaled.checks[0].mae).toBeCloseTo(original.checks[0].mae * 100, 6);
    for (const [i, s] of original.suggestions.entries()) {
      expect(scaled.suggestions[i].params.x).toBe(s.params.x);
      expect(scaled.suggestions[i].std).toBeCloseTo(100 * s.std, 6);
      expect(scaled.suggestions[i].ei).toBeCloseTo(100 * s.ei, 6);
      for (const peer of original.suggestions.slice(i + 1)) expect(Math.abs(s.params.x - peer.params.x)).toBeGreaterThanOrEqual(0.33);
    }
  });
  it('uses physical bounds without stretching the training space and rejects extrapolation', async () => {
    const bounds = { x: { min: 2, max: 4 } };
    const fit = prepareDesignSpace(data, ['x'], ['y'], bounds);
    const point = new Float64Array(1);
    expect(fit.sample(() => 0.5, point)).toEqual({ x: 3 });
    expect(point[0]).toBeCloseTo(3 / 11);
    expect(() => prepareDesignSpace(data, ['x'], ['y'], { x: { min: -1, max: 2 } })).toThrow(/bounds/);
    const single = (await run<BayesResponse>({ ...payload, bounds, maximize: false })).payload!;
    const multi = (await run<MooResponse>({ ...moo, bounds }, true)).payload!;
    expect(multi.checks).toHaveLength(2);
    for (const proposal of [...single.suggestions, ...multi.paretoFront, ...multi.evaluatedCandidates]) {
      expect(proposal.params.x).toBeGreaterThanOrEqual(2);
      expect(proposal.params.x).toBeLessThanOrEqual(4);
    }
  });
  it('does not change the Pareto front when only the display sample size changes', async () => {
    const input = { ...moo, seed: undefined };
    const a = (await run<MooResponse>({ ...input, maxReturnedCandidates: 10 }, true)).payload!;
    const b = (await run<MooResponse>({ ...input, maxReturnedCandidates: 50 }, true)).payload!;
    expect(a.paretoFront).toEqual(b.paretoFront);
    expect(a.reproducibility.seed).toBe(b.reproducibility.seed);
  });
  it('converts compatible units and separates methods, temperatures and provenance', () => {
    const sample = (id: string, value: number, unit: string, temperature = 23, standard = 'ISO 178', sourceType = 'MEASURED') => ({
      id, properties: { 弯曲模量: { value, unit, temperature, standard } }, governance: { sourceType },
    }) as Product;
    const rows = [sample('A', 1, 'GPa'), sample('B', 1200, 'MPa'), sample('C', 1500, 'MPa', 70),
      sample('D', 1300, 'MPa', 23, 'other'), sample('E', 1400, 'MPa', 23, 'ISO 178', 'DEMO'), sample('F', 2, '')];
    const groups = designCohorts(rows, ['弯曲模量'], [], () => NaN);
    expect(groups).toHaveLength(4);
    expect(groups[0]).toMatchObject({ ids: ['A', 'B'], units: { 弯曲模量: 'MPa' }, ranges: { 弯曲模量: { min: 1000, max: 1200 } } });
    expect(measurement(rows[5], '弯曲模量')).toBeNull();
  });
});

it('tracks nested formula inputs when checking leakage and separating test conditions', async () => {
  const { overlapsResponse } = await import('@/lib/designCohort');
  const formulas = [
    { id: 'first', name: 'scaled', expression: "p['弯曲模量'] * 2", unit: 'MPa' },
    { id: 'second', name: 'nested', expression: "p['scaled'] + p['scaled']", unit: 'MPa' },
  ];
  expect(overlapsResponse(['formula_second'], ['Flexural Modulus'], formulas)).toBe(true);
  expect(overlapsResponse(['密度'], ['formula_second'], formulas)).toBe(false);
  const samples = [23, 70].map(temperature => ({
    id: String(temperature), properties: { 弯曲模量: { temperature, value: 1000, unit: 'MPa', standard: 'ISO 178' } },
  } as Product));
  expect(designCohorts(samples, ['formula_second'], formulas, () => 4000)).toHaveLength(2);
});
