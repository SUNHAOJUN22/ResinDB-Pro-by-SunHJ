import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import { PRODUCT_CATALOG } from '@/config/constants';
import { IndexedDBProductAdapter } from '@/lib/adapters/IndexedDBProductAdapter';
import { UniversalStorageBridge } from '@/lib/adapters/UniversalStorageBridge';
import type { MaterialRecord } from '@/lib/adapters/types';
import type { Product } from '@/types/index';

vi.mock('idb', () => ({ openDB: vi.fn() }));
const LAB_KEY = 'resindb_pro_my_lab_data';

// Model upgrade exclusivity and commit/abort publication separately from the
// adapter. Native Chromium probes complement these controlled failure fixtures.
function databaseFixture(existing = false) {
  let created = existing;
  let rows = new Map<string, Product>();
  let opening: Promise<unknown> = Promise.resolve();
  let failure: 'request' | 'sync' | 'commit' | null = null;
  let additions = 0;
  let upgrades = 0;
  const modes: string[] = [];
  const connections: Array<{ close: ReturnType<typeof vi.fn> }> = [];

  function transaction(mode: string) {
    modes.push(mode);
    let active = true;
    let pendingCreated = created;
    const pending = new Map(rows);
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    // The fixture observes its own outcome independently of adapter code.
    void done.catch(() => undefined);
    const abort = vi.fn(() => {
      if (!active) return;
      active = false;
      reject(new DOMException('Synthetic initialization abort', 'AbortError'));
    });
    const store = {
      createIndex: vi.fn(),
      add(product: Product) {
        additions++;
        if (failure === 'sync' && additions === 2) throw new DOMException('Seed cannot be cloned', 'DataCloneError');
        if (failure === 'request' && additions === 2) {
          queueMicrotask(abort);
          return Promise.reject(new DOMException('Seed request rejected', 'ConstraintError'));
        }
        if (pending.has(product.id)) {
          queueMicrotask(abort);
          return Promise.reject(new DOMException('Duplicate seed identity', 'ConstraintError'));
        }
        pending.set(product.id, product);
        return Promise.resolve(product.id);
      },
      clear: async () => { pending.clear(); },
    };
    const tx = {
      done, abort, store,
      createStore: () => { pendingCreated = true; return store; },
    };
    // Requests and promise continuations complete before this transaction task.
    setTimeout(() => {
      if (!active) return;
      if (failure === 'commit' && mode === 'versionchange') { abort(); return; }
      created = pendingCreated;
      rows = pending;
      active = false;
      resolve();
    }, 0);
    return tx;
  }

  vi.mocked(openDB).mockImplementation((async (_name: string, _version: number, callbacks: any) => {
    const result = opening.then(async () => {
      let upgradeTransaction: ReturnType<typeof transaction> | undefined;
      const db = {
        objectStoreNames: { contains: () => created },
        createObjectStore: () => upgradeTransaction!.createStore(),
        count: async () => rows.size,
        getAll: async () => [...rows.values()],
        transaction: (_store: string, mode: string) => transaction(mode),
        close: vi.fn(),
      };
      connections.push(db);
      if (!created) {
        upgrades++;
        upgradeTransaction = transaction('versionchange');
        try { callbacks.upgrade(db, 0, 1, upgradeTransaction); }
        catch { upgradeTransaction.abort(); }
        await upgradeTransaction.done;
      }
      return db;
    });
    opening = result.catch(() => undefined);
    return result;
  }) as any);
  return {
    connections, modes,
    get created() { return created; },
    get products() { return [...rows.values()]; },
    get additions() { return additions; },
    get upgrades() { return upgrades; },
    failWith(value: typeof failure) { failure = value; additions = 0; },
  };
}

