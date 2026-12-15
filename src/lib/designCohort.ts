import { tokenize } from './formula/expressionParser';
import type { FormulaConfig, Product } from '@/types';
import { canonicalizeCoreProperty, resolveCorePropertyKey } from './quantityRecord';
import { admittedPropertyValue } from './propertyAdmission';
import { stableStringify } from './experiments/identity';

export function measurement(product: Product, key: string) {
  const p = product.properties[key];
  const value = admittedPropertyValue(p, key);
  if (value === null || !p) return null;
  const raw = p.quantity?.raw;
  const canonical = p.quantity?.canonical ?? (resolveCorePropertyKey(key)
    ? canonicalizeCoreProperty(key, p).canonical : undefined);
  if (resolveCorePropertyKey(key) && !canonical) return null;
  const unit = (canonical?.unit ?? p.unit)?.trim();
  if (!unit) return null;
  return {
    value: canonical?.value ?? value,
    unit,
    method: p.method ?? raw?.method,
    standard: p.standard ?? raw?.standard,
    temperature: p.temperature ?? p.temp ?? raw?.temperature ?? raw?.temp,
    load: p.load ?? raw?.load,
    conditions: raw?.conditions,
  };
}

/** Resolve nested formula names to measured leaves before splitting designs. */
function leavesFor(key: string, formulas: FormulaConfig[]) {
  const root = formulas.find(f => 'formula_' + f.id === key);
  if (!root) return [key];
  const byName = new Map(formulas.map(f => [f.name, f]));
  const visited = new Set<string>();
  const leaves = new Set<string>();
  function collect(f: FormulaConfig) {
    if (visited.has(f.id)) return;
    visited.add(f.id);
    for (const token of tokenize(f.expression)) {
      if (token.type !== 'property') continue;
      const nested = byName.get(token.value);
      if (nested) collect(nested);
      else leaves.add(token.value);
    }
  }
  try { collect(root); } catch { return []; }
  return Array.from(leaves);
}

export function overlapsResponse(features: string[], targets: string[], formulas: FormulaConfig[]) {
  const id = (k: string) => resolveCorePropertyKey(k) ?? k;
  const inputs = new Set(features.flatMap(k => leavesFor(k, formulas)).map(id));
  return targets.some(k => leavesFor(k, formulas).some(leaf => inputs.has(id(leaf))));
}

export interface DesignCohort {
  signature: string;
  summary: string;
  conditions: Record<string, string>;
  source: string;
  units: Record<string, string>;
  rows: Record<string, number>[];
  ids: string[];
  ranges: Record<string, { min: number; max: number }>;
}

function describeContext(context: object): string {
  return Object.entries(context).flatMap(([key, value]) => {
    if (value === undefined || value === null) return [];
    if (typeof value === 'object') return [describeContext(value)];
    return [['unit', 'standard', 'method'].includes(key) ? String(value) : key + ' ' + String(value)];
  }).join(' · ');
}

export function designCohorts(
  data: Product[], keys: string[], formulas: FormulaConfig[],
  getVal: (product: Product, key: string) => number,
) {
  const groups = new Map<string, DesignCohort>();
  if (!keys.length || keys.includes('')) return [];
  const formulaUnits = new Map(formulas.map(f => ['formula_' + f.id, f.unit?.trim()]));
  const formulaInputs = new Map(keys.filter(k => formulaUnits.has(k)).map(k => [k, leavesFor(k, formulas)]));
  for (const product of data) {
    const row: Record<string, number> = Object.create(null);
    const metadata: Record<string, object> = Object.create(null);
    const units: Record<string, string> = Object.create(null);
    for (const key of keys) {
      const item = formulaUnits.has(key)
        ? { value: getVal(product, key), unit: formulaUnits.get(key) }
        : measurement(product, key);
      if (!item || !item.unit || !Number.isFinite(item.value)) break;
      const { value, ...context } = item;
      const leaves = formulaInputs.get(key);
      if (leaves) {
        const dependencies: Record<string, object> = Object.create(null);
        for (const leaf of leaves) {
          const m = measurement(product, leaf);
          if (!m) break;
          const { value: _value, ...declaration } = m;
          dependencies[leaf] = declaration;
        }
        if (!leaves.length || Object.keys(dependencies).length !== leaves.length) break;
        metadata[key] = { ...context, dependencies };
      } else metadata[key] = context;
      units[key] = item.unit;
      row[key] = value;
    }
    if (Object.keys(row).length !== keys.length) continue;
    const source = product.governance?.sourceType ?? 'UNKNOWN';
    const signature = stableStringify({ source, metadata });
    let group = groups.get(signature);
    if (!group) {
      const conditions = Object.fromEntries(Object.entries(metadata).map(([k, context]) => [k, describeContext(context)]));
      const summary = [...new Set(Object.values(conditions))].join(' / ');
      group = { signature, summary, conditions, source, units, rows: [], ids: [], ranges: Object.create(null) };
      groups.set(signature, group);
    }
    group.ids.push(product.id);
    group.rows.push(row);
    for (const key of keys) {
      const previous = group.ranges[key];
      group.ranges[key] = { min: Math.min(row[key], previous?.min ?? Infinity), max: Math.max(row[key], previous?.max ?? -Infinity) };
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.rows.length - a.rows.length);
}
