import { resolveCorePropertyKey, verifyCoreQuantityRecord } from '@/lib/quantityRecord';
import { admittedPropertyValue } from '@/lib/propertyAdmission';
import type { DataGovernanceMetadata, Product, PropertyValue, QuantityRecord, RawQuantity } from '@/types/index';
import { sha256Text, stableStringify } from './identity';
import type { ExperimentObservation, ExperimentProjection } from './types';

const PROPERTY_NAMES = {
  density: '密度',
  mfr: '熔体质量流动速率',
  tensileYield: '拉伸屈服应力',
  flexuralModulus: '弯曲模量',
  izodImpact: '悬臂梁缺口冲击强度',
  charpyImpact: '简支梁缺口冲击强度',
} as const;

interface EligibleObservation {
  observation: ExperimentObservation;
  propertyName: string;
  property: PropertyValue;
  conditions: Record<string, unknown>;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** Condition declarations are not converted, inferred, or pooled across units. */
function groupingConditions(raw: RawQuantity): Record<string, unknown> {
  const declared = raw.conditions ?? {};
  if (typeof declared !== 'object' || Array.isArray(declared)) throw new Error('INVALID_CONDITIONS');
  const temperatureDeclarations = [raw.temperature, raw.temp, declared.temperature, declared.temp].filter(value => value !== undefined);
  const loadDeclarations = [raw.load, declared.load].filter(value => value !== undefined);
  for (const declarations of [temperatureDeclarations, loadDeclarations]) {
    if (new Set(declarations.map(stableStringify)).size > 1) throw new Error('CONFLICTING_CONDITIONS');
  }
  const extra = Object.fromEntries(Object.entries(declared).filter(([key]) => !['temperature', 'temp', 'load'].includes(key)));
  return {
    ...(temperatureDeclarations.length ? { temperature: temperatureDeclarations[0] } : {}),
    ...(loadDeclarations.length ? { load: loadDeclarations[0] } : {}),
    ...extra,
  };
}

function observationProvenance(observation: ExperimentObservation): string[] {
  return uniqueSorted([
    ...observation.quantity.provenanceRefs,
    ...observation.governance.provenanceRefs,
    `experiment-observation:${observation.id}`,
    `experiment-source-type:${observation.id}:${observation.governance.sourceType}`,
    `source-file:${observation.source.fileName}`,
    `sha256:${observation.source.sha256}#row=${observation.source.rowNumber}`,
  ]);
}

function propertyFromObservation(observation: ExperimentObservation, verified: QuantityRecord): PropertyValue {
  const raw = verified.raw;
  const provenanceRefs = observationProvenance(observation);
  const quantity = structuredClone({ ...verified, provenanceRefs });
  return {
    value: raw.value as string | number,
    ...(raw.unit !== undefined ? { unit: raw.unit } : {}),
    ...(raw.method !== undefined ? { method: raw.method } : {}),
    ...(raw.standard !== undefined ? { standard: raw.standard } : {}),
    ...(raw.temperature !== undefined ? { temperature: raw.temperature } : {}),
    ...(raw.temp !== undefined ? { temp: String(raw.temp) } : {}),
    ...(raw.load !== undefined ? { load: raw.load } : {}),
    ...(raw.referenceId !== undefined ? { referenceId: raw.referenceId } : {}),
    ...(raw.sourceUrl !== undefined ? { sourceUrl: raw.sourceUrl } : {}),
    ...(observation.instrumentId ? { instrument: observation.instrumentId } : {}),
    sampleId: observation.sampleId,
    batchId: observation.batchId,
    annotation: stableStringify({
      runId: observation.runId,
      replicate: observation.replicate,
      measurementId: observation.measurementId,
      measuredAt: observation.measuredAt,
      observationId: observation.id,
      source: observation.source,
    }),
    provenanceRefs,
    quantity,
  };
}

function projectedGovernance(rows: readonly EligibleObservation[]): DataGovernanceMetadata {
  const sources = uniqueSorted(rows.map(row => row.observation.governance.sourceType));
  const sourceType: DataGovernanceMetadata['sourceType'] = sources.length === 1
    ? rows[0].observation.governance.sourceType
    : sources.some(source => source === 'SYNTHETIC' || source === 'DEMO') ? 'SYNTHETIC' : 'UNKNOWN';
  const levels = { PUBLIC: 0, INTERNAL: 1, UNKNOWN: 2, RESTRICTED: 3 } as const;
  const confidentiality = rows.map(row => row.observation.governance.confidentiality)
    .sort((left, right) => levels[right] - levels[left])[0];
  return {
    sourceType,
    recordStatus: sourceType === 'SYNTHETIC' ? 'SYNTHETIC' : sourceType === 'DEMO' ? 'DEMO' : 'NOT_FOR_RELEASE',
    confidentiality,
    license: uniqueSorted(rows.map(row => row.observation.governance.license || 'UNKNOWN')).join(' | '),
    provenanceRefs: uniqueSorted(rows.flatMap(row => row.property.provenanceRefs ?? [])),
  };
}

function conditionLabel(conditions: Record<string, unknown>): string {
  if (!Object.keys(conditions).length) return '';
  const label = stableStringify(conditions);
  return ` · ${label.length > 120 ? `${label.slice(0, 117)}…` : label}`;
}

/**
 * Create separate analysis records for each run, replicate and condition set.
 * The original observation store stays authoritative and is never aggregated.
 */
export async function projectExperimentObservations(observations: ExperimentObservation[]): Promise<ExperimentProjection> {
  const excluded = new Set<string>();
  const issues: string[] = [];
  const byId = new Map<string, ExperimentObservation>();
  const conflictingIds = new Set<string>();
  for (const observation of observations) {
    const previous = byId.get(observation.id);
    if (previous && (previous.contentHash !== observation.contentHash || stableStringify(previous) !== stableStringify(observation))) {
      conflictingIds.add(observation.id);
      excluded.add(observation.id);
      issues.push(`OBSERVATION_IDENTITY_CONFLICT: ${observation.id}`);
    } else if (!previous) byId.set(observation.id, observation);
  }

  const groups = new Map<string, EligibleObservation[]>();
  for (const observation of byId.values()) {
    if (conflictingIds.has(observation.id)) continue;
    const coreKey = resolveCorePropertyKey(observation.property);
    if (coreKey === null || observation.quantity.status !== 'VALID') {
      excluded.add(observation.id);
      issues.push(`OBSERVATION_NOT_ELIGIBLE: ${observation.id} (${coreKey === null ? 'UNSUPPORTED_PROPERTY_CONTRACT' : observation.quantity.status})`);
      continue;
    }
    const quantity = verifyCoreQuantityRecord(observation.property, observation.quantity);
    if (quantity.status !== 'VALID' || !quantity.canonical
      || (typeof quantity.raw.value !== 'string' && typeof quantity.raw.value !== 'number')
      || (quantity.raw.sampleId !== undefined && quantity.raw.sampleId !== observation.sampleId)
      || (quantity.raw.batchId !== undefined && quantity.raw.batchId !== observation.batchId)) {
      excluded.add(observation.id);
      issues.push(`OBSERVATION_VERIFICATION_FAILED: ${observation.id}`);
      continue;
    }
    try {
      const conditions = groupingConditions(quantity.raw);
      const propertyName = PROPERTY_NAMES[coreKey];
      const property = propertyFromObservation(observation, quantity);
      if (admittedPropertyValue(property, propertyName) === null) throw new Error('PROPERTY_DECLARATION_MISMATCH');
      const key = stableStringify({
        batchId: observation.batchId, sampleId: observation.sampleId,
        runId: observation.runId, replicate: observation.replicate, conditions,
      });
      const group = groups.get(key) ?? [];
      group.push({ observation, propertyName, property, conditions });
      groups.set(key, group);
    } catch (error) {
      excluded.add(observation.id);
      issues.push(`OBSERVATION_VERIFICATION_FAILED: ${observation.id} (${error instanceof Error ? error.message : 'INVALID_METADATA'})`);
    }
  }

  const candidates: Array<{ identity: string; product: Omit<Product, 'id'> }> = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const [key, unsorted] of [...groups].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
    const rows = [...unsorted].sort((left, right) => left.observation.id < right.observation.id ? -1 : left.observation.id > right.observation.id ? 1 : 0);
    const propertyKeys = rows.map(row => row.propertyName);
    const grades = uniqueSorted(rows.map(row => row.observation.gradeName ?? '').filter(Boolean));
    if (new Set(propertyKeys).size !== propertyKeys.length || grades.length > 1) {
      for (const row of rows) excluded.add(row.observation.id);
      issues.push(`${grades.length > 1 ? 'CONFLICTING_SAMPLE_LABELS' : 'AMBIGUOUS_REPEATED_PROPERTY'}: ${key}`);
      continue;
    }
    const first = rows[0].observation;
    const governance = projectedGovernance(rows);
    const identity = stableStringify({
      projectionVersion: 1,
      group: key,
      observations: rows.map(row => ({ id: row.observation.id, contentHash: row.observation.contentHash })),
    });
    const gradePrefix = grades[0] && grades[0] !== first.sampleId ? `${grades[0]} · ` : '';
    candidates.push({ identity, product: {
      gradeName: `${gradePrefix}${first.sampleId} · ${first.batchId}/${first.runId} · r${first.replicate}${conditionLabel(rows[0].conditions)}`,
      manufacturer: '未声明机构 / Undeclared organization',
      manufacturerId: 'm-experiment-ingestion',
      categoryIds: ['root_plastic'],
      properties: Object.fromEntries(rows.map(row => [row.propertyName, row.property])),
      createdAt: today,
      updatedAt: today,
      isExperimental: true,
      tags: ['experiment-ingestion', `batch:${first.batchId}`, `sample:${first.sampleId}`, `run:${first.runId}`, `replicate:${first.replicate}`, `source:${governance.sourceType}`],
      governance,
    } });
  }

