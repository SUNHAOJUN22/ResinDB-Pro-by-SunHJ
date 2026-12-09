// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEMO_EXPERIMENT_CSV, inferExperimentMapping, parseExperimentSource, prepareExperimentPreview } from '@/lib/experiments/ingestion';
import { DEFAULT_EXPERIMENT_OPTIONS, EXPERIMENT_LIMITS } from '@/lib/experiments/types';
import { sha256Text } from '@/lib/experiments/identity';

const base = { batchId: 'B1', sampleId: 'S1', runId: 'R1', replicate: 1, property: 'density', value: '905', unit: 'kg/m³' };
async function preview(rows: unknown[], opts = DEFAULT_EXPERIMENT_OPTIONS) {
  const file = await parseExperimentSource('instrument.json', JSON.stringify({ schemaVersion: 1, rows }));
  return prepareExperimentPreview([file], { [file.id]: inferExperimentMapping(file.headers) }, opts);
}

describe('high-throughput experimental data ingestion', () => {
  it('preserves raw values, raw rows, UTF-8 source text and an independently verifiable SHA-256', async () => {
    const text = '\uFEFF批次,样品编号,实验编号,重复序号,测量项,测量值,单位\r\nB1,S1,R1,1,密度,905,kg/m³\r\n';
    const file = await parseExperimentSource('仪器.csv', text);
    const result = await prepareExperimentPreview([file], { [file.id]: inferExperimentMapping(file.headers) });
    expect(file.text).toBe(text);
    expect(file.sha256).toBe(await sha256Text(text));
    expect(result.canCommit).toBe(true);
    expect(result.observations[0]).toMatchObject({
      source: { fileName: '仪器.csv', rowNumber: 2, sha256: file.sha256 },
      quantity: { raw: { value: '905', unit: 'kg/m³', sampleId: 'S1', batchId: 'B1' }, canonical: { value: 0.905, unit: 'g/cm³' }, status: 'VALID' },
      rawRow: { 测量值: '905' }, governance: { sourceType: 'IMPORTED', confidentiality: 'INTERNAL' },
    });
  });

  it('tracks physical CSV line numbers when quoted fields contain newlines', async () => {
    const file = await parseExperimentSource('multiline.csv', 'batchId,sampleId,runId,replicate,property,value,unit,gradeName\nB1,S1,R1,1,density,0.9,g/cm³,"line one\nline two"\nB1,S2,R1,1,density,0.91,g/cm³,PP\n');
    expect(file.rows.map(row => row.rowNumber)).toEqual([2, 4]);
    expect(file.rows[0].values.gradeName).toBe('line one\nline two');
  });

  it('keeps independent repeat measurements and deduplicates only identical observation identities', async () => {
    const result = await preview([base, { ...base, replicate: 2 }, { ...base }]);
    expect(result).toMatchObject({ totalRows: 3, validRows: 2, duplicateRows: 1, rejectedRows: 0, canCommit: true });
    expect(new Set(result.observations.map(row => row.id)).size).toBe(2);
  });

  it('blocks changed values under the same observation identity', async () => {
    const result = await preview([base, { ...base, value: '906' }]);
    expect(result.canCommit).toBe(false);
    expect(result.rejectedRows).toBe(1);
    expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OBSERVATION_IDENTITY_CONFLICT', rowNumber: 2 })]));
    expect(result.observations[0].quantity.raw.value).toBe('905');
  });

  it('treats conditions changing under one identity as a conflict, and preserves explicit measurement IDs', async () => {
    const conflict = await preview([{ ...base, temperature: '23 °C' }, { ...base, temperature: '70 °C' }]);
    expect(conflict.canCommit).toBe(false);
    const scan = await preview([{ ...base, measurementId: 'P1', temperature: '23 °C' }, { ...base, measurementId: 'P2', temperature: '70 °C' }]);
    expect(scan.observations).toHaveLength(2);
    expect(scan.canCommit).toBe(true);
  });

  it('quarantines missing units, incomplete MFR conditions and unsupported DSC properties without losing rows', async () => {
    const result = await preview([
      { ...base, unit: '', sampleId: 'missing-unit' },
      { ...base, property: 'mfr', value: '6.5', unit: 'g/10min', method: 'ISO 1133-1' },
      { ...base, property: 'meltingTemperature', value: '165', unit: '°C', method: 'ISO 11357-3' },
    ]);
    expect(result).toMatchObject({ totalRows: 3, validRows: 0, quarantinedRows: 3, canCommit: true });
    expect(result.observations.every(row => row.quantity.canonical === undefined)).toBe(true);
    expect(result.observations[1].quantity.reasonCodes).toEqual(expect.arrayContaining(['MISSING_LOAD', 'MISSING_TEMPERATURE']));
  });

  it.each(['12abc', '', '0x10', 'Infinity', '1e-9999', true, null])('quarantines malformed numeric input %s instead of zero filling', async value => {
    const result = await preview([{ ...base, value }]);
    expect(result.quarantinedRows).toBe(1);
    expect(result.observations[0].quantity.status).toBe('INVALID');
    expect(result.observations[0].quantity.canonical).toBeUndefined();
  });

  it('accepts real zero for nonnegative MFR and rejects mPa as an MPa alias', async () => {
    const result = await preview([
      { ...base, property: 'mfr', value: '0', unit: 'g/10min', method: 'ISO 1133-1', temperature: '230 °C', load: '2.16 kg' },
      { ...base, property: 'flexuralModulus', value: '470', unit: 'mPa', method: 'ISO 178' },
    ]);
    expect(result.observations[0].quantity.canonical?.value).toBe(0);
    expect(result.observations[1].quantity.status).toBe('INVALID');
  });

  it.each([0, -1, 1.5, '', '1oops', 9007199254740992])('rejects invalid repeat identities %s', async replicate => {
    const result = await preview([{ ...base, replicate }]);
    expect(result.canCommit).toBe(false);
    expect(result.rejectedRows).toBe(1);
  });

  it('does not silently assign a sample or batch identity', async () => {
    const result = await preview([{ ...base, batchId: '', sampleId: '' }]);
    expect(result.canCommit).toBe(false);
    expect(result.observations).toEqual([]);
    expect(result.issues.filter(item => item.code === 'MISSING_IDENTITY')).toHaveLength(2);
  });

  it('preserves declared conditions and rejects malformed conditions JSON', async () => {
    const good = await preview([{ ...base, conditions: { coolingRate: '5 °C/min', stress: { mode: 'DC' } }, measuredAt: '2026-01-01T09:00:00+08:00' }]);
    expect(good.observations[0].quantity.raw.conditions).toEqual({ coolingRate: '5 °C/min', stress: { mode: 'DC' } });
    const bad = await preview([{ ...base, conditions: '{not JSON}' }]);
    expect(bad.canCommit).toBe(false);
    expect(bad.issues[0].code).toBe('INVALID_CONDITIONS');
  });

  it('requires an explicit timezone and validates timestamps', async () => {
    const result = await preview([{ ...base, measuredAt: '2026-01-01 09:00:00' }]);
    expect(result.canCommit).toBe(false);
    expect(result.issues[0].code).toBe('INVALID_TIMESTAMP');
  });

  it.each(['2026-02-30T09:00:00Z', '2026-02-29T09:00:00Z', '2026-01-01T24:00:00Z', 1767258000])('rejects invalid calendar/time declarations %s', async measuredAt => {
    const result = await preview([{ ...base, measuredAt }]);
    expect(result.canCommit).toBe(false);
  });

  it('preserves numeric observation identifiers and original JSON null', async () => {
    const result = await preview([
      { ...base, measurementId: 1001, instrumentId: 19, gradeName: 101 },
      { ...base, measurementId: 1002, value: null },
    ]);
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({ measurementId: '1001', instrumentId: '19', gradeName: '101' });
    expect(result.observations[1].quantity.raw.value).toBeNull();
    expect(result.observations[1].rawRow.value).toBeNull();
  });

  it('keeps example and envelope data synthetic despite a measured import choice', async () => {
    const file = await parseExperimentSource('renamed.csv', DEMO_EXPERIMENT_CSV);
    const result = await prepareExperimentPreview([file], { [file.id]: inferExperimentMapping(file.headers) }, { ...DEFAULT_EXPERIMENT_OPTIONS, sourceType: 'MEASURED' });
    expect(result).toMatchObject({ validRows: 4, quarantinedRows: 2, totalRows: 6 });
    expect(result.observations.every(row => row.governance.sourceType === 'SYNTHETIC')).toBe(true);
    const json = await parseExperimentSource('demo.json', JSON.stringify({ schemaVersion: 1, sourceType: 'SYNTHETIC', rows: [base] }));
    const typed = await prepareExperimentPreview([json], { [json.id]: inferExperimentMapping(json.headers) }, { ...DEFAULT_EXPERIMENT_OPTIONS, sourceType: 'MEASURED' });
    expect(typed.observations[0].governance.sourceType).toBe('SYNTHETIC');
  });

  it('preserves synthetic source declarations after BOM/newline changes and explicit source-type overrides', async () => {
    const file = await parseExperimentSource('renamed.csv', '\uFEFF' + DEMO_EXPERIMENT_CSV.replaceAll('\n', '\r\n'));
    const result = await prepareExperimentPreview([file], { [file.id]: inferExperimentMapping(file.headers) }, { ...DEFAULT_EXPERIMENT_OPTIONS, sourceType: 'MEASURED' });
    expect(result.observations.every(row => row.governance.sourceType === 'SYNTHETIC')).toBe(true);
    const declaredMeasured = await parseExperimentSource('declared.json', JSON.stringify({ schemaVersion: 1, sourceType: 'MEASURED', rows: [base] }));
    const explicitlySynthetic = await prepareExperimentPreview([declaredMeasured], { [declaredMeasured.id]: inferExperimentMapping(declaredMeasured.headers) }, { ...DEFAULT_EXPERIMENT_OPTIONS, sourceType: 'SYNTHETIC' });
    expect(explicitlySynthetic.observations[0].governance.sourceType).toBe('SYNTHETIC');
  });

  it('accounts for malformed JSON rows and rejects unknown source declarations', async () => {
    const malformed = await preview([base, null, true]);
    expect(malformed).toMatchObject({ totalRows: 3, rejectedRows: 3, canCommit: false });
    const invalidSource = await preview([{ ...base, sourceType: 'certified' }]);
    expect(invalidSource.canCommit).toBe(false);
    expect(invalidSource.issues[0].code).toBe('INVALID_SOURCE_TYPE');
  });

  it('supports explicit arbitrary header mappings and refuses ambiguous suggestions', async () => {
    expect(inferExperimentMapping(['sample', 'sample_id'])).not.toHaveProperty('sampleId');
    const file = await parseExperimentSource('custom.csv', 'Lot,Specimen,Trial,Rep,Metric,Reading,U\nL1,S1,R1,1,density,900,kg/m³\n');
    const result = await prepareExperimentPreview([file], { [file.id]: { batchId: 'Lot', sampleId: 'Specimen', runId: 'Trial', replicate: 'Rep', property: 'Metric', value: 'Reading', unit: 'U' } });
    expect(result.observations[0].quantity.canonical?.value).toBe(0.9);
  });

  it('rejects reused columns and missing mandatory mappings', async () => {
    const file = await parseExperimentSource('custom.json', JSON.stringify([base]));
    const result = await prepareExperimentPreview([file], { [file.id]: { ...inferExperimentMapping(file.headers), runId: 'sampleId', replicate: undefined } });
    expect(result.canCommit).toBe(false);
    expect(result.issues.map(item => item.code)).toEqual(expect.arrayContaining(['DUPLICATE_MAPPING', 'MISSING_MAPPING']));
  });

  it.each([
    ['duplicate.csv', 'batchId,batch_id\nB,B\n'],
    ['wide.csv', 'a,b\n1,2,3\n'],
    ['quoted.csv', 'a,b\n"unclosed,2'],
    ['bad.json', '{broken'],
    ['version.json', '{"schemaVersion":9,"rows":[]}'],
    ['prototype.json', '[{"__proto__":{"polluted":true}}]'],
  ])('reports malformed sources %s without downgrading to unstructured data', async (name, text) => {
    const file = await parseExperimentSource(name, text);
    expect(file.issues.some(item => item.severity === 'error')).toBe(true);
  });

  it('deduplicates across files and keeps file-specific row provenance', async () => {
    const left = await parseExperimentSource('first.json', JSON.stringify([base]));
    const right = await parseExperimentSource('second.json', JSON.stringify([base, { ...base, sampleId: 'S2' }]));
    const result = await prepareExperimentPreview([left, right], { [left.id]: inferExperimentMapping(left.headers), [right.id]: inferExperimentMapping(right.headers) });
    expect(result).toMatchObject({ totalRows: 3, validRows: 2, duplicateRows: 1 });
    expect(result.observations[1].source).toMatchObject({ fileName: 'second.json', rowNumber: 2 });
  });

  it('enforces file/row limits and cancellation before validation work', async () => {
    await expect(parseExperimentSource('bad.xlsx', 'unsupported')).rejects.toThrow('UNSUPPORTED_SOURCE_FORMAT');
    await expect(parseExperimentSource('huge.csv', 'x'.repeat(EXPERIMENT_LIMITS.bytesPerFile + 1))).rejects.toThrow('SOURCE_FILE_TOO_LARGE');
    const file = await parseExperimentSource('data.json', JSON.stringify([base]));
    await expect(prepareExperimentPreview(Array(21).fill(file), {})).rejects.toThrow('INVALID_FILE_COUNT');
    const controller = new AbortController(); controller.abort();
    await expect(prepareExperimentPreview([file], {}, DEFAULT_EXPERIMENT_OPTIONS, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('normalizes 10,000 unique observations without merging independent samples', async () => {
    const started = performance.now();
    const rows = Array.from({ length: 10_000 }, (_, index) => ({ ...base, sampleId: `S-${index}`, replicate: index % 3 + 1 }));
    const result = await preview(rows);
    expect(result).toMatchObject({ totalRows: 10_000, validRows: 10_000, duplicateRows: 0, canCommit: true });
    expect(new Set(result.observations.map(row => row.id)).size).toBe(10_000);
    console.info(`Experiment parse + validation benchmark: ${JSON.stringify({ rows: 10_000, milliseconds: Math.round(performance.now() - started), runtime: process.version, sourceType: 'SYNTHETIC_TEST_INPUT' })}`);
  }, 30_000);
});
