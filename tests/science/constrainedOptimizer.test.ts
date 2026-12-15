import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BayesResponse } from '@/workers/bayesWorker';
import type { MooResponse } from '@/workers/mooWorker';

const controls = { iterations: 500, seed: 'replay' };
const blends = Array.from({ length: 11 }, (_, i) => ({
  PP: 90 - 3 * i, SEBS: 10 + 3 * i, y: 300 - (i - 7) ** 2, z: 500 - i * 20,
}));
const blend = { data: blends, features: ['PP', 'SEBS'], total: 100 };
const line = Array.from({ length: 11 }, (_, x) => ({ x, y: x }));
const workers = ['bayes', 'moo'] as const;
type WorkerKind = typeof workers[number];

async function run(kind: WorkerKind, input: object) {
  vi.resetModules();
  const scope = { onmessage: (_event: MessageEvent) => {}, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  if (kind === 'bayes') await import('@/workers/bayesWorker');
  else await import('@/workers/mooWorker');
  const objective = kind === 'bayes'
    ? { target: 'y', maximize: true }
    : { targets: [{ name: 'y', maximize: true }, { name: 'z', maximize: false }] };
  scope.onmessage({ data: {
    type: kind === 'bayes' ? 'RUN_BAYES' : 'RUN_MOO',
    payload: { ...controls, ...objective, ...input },
  } } as MessageEvent);
  return scope.postMessage.mock.calls.at(-1)![0] as BayesResponse | MooResponse;
}

async function proposals(kind: WorkerKind, input: object) {
  const result = await run(kind, input);
  expect(result.type, result.error).toBe(kind === 'bayes' ? 'BAYES_RESULT' : 'MOO_RESULT');
  const output = result.payload!;
  if ('suggestions' in output) {
    expect(output.suggestions.length).toBeGreaterThan(0);
    return output.suggestions;
  }
  expect(output.paretoFront.length).toBeGreaterThan(0);
  expect(output.evaluatedCandidates.length).toBeGreaterThan(0);
  return [...output.paretoFront, ...output.evaluatedCandidates];
}

async function optimize(data: typeof line, min: number, max: number, maximize: boolean) {
  const result = await run('bayes', { data, features: ['x'], bounds: { x: { min, max } }, maximize });
  expect(result.type, result.error).toBe('BAYES_RESULT');
  const output = (result as BayesResponse).payload!;
  expect(output.checks[0].observations).toBe(data.length);
  expect(output.suggestions.length).toBeGreaterThan(1);
  return output.suggestions;
}

afterEach(() => vi.unstubAllGlobals());

describe.each(workers)('%s fixed-total designs', kind => {
  it('keeps every PP/SEBS suggestion, front and display sample on the bounded mixture line', async () => {
    const bounds = { PP: { min: 65, max: 85 }, SEBS: { min: 22, max: 28 } };
    const results = await proposals(kind, { ...blend, bounds });
    for (const { params } of results) {
      expect(params.PP + params.SEBS).toBeCloseTo(100, 10);
      expect(params.PP).toBeGreaterThanOrEqual(72 - 1e-10);
      expect(params.PP).toBeLessThanOrEqual(78 + 1e-10);
    }
  });

  it('honors fractional totals and all three component bounds', async () => {
    const data = blends.map(({ PP, SEBS, y, z }, i) => ({
      PP: (PP - i % 3 - 1) / 100, SEBS: SEBS / 100, additive: (i % 3 + 1) / 100, y, z,
    }));
    const bounds = { PP: { min: 0.65, max: 0.85 }, SEBS: { min: 0.19, max: 0.31 }, additive: { min: 0.012, max: 0.026 } };
    const results = await proposals(kind, { data, features: Object.keys(bounds), total: 1, bounds });
    for (const { params } of results) {
      expect(params.PP + params.SEBS + params.additive).toBeCloseTo(1, 10);
      for (const [key, range] of Object.entries(bounds)) {
        expect(params[key]).toBeGreaterThanOrEqual(range.min - 1e-10);
        expect(params[key]).toBeLessThanOrEqual(range.max + 1e-10);
      }
    }
  });

  it('rejects one inconsistent training mixture instead of silently dropping it', async () => {
    const data = blends.map((row, i) => i === 5 ? { ...row, PP: row.PP + 1 } : row);
    expect((await run(kind, { ...blend, data })).type).toBe('ERROR');
  });

  it.each([
    { PP: { min: 60, max: 65 }, SEBS: { min: 10, max: 20 } },
    { PP: { min: 80, max: 90 }, SEBS: { min: 30, max: 40 } },
  ])('rejects individually valid bounds that jointly exclude the total', async bounds => {
    expect((await run(kind, { ...blend, bounds })).type).toBe('ERROR');
  });

  it.each([0, -1, NaN, Infinity])('rejects an invalid explicit total %s', async total => {
    expect((await run(kind, { ...blend, total })).type).toBe('ERROR');
  });
});

describe.each([true, false])('bounded Bayesian acquisition, maximize=%s', maximize => {
  it('uses only feasible observations as the incumbent but keeps all rows in the fit', async () => {
    const [min, max] = maximize ? [0, 2] : [8, 10];
    const incumbent = maximize ? max : min;
    const [best] = await optimize(line, min, max, maximize);
    expect(Math.abs(best.params.x - incumbent)).toBeLessThan(0.05);
    expect(best.ei).toBeGreaterThan(0);
    // Integrate the positive improvement against a standard normal independently of the worker CDF.
    let integral = 0;
    const delta = (maximize ? 1 : -1) * (best.mean - incumbent);
    for (let k = -10000; k < 10000; k++) {
      const z = (k + 0.5) / 1000;
      integral += Math.max(0, delta + best.std * z) * Math.exp(-0.5 * z * z);
    }
    expect(best.ei).toBeCloseTo(integral / (1000 * Math.sqrt(2 * Math.PI)), 6);
  });

  it('ranks by the requested mean direction when no observation is feasible', async () => {
    const results = await optimize(line, 0.25, 0.75, maximize);
    expect(Math.abs(results[0].params.x - (maximize ? 0.75 : 0.25))).toBeLessThan(0.025);
    const means = results.map(s => s.mean);
    expect(means).toEqual([...means].sort((a, b) => maximize ? b - a : a - b));
  });

  it('breaks an all-zero EI tie by mean after a sharp isolated observation', async () => {
    const data = Array.from({ length: 21 }, (_, x) => ({ x, y: (x === 10 ? 100 : 0) * (maximize ? 1 : -1) }));
    const results = await optimize(data, 0, 20, maximize);
    expect(results.every(s => s.ei === 0)).toBe(true);
    const means = results.map(s => s.mean);
    expect(new Set(means).size).toBeGreaterThan(1);
    expect(means).toEqual([...means].sort((a, b) => maximize ? b - a : a - b));
  });
});