  const products: Product[] = [];
  // Bound concurrent digest work when projecting a large imported dataset.
  for (let offset = 0; offset < candidates.length; offset += 64) {
    products.push(...await Promise.all(candidates.slice(offset, offset + 64).map(async candidate => ({
      ...candidate.product, id: `ht:${await sha256Text(candidate.identity)}`,
    }))));
  }
  return { products, excludedObservationIds: [...excluded].sort(), issues: uniqueSorted(issues) };
}

function comparableProduct(product: Product): string {
  // Storage adapters set these dates on persistence; they are not measurement edits.
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...payload } = product;
  return stableStringify(payload);
}

/** Existing projections can be reused, but an edited projection is never overwritten. */
export function selectNewExperimentProducts(products: Product[], existing: Product[]): Product[] {
  const known = new Map<string, Product>();
  for (const product of existing) {
    if (known.has(product.id)) throw new Error(`EXPERIMENT_EXISTING_IDENTITY_AMBIGUOUS: ${product.id}`);
    known.set(product.id, product);
  }
  const selected = new Map<string, Product>();
  for (const product of products) {
    if (!product.id.startsWith('ht:') || !product.isExperimental || !product.tags?.includes('experiment-ingestion')) {
      throw new Error(`EXPERIMENT_PROJECTION_IDENTITY_INVALID: ${product.id}`);
    }
    const previous = known.get(product.id) ?? selected.get(product.id);
    if (previous) {
      if (comparableProduct(previous) !== comparableProduct(product)) throw new Error(`EXPERIMENT_PROJECTION_EDIT_CONFLICT: ${product.id}`);
    } else selected.set(product.id, product);
  }
  return [...selected.values()];
}
