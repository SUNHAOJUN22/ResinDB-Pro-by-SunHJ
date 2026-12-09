// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { canonicalizeCoreProperty } from '@/lib/quantityRecord';
import { admittedPropertyValue, refreshProperties } from '@/lib/propertyAdmission';
import { projectExperimentObservations, selectNewExperimentProducts } from '@/lib/experiments/projection';
import { sha256Text, stableStringify } from '@/lib/experiments/identity';
import type { ExperimentObservation } from '@/lib/experiments/types';
import type { RawQuantity } from '@/types/index';

function observation(id: string, property = 'density', raw: Partial<RawQuantity> = {}, changes: Partial<ExperimentObservation> = {}): ExperimentObservation {
  const declaration: RawQuantity = { value: '900', unit: 'kg/m³', sampleId: 'S1', batchId: 'B1', temperature: '23 °C', ...raw };
  return {
    id, identityKey: `identity:${id}`, contentHash: `content:${id}`,
    batchId: 'B1', sampleId: 'S1', runId: 'R1', replicate: 1,
    property, sourceProperty: property, measurementId: id,
    gradeName: 'Synthetic PP fixture', instrumentId: 'SYNTHETIC-DEVICE',
    measuredAt: '2026-01-01T12:00:00Z',
    quantity: canonicalizeCoreProperty(property, declaration, ['synthetic regression fixture']),
    rawRow: { ...declaration },
    source: { fileId: 'synthetic-source', fileName: 'synthetic.csv', sha256: 'a'.repeat(64), rowNumber: 2 },
    governance: { sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL', license: 'UNKNOWN', provenanceRefs: ['synthetic regression fixture'] },
    ...changes,
  };
}

function modulus(id = 'modulus-1', raw: Partial<RawQuantity> = {}, changes: Partial<ExperimentObservation> = {}): ExperimentObservation {
  return observation(id, 'flexuralModulus', { value: '1.00', unit: 'GPa', method: 'ISO 178', ...raw }, changes);
}

describe('experiment analysis projection', () => {
  it('combines compatible properties while preserving raw values, units, conditions and source rows', async () => {
    const input = [observation('density-1'), modulus()];
    const result = await projectExperimentObservations(input);
    expect(result.excludedObservationIds).toEqual([]);
    expect(result.products).toHaveLength(1);
    const product = result.products[0];
    expect(product.id).toMatch(/^ht:[0-9a-f]{64}$/);
    expect(product.gradeName).toContain('S1');
    expect(product.gradeName).toContain('B1/R1');
    expect(product.gradeName).toContain('r1');
    expect(product.gradeName).toContain('23 °C');
    expect(product.properties['密度']).toMatchObject({
      value: '900', unit: 'kg/m³', sampleId: 'S1', batchId: 'B1', temperature: '23 °C',
      instrument: 'SYNTHETIC-DEVICE',
      quantity: { raw: { value: '900', unit: 'kg/m³' }, canonical: { value: 0.9, unit: 'g/cm³' }, status: 'VALID' },
    });
    expect(product.properties['弯曲模量']).toMatchObject({ value: '1.00', unit: 'GPa', method: 'ISO 178' });
    expect(admittedPropertyValue(product.properties['密度'], '密度')).toBe(0.9);
    expect(admittedPropertyValue(product.properties['弯曲模量'], '弯曲模量')).toBe(1000);
    expect(product.properties['密度'].provenanceRefs).toContain(`sha256:${'a'.repeat(64)}#row=2`);
    expect(JSON.parse(product.properties['密度'].annotation!)).toMatchObject({ observationId: 'density-1', runId: 'R1', replicate: 1, measuredAt: '2026-01-01T12:00:00Z' });
    expect(product.governance).toMatchObject({ sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL' });
    expect(refreshProperties(product.properties)).toEqual(product.properties);
  });

  it('keeps independent replicates even when values and grade names are identical', async () => {
    const result = await projectExperimentObservations([
      observation('r1'), observation('r2', 'density', {}, { replicate: 2 }),
    ]);
    expect(result.products).toHaveLength(2);
    expect(new Set(result.products.map(product => product.id)).size).toBe(2);
    expect(result.products.map(product => product.gradeName).join(' ')).toContain('r2');
  });

  it('keeps batches, samples and runs distinct', async () => {
    const result = await projectExperimentObservations([
      observation('base'),
      observation('batch', 'density', { batchId: 'B2' }, { batchId: 'B2' }),
      observation('sample', 'density', { sampleId: 'S2' }, { sampleId: 'S2' }),
      observation('run', 'density', {}, { runId: 'R2' }),
    ]);
    expect(result.products).toHaveLength(4);
  });

  it('does not combine temperatures, loads or additional condition sets', async () => {
    const result = await projectExperimentObservations([
      observation('base'),
      modulus('warm', { temperature: '70 °C' }),
      modulus('loaded', { load: '5 kg' }),
      modulus('annealed', { conditions: { annealing: '120 °C / 30 min' } }),
    ]);
    expect(result.products).toHaveLength(4);
    expect(result.products.every(product => Object.keys(product.properties).length === 1)).toBe(true);
  });

  it('orders condition keys without equating differing scalar declarations', async () => {
    const equal = await projectExperimentObservations([
      observation('density', 'density', { conditions: { cooling: '5 K/min', treatment: 'A' } }),
      modulus('modulus', { conditions: { treatment: 'A', cooling: '5 K/min' } }),
    ]);
    expect(equal.products).toHaveLength(1);
    const strict = await projectExperimentObservations([
      observation('number', 'density', { temperature: 23 }),
      modulus('string', { temperature: '23' }),
    ]);
    expect(strict.products).toHaveLength(2);
  });

  it('rejects conflicting top-level and nested conditions', async () => {
    const result = await projectExperimentObservations([observation('conflict', 'density', { conditions: { temperature: '70 °C' } })]);
    expect(result.products).toEqual([]);
    expect(result.excludedObservationIds).toEqual(['conflict']);
    expect(result.issues.join(' ')).toContain('CONFLICTING_CONDITIONS');
  });

  it('excludes UNKNOWN, INVALID and unsupported observations without reviving raw values', async () => {
    const invalid = observation('invalid');
    invalid.quantity.status = 'INVALID';
    const unsupported = observation('unknown-property', 'unregistered_property');
    unsupported.quantity.status = 'VALID';
    unsupported.quantity.canonical = { value: 1, unit: '1', dimension: 'dimensionless' };
    const result = await projectExperimentObservations([
      invalid,
      observation('missing-unit', 'density', { unit: undefined }),
      observation('missing-mfr-conditions', 'mfr', { value: '5', unit: 'g/10min', temperature: undefined }),
      unsupported,
    ]);
    expect(result.products).toEqual([]);
    expect(result.excludedObservationIds).toHaveLength(4);
  });

  it('rechecks a forged VALID quantity and raw measurement identity', async () => {
    const forged = observation('forged');
    forged.quantity.canonical!.value = 90;
    const missingMethod = modulus('missing-method', { method: undefined });
    missingMethod.quantity.status = 'VALID';
    missingMethod.quantity.canonical = { value: 1000, unit: 'MPa', dimension: 'pressure' };
    const mismatch = observation('wrong-sample', 'density', { sampleId: 'DIFFERENT-SAMPLE' });
    const result = await projectExperimentObservations([forged, missingMethod, mismatch]);
    expect(result.products).toEqual([]);
    expect(result.excludedObservationIds).toHaveLength(3);
  });

  it('does not average or overwrite repeated properties within one condition group', async () => {
    const result = await projectExperimentObservations([
      observation('d1'), observation('d2', 'density', { value: '950' }), modulus(),
    ]);
    expect(result.products).toEqual([]);
    expect(result.excludedObservationIds).toEqual(['d1', 'd2', 'modulus-1']);
    expect(result.issues.join(' ')).toContain('AMBIGUOUS_REPEATED_PROPERTY');
  });

  it('treats a repeated identical observation as one record and rejects conflicting IDs', async () => {
    const row = observation('same');
    expect((await projectExperimentObservations([row, structuredClone(row)])).products).toHaveLength(1);
    const altered = observation('same', 'density', { value: '950' }, { contentHash: 'changed' });
    const conflict = await projectExperimentObservations([row, altered]);
    expect(conflict.products).toEqual([]);
    expect(conflict.excludedObservationIds).toEqual(['same']);
    expect(conflict.issues.join(' ')).toContain('OBSERVATION_IDENTITY_CONFLICT');
  });

  it('rejects inconsistent source grade labels instead of choosing one arbitrarily', async () => {
    const result = await projectExperimentObservations([observation('density'), modulus('modulus', {}, { gradeName: 'Another material' })]);
    expect(result.products).toEqual([]);
    expect(result.issues.join(' ')).toContain('CONFLICTING_SAMPLE_LABELS');
  });

  it('propagates the strictest confidentiality and keeps mixed synthetic data synthetic', async () => {
    const measured = modulus();
    measured.governance = { sourceType: 'MEASURED', recordStatus: 'MEASURED', confidentiality: 'RESTRICTED', license: 'Private lab', provenanceRefs: ['measured declaration'] };
    const result = await projectExperimentObservations([observation('synthetic'), measured]);
    expect(result.products[0].governance).toMatchObject({
      sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'RESTRICTED', license: 'Private lab | UNKNOWN',
    });
    expect(result.products[0].governance?.provenanceRefs).toContain('measured declaration');
    expect(result.products[0].governance?.lastVerifiedAt).toBeUndefined();
  });

  it('does not label mixed imported and measured declarations as verified measured data', async () => {
    const a = observation('imported');
    a.governance.sourceType = 'IMPORTED';
    const b = modulus('measured');
    b.governance.sourceType = 'MEASURED';
    const result = await projectExperimentObservations([a, b]);
    expect(result.products[0].governance).toMatchObject({ sourceType: 'UNKNOWN', recordStatus: 'NOT_FOR_RELEASE' });
  });

  it('uses stable IDs independent of observation order and skips identical persisted projections', async () => {
    const rows = [observation('density'), modulus('modulus')];
    const first = await projectExperimentObservations(rows);
    const second = await projectExperimentObservations([...rows].reverse());
    expect(second.products).toEqual(first.products);
    const persisted = structuredClone(first.products);
    persisted[0].createdAt = '2026-02-01';
    persisted[0].updatedAt = '2026-02-02';
    persisted[0].properties = refreshProperties(persisted[0].properties);
    expect(selectNewExperimentProducts(second.products, persisted)).toEqual([]);
  });

  it('gives an expanded measurement set a different ID without overwriting the previous projection', async () => {
    const densityOnly = await projectExperimentObservations([observation('density')]);
    const expanded = await projectExperimentObservations([observation('density'), modulus()]);
    expect(expanded.products[0].id).not.toBe(densityOnly.products[0].id);
    expect(selectNewExperimentProducts(expanded.products, densityOnly.products)).toHaveLength(1);
  });

  it('refuses to overwrite an edited projection and never matches by grade alone', async () => {
    const projected = (await projectExperimentObservations([observation('density')])).products;
    const edited = structuredClone(projected);
    edited[0].properties['密度'].value = 930;
    expect(() => selectNewExperimentProducts(projected, edited)).toThrow('EXPERIMENT_PROJECTION_EDIT_CONFLICT');
    const independent = structuredClone(projected);
    independent[0].id = 'ordinary-material-same-grade';
    expect(selectNewExperimentProducts(projected, independent)).toHaveLength(1);
  });

  it('keeps the observation archive isolated from editable analysis properties', async () => {
    const original = observation('density', 'density', { conditions: { processing: { cooling: '5 K/min' } } });
    const before = structuredClone(original);
    const projected = await projectExperimentObservations([original]);
    const property = projected.products[0].properties['密度'];
    property.value = 'changed in analysis';
    (property.quantity!.raw.conditions!.processing as Record<string, string>).cooling = 'changed';
    property.provenanceRefs!.push('analysis editing');
    expect(original).toEqual(before);
  });
});

describe('experiment identity serialization', () => {
  it('sorts objects while preserving array order and checks the SHA-256 digest', async () => {
    expect(stableStringify({ b: 2, a: { z: 1, c: [3, 2] } })).toBe('{"a":{"c":[3,2],"z":1},"b":2}');
    expect(stableStringify({ value: 1, absent: undefined })).toBe('{"value":1}');
    expect(await sha256Text('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('rejects nonfinite, cyclic and non-JSON values instead of silently colliding', () => {
    expect(() => stableStringify({ value: Infinity })).toThrow('EXPERIMENT_NONFINITE_JSON_VALUE');
    expect(() => stableStringify([undefined])).toThrow('EXPERIMENT_UNSUPPORTED_JSON_VALUE');
    expect(() => stableStringify(new Array(1))).toThrow('EXPERIMENT_UNSUPPORTED_JSON_VALUE');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => stableStringify(cyclic)).toThrow('EXPERIMENT_CYCLIC_JSON_VALUE');
    expect(() => stableStringify(new Date())).toThrow('EXPERIMENT_UNSUPPORTED_JSON_OBJECT');
  });
});