beforeEach(() => {
  vi.mocked(openDB).mockReset();
  vi.spyOn(UniversalStorageBridge, 'getLabRecords').mockReturnValue([]);
  vi.spyOn(UniversalStorageBridge, 'replaceLabRecords').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('IndexedDB first-store initialization', () => {
  it('preserves an existing empty database without reading or inserting seeds', async () => {
    const fixture = databaseFixture(true);
    expect(await new IndexedDBProductAdapter().readAuthoritative()).toEqual([]);
    expect(fixture.additions).toBe(0);
    expect(fixture.modes).toEqual([]);
    expect(UniversalStorageBridge.getLabRecords).not.toHaveBeenCalled();
  });

  it('keeps a committed empty snapshot empty when another adapter opens', async () => {
    const fixture = databaseFixture();
    const first = new IndexedDBProductAdapter();
    expect(await first.readAuthoritative()).toHaveLength(PRODUCT_CATALOG.length);
    await first.restoreSnapshot([]);
    expect(fixture.products).toEqual([]);
    fixture.connections[0].close();
    expect(await new IndexedDBProductAdapter().readAuthoritative()).toEqual([]);
    expect(fixture.upgrades).toBe(1);
  });

  it('commits store creation and the seed set in one upgrade transaction', async () => {
    const fixture = databaseFixture();
    expect(await new IndexedDBProductAdapter().readAuthoritative()).toEqual(PRODUCT_CATALOG);
    expect(fixture.created).toBe(true);
    expect(fixture.modes).toEqual(['versionchange']);
  });

  it('includes experimental records in the same initial commit', async () => {
    const lab: MaterialRecord = {
      id: 'lab-initialization', source: 'my_lab', category: 'PP', grade: 'Lab grade',
      manufacturer: 'Synthetic fixture', properties: {}, timestamp: 0,
    };
    vi.mocked(UniversalStorageBridge.getLabRecords).mockReturnValue([lab]);
    const fixture = databaseFixture();
    const products = await new IndexedDBProductAdapter().readAuthoritative();
    expect(products.map(product => product.id)).toEqual([...PRODUCT_CATALOG.map(product => product.id), lab.id]);
    expect(fixture.modes).toEqual(['versionchange']);
  });

  it.each(['request', 'sync', 'commit'] as const)('%s failure rolls back store creation and permits retry', async failure => {
    const fixture = databaseFixture();
    fixture.failWith(failure);
    const adapter = new IndexedDBProductAdapter();
    await expect(adapter.readAuthoritative()).rejects.toThrow('Database connection failed');
    expect(fixture.created).toBe(false);
    expect(fixture.products).toEqual([]);
    expect(fixture.connections[0].close).toHaveBeenCalledOnce();
    fixture.failWith(null);
    expect(await adapter.readAuthoritative()).toEqual(PRODUCT_CATALOG);
    expect(fixture.upgrades).toBe(2);
  });

  it('seeds once when two adapters open the new database concurrently', async () => {
    const fixture = databaseFixture();
    const results = await Promise.all([
      new IndexedDBProductAdapter().readAuthoritative(),
      new IndexedDBProductAdapter().readAuthoritative(),
    ]);
    expect(results).toEqual([PRODUCT_CATALOG, PRODUCT_CATALOG]);
    expect(fixture.upgrades).toBe(1);
    expect(fixture.additions).toBe(PRODUCT_CATALOG.length);
    expect(fixture.modes).toEqual(['versionchange']);
  });

  it.each(['bad-json', 'unreadable', 'conversion'] as const)('aborts on %s lab seed failure without replacing source bytes', async failure => {
    vi.mocked(UniversalStorageBridge.getLabRecords).mockRestore();
    const lab: MaterialRecord = {
      id: 'lab-source', source: 'my_lab', category: 'PP', grade: 'Stored lab grade',
      manufacturer: 'Synthetic fixture', properties: {}, timestamp: 0,
    };
    const validBytes = JSON.stringify([lab]);
    const originalBytes = failure === 'bad-json' ? '{preserve-malformed-source' : validBytes;
    const values = new Map([[LAB_KEY, originalBytes]]);
    let readable = failure !== 'unreadable';
    const setItem = vi.fn((key: string, value: string) => values.set(key, value));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        if (!readable) throw new DOMException('Storage access denied', 'SecurityError');
        return values.get(key) ?? null;
      },
      setItem,
    });
    if (failure === 'conversion') vi.spyOn(UniversalStorageBridge, 'recordToProduct')
      .mockImplementationOnce(() => { throw new Error('Synthetic lab conversion failure'); });
    const fixture = databaseFixture();
    const adapter = new IndexedDBProductAdapter();
    await expect(adapter.readAuthoritative()).rejects.toThrow('Database connection failed');
    expect(fixture.created).toBe(false);
    expect(fixture.products).toEqual([]);
    expect(fixture.connections[0].close).toHaveBeenCalledOnce();
    expect(values.get(LAB_KEY)).toBe(originalBytes);
    expect(setItem).not.toHaveBeenCalled();
    // Only the caller repairs corrupt input; the failed initializer never does.
    if (failure === 'bad-json') values.set(LAB_KEY, validBytes);
    readable = true;
    const products = await adapter.readAuthoritative();
    expect(products.map(product => product.id)).toContain(lab.id);
    expect(products).toHaveLength(PRODUCT_CATALOG.length + 1);
    expect(fixture.upgrades).toBe(2);
    expect(values.get(LAB_KEY)).toBe(validBytes);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('keeps display fallback available while strict reads reject corrupt existing storage', () => {
    vi.mocked(UniversalStorageBridge.getLabRecords).mockRestore();
    const originalBytes = '{preserve-malformed-source';
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => originalBytes, setItem });
    expect(() => UniversalStorageBridge.getLabRecords({ allowFallback: false })).toThrow();
    expect(UniversalStorageBridge.getLabRecords().length).toBeGreaterThan(0);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAB_KEY)).toBe(originalBytes);
  });

  it('allows defaults for an absent lab key without writing a replacement', async () => {
    vi.mocked(UniversalStorageBridge.getLabRecords).mockRestore();
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const expected = UniversalStorageBridge.getLabRecords({ allowFallback: false });
    databaseFixture();
    const products = await new IndexedDBProductAdapter().readAuthoritative();
    expect(products).toHaveLength(PRODUCT_CATALOG.length + expected.length);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAB_KEY)).toBeNull();
  });
});
