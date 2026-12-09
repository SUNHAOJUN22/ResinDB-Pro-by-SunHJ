// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { persistExperimentProducts } from '@/lib/experiments/persistProjection';
import { canonicalizeCoreProperty } from '@/lib/quantityRecord';
import type { IProductAdapter } from '@/lib/adapters/types';
import type { Product } from '@/types/index';

function product(id = 'one'): Product {
  const raw = { value: '905', unit: 'kg/m³', sampleId: 'S1', batchId: 'B1' };
  return {
    id: `ht:${id}`, gradeName: `Synthetic projection ${id}`, manufacturer: 'Undeclared organization', manufacturerId: 'm-experiment-ingestion',
    categoryIds: ['root_plastic'], createdAt: '2026-01-01', updatedAt: '2026-01-01', isExperimental: true,
    tags: ['experiment-ingestion', 'source:SYNTHETIC'],
    properties: { 密度: { ...raw, quantity: canonicalizeCoreProperty('density', raw, ['synthetic-source']), provenanceRefs: ['synthetic-source'] } },
    governance: { sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL', license: 'UNKNOWN', provenanceRefs: ['synthetic-source'] },
  };
}

function adapter(authoritative: Product[] = []) {
  return {
    readAuthoritative: vi.fn<NonNullable<IProductAdapter['readAuthoritative']>>().mockResolvedValue(authoritative),
    search: vi.fn<IProductAdapter['search']>(),
    create: vi.fn<IProductAdapter['create']>(),
    update: vi.fn<IProductAdapter['update']>(),
    batchUpdate: vi.fn<IProductAdapter['batchUpdate']>(),
    batchCreate: vi.fn<IProductAdapter['batchCreate']>().mockImplementation(async products => structuredClone(products) as Product[]),
    importRecords: vi.fn<NonNullable<IProductAdapter['importRecords']>>(),
    delete: vi.fn<IProductAdapter['delete']>(),
    exportReport: vi.fn<IProductAdapter['exportReport']>(),
    restoreSnapshot: vi.fn<IProductAdapter['restoreSnapshot']>(),
  } satisfies IProductAdapter;
}

describe('create-only experiment analysis publication', () => {
  it('checks the authoritative target and creates only observations absent there', async () => {
    const existing = product('one');
    const added = product('two');
    const store = adapter([existing]);
    const result = await persistExperimentProducts(store, [existing, added], []);
    expect(result).toEqual([added]);
    expect(store.readAuthoritative).toHaveBeenCalledOnce();
    expect(store.batchCreate).toHaveBeenCalledWith([added]);
    expect(store.search).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(store.importRecords).not.toHaveBeenCalled();
  });

  it('confirms an all-duplicate publication with an authoritative read and no writes', async () => {
    const same = product();
    const store = adapter([same]);
    await expect(persistExperimentProducts(store, [same], [])).resolves.toEqual([]);
    expect(store.readAuthoritative).toHaveBeenCalledOnce();
    expect(store.batchCreate).not.toHaveBeenCalled();
    expect(store.search).not.toHaveBeenCalled();
  });

  it('creates a missing projection even if the stale UI snapshot says it exists', async () => {
    const missing = product();
    const store = adapter([]);
    await expect(persistExperimentProducts(store, [missing], [missing])).resolves.toEqual([missing]);
    expect(store.batchCreate).toHaveBeenCalledWith([missing]);
  });

  it('rejects an authoritative edit that was absent from the UI snapshot', async () => {
    const original = product();
    const edited = structuredClone(original);
    edited.properties['密度'].value = '910';
    const store = adapter([edited]);
    await expect(persistExperimentProducts(store, [original], [original])).rejects.toThrow('EXPERIMENT_PROJECTION_EDIT_CONFLICT');
    expect(store.batchCreate).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(store.importRecords).not.toHaveBeenCalled();
  });

  it('uses the supplied confirmed snapshot only when no authoritative-read capability exists', async () => {
    const same = product();
    const store = adapter();
    const { readAuthoritative: _read, ...withoutRead } = store;
    await expect(persistExperimentProducts(withoutRead, [same], [same])).resolves.toEqual([]);
    expect(store.batchCreate).not.toHaveBeenCalled();
    expect(store.search).not.toHaveBeenCalled();
  });

  it('propagates read failures instead of searching an alternative database or writing', async () => {
    const failure = new Error('Authoritative target is offline');
    const store = adapter();
    store.readAuthoritative.mockRejectedValue(failure);
    await expect(persistExperimentProducts(store, [product()], [])).rejects.toBe(failure);
    expect(store.search).not.toHaveBeenCalled();
    expect(store.batchCreate).not.toHaveBeenCalled();
  });

  it('does not turn a concurrent ID creation into an overwrite', async () => {
    const failure = new DOMException('A competing transaction already created this ID', 'ConstraintError');
    const store = adapter();
    store.batchCreate.mockRejectedValue(failure);
    await expect(persistExperimentProducts(store, [product()], [])).rejects.toBe(failure);
    expect(store.batchCreate).toHaveBeenCalledOnce();
    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(store.importRecords).not.toHaveBeenCalled();
    expect(store.search).not.toHaveBeenCalled();
  });

  it('keeps a partial remote failure explicit without deleting, retrying or falling back', async () => {
    const failure = new Error('Remote request failed after accepting one record');
    const remotelyAccepted: Product[] = [];
    const store = adapter();
    store.batchCreate.mockImplementation(async products => {
      remotelyAccepted.push(products[0] as Product);
      throw failure;
    });
    await expect(persistExperimentProducts(store, [product('one'), product('two')], [])).rejects.toBe(failure);
    expect(remotelyAccepted).toHaveLength(1);
    expect(store.batchCreate).toHaveBeenCalledOnce();
    expect(store.delete).not.toHaveBeenCalled();
    expect(store.restoreSnapshot).not.toHaveBeenCalled();
    expect(store.search).not.toHaveBeenCalled();
    expect(store.importRecords).not.toHaveBeenCalled();
  });

  it.each([
    ['missing response row', (_rows: Product[]) => []],
    ['unexpected identity', (rows: Product[]) => [{ ...rows[0], id: 'another-record' }]],
  ])('rejects a create response with %s', async (_name, mutate) => {
    const store = adapter();
    store.batchCreate.mockImplementation(async rows => mutate(structuredClone(rows) as Product[]));
    await expect(persistExperimentProducts(store, [product()], [])).rejects.toThrow('EXPERIMENT_CREATE_RESULT_MISMATCH');
  });

  it('rejects duplicate response identities even when the response length matches', async () => {
    const store = adapter();
    store.batchCreate.mockResolvedValue([product('one'), product('one')]);
    await expect(persistExperimentProducts(store, [product('one'), product('two')], [])).rejects.toThrow('EXPERIMENT_CREATE_RESULT_MISMATCH');
  });

  it.each([
    ['raw measurement', (row: Product) => { row.properties['密度'].value = '900'; }],
    ['quantity lineage', (row: Product) => { row.properties['密度'].quantity!.provenanceRefs = []; }],
    ['source identity', (row: Product) => { row.governance!.sourceType = 'MEASURED'; }],
    ['confidentiality', (row: Product) => { row.governance!.confidentiality = 'PUBLIC'; }],
  ])('rejects a create response that altered %s', async (_name, mutate) => {
    const store = adapter();
    store.batchCreate.mockImplementation(async rows => {
      const changed = structuredClone(rows) as Product[];
      mutate(changed[0]);
      return changed;
    });
    await expect(persistExperimentProducts(store, [product()], [])).rejects.toThrow('EXPERIMENT_PROJECTION_EDIT_CONFLICT');
  });

  it('accepts adapter-owned timestamp changes without weakening measurement equality', async () => {
    const store = adapter();
    store.batchCreate.mockImplementation(async rows => (structuredClone(rows) as Product[]).map(row => ({ ...row, createdAt: '2026-02-01', updatedAt: '2026-02-02' })));
    const saved = await persistExperimentProducts(store, [product()], []);
    expect(saved[0].updatedAt).toBe('2026-02-02');
    expect(saved[0].properties).toEqual(product().properties);
  });

  it('does not let an adapter mutate the expected scientific payload before response checking', async () => {
    const store = adapter();
    store.batchCreate.mockImplementation(async rows => {
      rows[0].properties!['密度'].value = 'changed by adapter';
      return rows as Product[];
    });
    await expect(persistExperimentProducts(store, [product()], [])).rejects.toThrow('EXPERIMENT_PROJECTION_EDIT_CONFLICT');
  });

  it('snapshots the requested projection before waiting for the authority read', async () => {
    const requested = product();
    const original = structuredClone(requested);
    const store = adapter();
    let finish!: (products: Product[]) => void;
    store.readAuthoritative.mockImplementation(() => new Promise<Product[]>(resolve => { finish = resolve; }));
    const pending = persistExperimentProducts(store, [requested], []);
    requested.properties['密度'].value = 'changed after publication request';
    finish([]);
    await expect(pending).resolves.toEqual([original]);
  });
});
