import { createGaussianProcessScratch, factorizeGaussianProcessRbf, predictGaussianProcessRbf, solveGaussianProcessAlpha } from './gaussianProcess';

export type SearchBounds = Record<string, { min: number; max: number }>;
export interface ModelCheck {
  name: string;
  mae: number;
  baselineMae: number;
  folds: number;
  designs: number;
  observations: number;
}
export const MAX_GP_ROWS = 512;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);

export function scaleResponse(values: number[], trainingFold = false) {
  const scale = values.reduce((m, y) => Math.max(m, Math.abs(y)), 0) || 1;
  const scaled = values.map(y => y / scale);
  const center = scaled.reduce((a, b) => a + b, 0) / scaled.length;
  const spread = Math.hypot(...scaled.map(y => y - center)) / Math.sqrt(values.length);
  const mean = center * scale;
  const standardDeviation = spread * scale;
  if (values.every(y => y === values[0]) || !(standardDeviation > 0)) {
    if (!trainingFold) throw new Error('Target has no resolvable variation.');
    return { mean: values[0], standardDeviation: 0, normalized: values.map(() => 0) };
  }
  return { mean, standardDeviation, normalized: scaled.map(y => (y - center) / spread) };
}

function axesFor(inputs: number[][]) {
  return inputs[0].map((_, d) => {
    const column = inputs.map(x => x[d]);
    const low = column.reduce((a, b) => Math.min(a, b));
    const high = column.reduce((a, b) => Math.max(a, b));
    if (!Number.isFinite(high - low)) throw new Error('Input span is too large. Rescale the data.');
    return { low, high, span: high - low };
  });
}

/** Replicates of one design stay in one fold. Refit both scalers on each training fold. */
function checkModels(inputs: number[][], outputs: number[][], targets: string[], groups: number[], designs: number): ModelCheck[] {
  const folds = Math.min(5, designs);
  const checks = targets.map(name => ({ name, folds, designs, observations: inputs.length, mae: 0, baselineMae: 0 }));
  for (let fold = 0; fold < folds; fold++) {
    const test = groups.map(group => group % folds === fold);
    const trainX = inputs.filter((_, i) => !test[i]);
    const axes = axesFor(trainX);
    const scale = (x: number[]) => x.map((v, d) => axes[d].span ? (v - axes[d].low) / axes[d].span : 0);
    const fit = factorizeGaussianProcessRbf(trainX.map(scale), { lengthScale: Math.sqrt(axes.length) * 0.5, noise: 1e-4 });
    const scratch = createGaussianProcessScratch(trainX.length);
    outputs.forEach((ys, j) => {
      const model = scaleResponse(ys.filter((_, i) => !test[i]), true);
      const alpha = solveGaussianProcessAlpha(fit, model.normalized, scratch.forward);
      inputs.forEach((x, i) => {
        if (!test[i]) return;
        const prediction = predictGaussianProcessRbf(fit, alpha, scale(x), scratch);
        const y = prediction.mean * model.standardDeviation + model.mean;
        checks[j].mae += Math.abs(y - ys[i]) / inputs.length;
        checks[j].baselineMae += Math.abs(model.mean - ys[i]) / inputs.length;
      });
    });
  }
  if (checks.some(c => !Number.isFinite(c.mae) || !Number.isFinite(c.baselineMae))) throw new Error('Validation error overflow. Rescale the targets.');
  return checks;
}

export function prepareDesignSpace(
  data: Record<string, number>[], features: string[], targets: string[], bounds: SearchBounds = {}, total?: number,
) {
  const keys = [...features, ...targets];
  if (!features.length || !targets.length || keys.some(k => typeof k !== 'string' || !k.trim() || reserved.has(k)))
    throw new Error('Select valid features and targets.');
  if (new Set(keys).size !== keys.length) throw new Error('Features and targets must be unique and disjoint.');
  if (Object.keys(bounds).some(k => !features.includes(k))) throw new Error('Unknown design bound.');
  const rows = data.filter(row => row && keys.every(k => Object.hasOwn(row, k) && Number.isFinite(row[k])));
  if (rows.length > MAX_GP_ROWS) throw new Error(`Filter to at most ${MAX_GP_ROWS} complete rows before exact GP fitting.`);
  const inputs = rows.map(row => features.map(k => row[k]));
  const ids = new Map<string, number>();
  const groups = inputs.map(x => {
    const key = JSON.stringify(x);
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  });
  if (ids.size < 3) throw new Error('At least 3 distinct complete designs are required.');
  const axes = axesFor(inputs);
  const ranges = axes.map(({ low, high, span }, i) => {
    const name = features[i];
    if (span === 0) throw new Error(`Constant feature: ${name}`);
    const { min, max } = Object.hasOwn(bounds, name) ? bounds[name] : { min: low, max: high };
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || min < low || max > high)
      throw new Error(`Select increasing bounds inside the observed range: ${name}`);
    return { min, max };
  });
  const lower = new Float64Array(features.length + 1);
  const upper = new Float64Array(features.length + 1);
  if (total !== undefined) {
    if (!Number.isFinite(total) || total <= 0 || features.length < 2 || axes.some(a => a.low < 0))
      throw new Error('A positive mixture total and at least two non-negative components are required.');
    if (inputs.some(row => Math.abs(row.reduce((a, b) => a + b, 0) - total) > 1e-9 * total))
      throw new Error('Training compositions must match the mixture total.');
    for (let d = features.length - 1; d >= 0; d--) {
      lower[d] = lower[d + 1] + ranges[d].min;
      upper[d] = upper[d + 1] + ranges[d].max;
    }
    if (!Number.isFinite(upper[0]) || !(lower[0] < total && total < upper[0]))
      throw new Error('The mixture total requires an open feasible range inside the bounds.');
  }
  const feasible = inputs.map(row => row.every((value, d) => value >= ranges[d].min && value <= ranges[d].max));
  const normalizedInputs = inputs.map(row => row.map((v, d) => (v - axes[d].low) / axes[d].span));
  const outputs = targets.map(name => rows.map(r => r[name]));
  const responses = outputs.map(values => scaleResponse(values));
  const checks = checkModels(inputs, outputs, targets, groups, ids.size);
  // Generate in the requested physical interval, then apply the original training transform.
  function sample(next: () => number, point: Float64Array) {
    const params: Record<string, number> = {};
    let remaining = total;
    for (let d = 0; d < axes.length; d++) {
      const { min, max } = ranges[d];
      // Keep enough mass for every remaining lower bound and no more than their upper bounds.
      const low = remaining === undefined ? min : Math.max(min, remaining - upper[d + 1]);
      const high = remaining === undefined ? max : Math.min(max, remaining - lower[d + 1]);
      const value = Math.min(max, Math.max(min, low + (high - low) * next()));
      if (remaining !== undefined) remaining -= value;
      point[d] = (value - axes[d].low) / axes[d].span;
      params[features[d]] = value;
    }
    if (total !== undefined && remaining !== undefined && Math.abs(remaining) > total * 1e-9)
      throw new Error('Cannot represent a composition inside the requested bounds.');
    return params;
  }
  return { rows, inputs, normalizedInputs, outputs, responses, checks, sample, ranges, feasible };
}

export function finitePrediction(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Prediction overflow. Rescale the targets.');
  return value;
}
