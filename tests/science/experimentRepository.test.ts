import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import {
  EXPERIMENT_DATABASE_NAME,
  ExperimentIdentityConflictError,
  IndexedDBExperimentRepository,
} from '@/lib/experiments/repository';
import type { ExperimentImportReceipt, ExperimentObservation, ExperimentPreview, ParsedExperimentFile } from '@/lib/experiments/types';

vi.mock('idb', () => ({ openDB: vi.fn() }));

type StoreName = 'observations' | 'imports' | 'sources';

/** Repository-native idb boundary mock: requests stage writes, while tx.done
 * separately commits or rejects them. This deliberately does not pretend to
 * reproduce browser transaction scheduling or provide concurrency evidence.
 */
function transactionHarness() {
  const state: Record<StoreName, Map<string, any>> = {
    observations: new Map(), imports: new Map(), sources: new Map(),
  };
  const harness = {
    state,
    holdCompletion: false,
    requestFailure: null as null | ((store: StoreName, value: any) => boolean),
    completionFailure: null as Error | null,
    pending: [] as Array<{ release(): void; abort: ReturnType<typeof vi.fn> }>,
    additions: [] as Array<{ store: StoreName; value: any }>,
    db: {
      close: vi.fn(),
      transaction: vi.fn((names: StoreName | StoreName[], mode: 'readonly' | 'readwrite') => {
        const selected = Array.isArray(names) ? names : [names];
        const staged = Object.fromEntries(selected.map(name => [name, new Map([...state[name]].map(([key, value]) => [key, structuredClone(value)]))])) as Record<StoreName, Map<string, any>>;
        let resolve!: () => void;
        let reject!: (reason: Error) => void;
        let settled = false;
        const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
        const abort = vi.fn(() => {
          if (settled) return;
          settled = true;
          reject(new DOMException('Synthetic transaction abort', 'AbortError'));
        });
        const release = () => {
          if (settled) return;
          settled = true;
          if (harness.completionFailure) {
            const error = harness.completionFailure;
            harness.completionFailure = null;
            reject(error);
            return;
          }
          if (mode === 'readwrite') for (const name of selected) state[name] = staged[name];
          resolve();
        };
        const stores = Object.fromEntries(selected.map(name => [name, {
          get: vi.fn(async (id: string) => structuredClone(staged[name].get(id))),
          add: vi.fn(async (value: any) => {
            harness.additions.push({ store: name, value: structuredClone(value) });
            if (harness.requestFailure?.(name, value)) {
              harness.requestFailure = null;
              throw new DOMException('Synthetic request quota failure', 'QuotaExceededError');
            }
            if (staged[name].has(value.id)) throw new DOMException('Duplicate key', 'ConstraintError');
            staged[name].set(value.id, structuredClone(value));
            return value.id;
          }),
          index: vi.fn(() => ({
            openCursor: vi.fn(async (_query: unknown, direction: string) => {
              const values = [...staged[name].values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
              if (direction !== 'prev') values.reverse();
              const cursor = (index: number): any => index >= values.length ? null : {
                value: structuredClone(values[index]),
                continue: vi.fn(async () => cursor(index + 1)),
              };
              return cursor(0);
            }),
          })),
        }])) as Record<StoreName, any>;
        harness.pending.push({ release, abort });
        if (!harness.holdCompletion) setTimeout(release, 0);
        return {
          done, abort,
          store: selected.length === 1 ? stores[selected[0]] : undefined,
          objectStore: (name: StoreName) => stores[name],
        };
      }),
    },
  };
  return harness;
}

function file(name = 'synthetic-measurements.csv', text = '\uFEFFbatchId,sampleId,value\r\nB-01,S-01,0.91\r\n'): ParsedExperimentFile {
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  return {
    id: sha256, sha256, name, text,
    byteLength: Buffer.byteLength(text, 'utf8'),
    format: 'csv', declaredSourceType: 'SYNTHETIC',
    headers: ['batchId', 'sampleId', 'value'], rows: [], issues: [],
  };
}

function observation(id = 'observation-1', value = 0.91, source = file()): ExperimentObservation {
  return {
    id, identityKey: id,
    contentHash: createHash('sha256').update(`${id}:${value}`).digest('hex'),
    batchId: 'B-01', sampleId: id, runId: 'RUN-01', replicate: 1,
    property: 'density', sourceProperty: 'density',
    quantity: {
      raw: { value, unit: 'g/cm³', sampleId: id, batchId: 'B-01' },
      canonical: { value, unit: 'g/cm³', dimension: 'mass_density' },
      status: 'VALID', reasonCodes: [], provenanceRefs: [`${source.sha256}:2`],
    },
    rawRow: { batchId: 'B-01', sampleId: id, value },
    source: { fileId: source.id, fileName: source.name, sha256: source.sha256, rowNumber: 2 },
    governance: {
      sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL',
      license: 'UNKNOWN', provenanceRefs: [source.id],
    },
  };
}

function preview(observations = [observation()], files = [file()]): ExperimentPreview {
  return {
    schemaVersion: 1,
    files, observations, mappings: { [files[0].id]: { value: 'value', sampleId: 'sampleId', batchId: 'batchId' } },
    options: { sourceType: 'SYNTHETIC', confidentiality: 'INTERNAL', license: 'UNKNOWN' },
    issues: [], totalRows: observations.length,
    validRows: observations.filter(item => item.quantity.status === 'VALID').length,
    quarantinedRows: observations.filter(item => item.quantity.status !== 'VALID').length,
    duplicateRows: 0, rejectedRows: 0, canCommit: true,
  };
}

describe('High-throughput experiment repository', () => {
  let repository: IndexedDBExperimentRepository;
  let harness: ReturnType<typeof transactionHarness>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('crypto', { randomUUID });
    harness = transactionHarness();
    vi.mocked(openDB).mockResolvedValue(harness.db as any);
    repository = new IndexedDBExperimentRepository();
  });
  afterEach(async () => { await repository.close(); vi.unstubAllGlobals(); });

  it('commits the source, observations and receipt in one transaction and preserves raw text', async () => {
    const input = preview();
    const receipt = await repository.commit(input);
    expect(openDB).toHaveBeenCalledWith(EXPERIMENT_DATABASE_NAME, 1, expect.any(Object));
    expect(harness.db.transaction).toHaveBeenCalledWith(['observations', 'imports', 'sources'], 'readwrite');
    expect(receipt).toMatchObject({ addedRows: 1, duplicateRows: 0, totalRows: 1, observationIds: ['observation-1'] });
    const archive = await repository.readImport(receipt.id);
    expect(archive.receipt).toEqual(receipt);
    expect(archive.sources[0].text).toBe(input.files[0].text);
    expect(archive.sources[0].text.charCodeAt(0)).toBe(0xfeff);
    expect(archive.observations).toEqual(input.observations);
    expect(archive.sources[0]).not.toHaveProperty('rows');
  });

  it('assesses new rows, exact duplicates and conflicting identities independently', async () => {
    await repository.commit(preview());
    const result = await repository.assess([observation(), observation('observation-1', 0.95), observation('observation-2')]);
    expect(result).toEqual({
      newRows: 1, duplicateRows: 1,
      conflicts: [{ observationId: 'observation-1', fileName: file().name, rowNumber: 2 }],
    });
    expect(harness.state.observations.size).toBe(1);
  });

  it('keeps observation identity and avoids overwrites when a file is submitted again', async () => {
    const initial = await repository.commit(preview());
    const repeated = preview();
    repeated.totalRows = 3;
    repeated.duplicateRows = 2;
    const receipt = await repository.commit(repeated);
    expect(receipt).toMatchObject({ addedRows: 0, duplicateRows: 3, totalRows: 3, observationIds: ['observation-1'] });
    expect(receipt.id).not.toBe(initial.id);
    expect(harness.state.observations.size).toBe(1);
    expect(harness.state.imports.size).toBe(2);
    expect(harness.state.sources.size).toBe(1);
    expect((await repository.readImport(receipt.id)).observations).toEqual([observation()]);
  });

  it('rechecks conflicts within commit after an earlier successful assessment', async () => {
    const candidate = preview();
    expect(await repository.assess(candidate.observations)).toMatchObject({ newRows: 1, conflicts: [] });
    const competing = observation('observation-1', 0.97);
    harness.state.observations.set(competing.id, competing);
    await expect(repository.commit(candidate)).rejects.toBeInstanceOf(ExperimentIdentityConflictError);
    expect(harness.state.observations.get(competing.id)).toEqual(competing);
    expect(harness.state.sources.size).toBe(0);
    expect(harness.state.imports.size).toBe(0);
  });

  it('rolls back all stores when a request fails after earlier writes were staged', async () => {
    const candidate = preview([observation('first'), observation('second')]);
    harness.requestFailure = (store, value) => store === 'observations' && value.id === 'second';
    await expect(repository.commit(candidate)).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(harness.additions.some(item => item.store === 'sources')).toBe(true);
    expect(harness.additions.some(item => item.store === 'observations' && item.value.id === 'first')).toBe(true);
    expect(harness.state.sources.size).toBe(0);
    expect(harness.state.observations.size).toBe(0);
    expect(harness.state.imports.size).toBe(0);
    expect(harness.pending[0].abort).toHaveBeenCalled();
    expect((await repository.commit(candidate)).addedRows).toBe(2);
  });

  it('rejects a completion failure even after every request resolved', async () => {
    const failure = new DOMException('Synthetic commit abort', 'AbortError');
    harness.completionFailure = failure;
    await expect(repository.commit(preview())).rejects.toBe(failure);
    expect(harness.additions.some(item => item.store === 'imports')).toBe(true);
    expect(harness.state.imports.size).toBe(0);
    expect(harness.state.observations.size).toBe(0);
    expect(harness.state.sources.size).toBe(0);
  });

  it('does not publish a successful receipt before transaction completion', async () => {
    harness.holdCompletion = true;
    let settled = false;
    const committing = repository.commit(preview()).finally(() => { settled = true; });
    await vi.waitFor(() => expect(harness.additions.some(item => item.store === 'imports')).toBe(true));
    expect(settled).toBe(false);
    expect(harness.state.imports.size).toBe(0);
    harness.pending[0].release();
    expect((await committing).addedRows).toBe(1);
    expect(harness.state.imports.size).toBe(1);
  });

  it('stores one source per digest while preserving every submitted filename', async () => {
    const first = file('original.csv');
    const renamed = file('renamed.csv');
    const candidate = preview([observation('first', 0.91, first), observation('second', 0.91, renamed)], [first, renamed]);
    const receipt = await repository.commit(candidate);
    expect(harness.state.sources.size).toBe(1);
    expect(receipt.files.map(item => item.name)).toEqual(['original.csv', 'renamed.csv']);
    const archive = await repository.readImport(receipt.id);
    expect(archive.sources.map(item => item.name)).toEqual(['original.csv', 'renamed.csv']);
    expect(archive.sources.every(item => item.text === first.text)).toBe(true);
  });

  it('retains original provenance and includes both raw sources when a duplicate arrives from another file', async () => {
    const original = file('original.csv');
    await repository.commit(preview([observation('one', 0.91, original)], [original]));
    const next = file('new-export.csv', 'batchId,sampleId,value\nB-01,one,0.91\n');
    const receipt = await repository.commit(preview([observation('one', 0.91, next)], [next]));
    expect(receipt.addedRows).toBe(0);
    expect(receipt.files.map(item => item.name)).toEqual(['new-export.csv']);
    const archive = await repository.readImport(receipt.id);
    expect(archive.sources.map(item => item.name)).toEqual(['new-export.csv', 'original.csv']);
    expect(archive.sources.map(item => item.text)).toEqual([next.text, original.text]);
    expect(archive.observations[0].source.fileId).toBe(original.id);
  });

  it('rejects a digest collision without replacing previously saved raw text', async () => {
    const saved = await repository.commit(preview());
    const candidate = preview();
    candidate.files[0].text = candidate.files[0].text.replace('0.91', '0.99');
    await expect(repository.commit(candidate)).rejects.toThrow('EXPERIMENT_SOURCE_CONTENT_CONFLICT');
    expect(harness.state.imports.size).toBe(1);
    expect((await repository.readImport(saved.id)).sources[0].text).toBe(file().text);
  });

  it('archives quarantined quantities without promoting them to valid observations', async () => {
    const item = observation();
    item.quantity = { raw: { value: 0.91 }, status: 'UNKNOWN', reasonCodes: ['MISSING_UNIT'], provenanceRefs: [] };
    const candidate = preview([item]);
    candidate.issues = [{ code: 'MISSING_UNIT', severity: 'warning', fileName: file().name, rowNumber: 2, message: 'Missing declared unit' }];
    const receipt = await repository.commit(candidate);
    expect(receipt).toMatchObject({ validRows: 0, quarantinedRows: 1, addedRows: 1 });
    expect((await repository.readImport(receipt.id)).observations[0].quantity).toEqual(item.quantity);
  });

  it.each([
    ['preview refusal', (input: ExperimentPreview) => { input.canCommit = false; }],
    ['blocking issue', (input: ExperimentPreview) => { input.issues.push({ severity: 'error', code: 'BAD_ROW', fileName: 'test.csv', message: 'Bad row' }); }],
    ['file parser error', (input: ExperimentPreview) => { input.files[0].issues.push({ severity: 'error', code: 'BAD_CSV', fileName: 'test.csv', message: 'Bad CSV' }); }],
    ['rejected row', (input: ExperimentPreview) => { input.rejectedRows = 1; }],
    ['unknown schema', (input: ExperimentPreview) => { (input as { schemaVersion: number }).schemaVersion = 2; }],
    ['empty observations', (input: ExperimentPreview) => { input.observations = []; }],
    ['inconsistent counts', (input: ExperimentPreview) => { input.totalRows = 4; }],
    ['duplicate preview identity', (input: ExperimentPreview) => { input.observations.push(input.observations[0]); input.validRows = 2; input.totalRows = 2; }],
    ['missing source identity', (input: ExperimentPreview) => { input.observations[0].source.fileId = 'missing'; }],
    ['unknown source filename', (input: ExperimentPreview) => { input.observations[0].source.fileName = 'missing.csv'; }],
    ['inconsistent quantity count', (input: ExperimentPreview) => { input.validRows = 0; input.quarantinedRows = 1; }],
  ])('rejects %s before opening a write transaction', async (_label, corrupt) => {
    const candidate = preview();
    corrupt(candidate);
    await expect(repository.commit(candidate)).rejects.toThrow(/EXPERIMENT_/);
    expect(harness.db.transaction).not.toHaveBeenCalled();
  });

  it('freezes the input before waiting for the database connection', async () => {
    let resolveOpen!: (db: any) => void;
    vi.mocked(openDB).mockReturnValueOnce(new Promise(resolve => { resolveOpen = resolve; }));
    const candidate = preview();
    const committing = repository.commit(candidate);
    candidate.observations[0].rawRow.value = 777;
    candidate.observations[0].quantity.raw.value = 777;
    candidate.options.confidentiality = 'PUBLIC';
    candidate.mappings[candidate.files[0].id].value = 'wrong';
    candidate.files[0].name = 'mutated.csv';
    resolveOpen(harness.db);
    const archive = await repository.readImport((await committing).id);
    expect(archive.observations[0].rawRow.value).toBe(0.91);
    expect(archive.observations[0].quantity.raw.value).toBe(0.91);
    expect(archive.receipt.options.confidentiality).toBe('INTERNAL');
    expect(archive.receipt.mappings[file().id].value).toBe('value');
    expect(archive.sources[0].name).toBe(file().name);
  });

  it('returns recent imports first, defaults to twenty and caps a requested limit at one hundred', async () => {
    const template = await repository.commit(preview());
    harness.state.imports.clear();
    for (let index = 0; index < 110; index++) {
      const receipt: ExperimentImportReceipt = { ...template, id: `receipt-${index}`, createdAt: new Date(Date.UTC(2026, 11, 9) + index * 1000).toISOString() };
      harness.state.imports.set(receipt.id, receipt);
    }
    const latest = await repository.listImports();
    expect(latest).toHaveLength(20);
    expect(latest[0].id).toBe('receipt-109');
    expect(latest[19].id).toBe('receipt-90');
    expect(await repository.listImports(200)).toHaveLength(100);
    await expect(repository.listImports(0)).rejects.toThrow('EXPERIMENT_IMPORT_LIMIT_INVALID');
  });

  it('refuses an incomplete archive instead of silently dropping its missing observations or sources', async () => {
    const receipt = await repository.commit(preview());
    harness.state.sources.delete(file().id);
    await expect(repository.readImport(receipt.id)).rejects.toThrow('EXPERIMENT_ARCHIVE_INCOMPLETE: source');
    harness.state.observations.delete('observation-1');
    await expect(repository.readImport(receipt.id)).rejects.toThrow('EXPERIMENT_ARCHIVE_INCOMPLETE: observation');
    await expect(repository.readImport('does-not-exist')).rejects.toThrow('EXPERIMENT_IMPORT_NOT_FOUND');
  });

  it('can retry a rejected opening and reopens after explicit close', async () => {
    vi.mocked(openDB).mockRejectedValueOnce(new Error('Temporary IndexedDB opening failure'));
    await expect(repository.assess([observation()])).rejects.toThrow('Temporary IndexedDB opening failure');
    expect(await repository.assess([observation()])).toMatchObject({ newRows: 1 });
    expect(openDB).toHaveBeenCalledTimes(2);
    await repository.close();
    expect(harness.db.close).toHaveBeenCalledTimes(1);
    expect(await repository.assess([observation()])).toMatchObject({ newRows: 1 });
    expect(openDB).toHaveBeenCalledTimes(3);
  });

  it('handles a batch crossing multiple request chunks without dropping observations', async () => {
    const rows = Array.from({ length: 513 }, (_unused, index) => observation(`sample-${index}`, 0.9 + index / 10_000));
    const receipt = await repository.commit(preview(rows));
    expect(receipt.addedRows).toBe(513);
    expect(receipt.observationIds).toHaveLength(513);
    const archive = await repository.readImport(receipt.id);
    expect(archive.observations).toEqual(rows);
    expect((await repository.assess(rows)).duplicateRows).toBe(513);
  });
});
