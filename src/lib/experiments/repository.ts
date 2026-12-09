import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { completeTransaction } from '@/lib/idbTransaction';
import {
  EXPERIMENT_LIMITS,
  EXPERIMENT_SCHEMA_VERSION,
  type ExperimentArchive,
  type ExperimentAssessment,
  type ExperimentImportReceipt,
  type ExperimentObservation,
  type ExperimentPreview,
  type ExperimentRepository,
  type ExperimentSource,
} from './types';

export const EXPERIMENT_DATABASE_NAME = 'resin-experiments-v1';
const REQUEST_CHUNK_SIZE = 256;

interface ExperimentDatabase extends DBSchema {
  observations: { key: string; value: ExperimentObservation };
  sources: { key: string; value: ExperimentSource };
  imports: {
    key: string;
    value: ExperimentImportReceipt;
    indexes: { 'by-createdAt': string };
  };
}

type SourceMetadata = Omit<ExperimentSource, 'text'>;
interface PreparedImport {
  sources: ExperimentSource[];
  observations: ExperimentObservation[];
  receipt: Omit<ExperimentImportReceipt, 'id' | 'createdAt' | 'addedRows' | 'observationIds'>;
}

function sourceMetadata(source: ExperimentSource): SourceMetadata {
  return {
    id: source.id,
    name: source.name,
    format: source.format,
    sha256: source.sha256,
    byteLength: source.byteLength,
    ...(source.declaredSourceType !== undefined ? { declaredSourceType: source.declaredSourceType } : {}),
  };
}

function presentString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function prepareImport(preview: ExperimentPreview): PreparedImport {
  if (preview.schemaVersion !== EXPERIMENT_SCHEMA_VERSION) {
    throw new Error('EXPERIMENT_SCHEMA_VERSION_UNSUPPORTED');
  }
  const counts = [preview.totalRows, preview.validRows, preview.quarantinedRows, preview.duplicateRows, preview.rejectedRows];
  if (!preview.canCommit || !Array.isArray(preview.files) || !preview.files.length
      || preview.files.length > EXPERIMENT_LIMITS.files
      || !Array.isArray(preview.observations) || !preview.observations.length
      || !Array.isArray(preview.issues) || preview.issues.some(issue => issue.severity === 'error')
      || counts.some(count => !Number.isSafeInteger(count) || count < 0)
      || preview.totalRows > EXPERIMENT_LIMITS.rows || preview.rejectedRows !== 0
      || preview.totalRows !== preview.observations.length + preview.duplicateRows
      || preview.validRows + preview.quarantinedRows !== preview.observations.length) {
    throw new Error('EXPERIMENT_PREVIEW_NOT_COMMITTABLE');
  }

  const sources = preview.files.map(file => {
    if (!presentString(file.name) || typeof file.text !== 'string'
        || !/^[a-f0-9]{64}$/.test(file.sha256) || file.id !== file.sha256
        || !['csv', 'json'].includes(file.format)
        || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0
        || file.byteLength > EXPERIMENT_LIMITS.bytesPerFile
        || file.issues.some(issue => issue.severity === 'error')) {
      throw new Error('EXPERIMENT_SOURCE_INVALID');
    }
    return { ...sourceMetadata(file), text: file.text };
  });
  if (sources.reduce((bytes, source) => bytes + source.byteLength, 0) > EXPERIMENT_LIMITS.totalBytes) {
    throw new Error('EXPERIMENT_SOURCE_LIMIT_EXCEEDED');
  }

  const sourceNames = new Map<string, Set<string>>();
  const uniqueSources = new Map<string, ExperimentSource>();
  for (const source of sources) {
    const previous = uniqueSources.get(source.id);
    if (previous && (previous.text !== source.text || previous.byteLength !== source.byteLength)) {
      throw new Error('EXPERIMENT_SOURCE_CONTENT_CONFLICT');
    }
    uniqueSources.set(source.id, previous ?? source);
    const names = sourceNames.get(source.id) ?? new Set<string>();
    names.add(source.name);
    sourceNames.set(source.id, names);
  }

  const ids = new Set<string>();
  let validRows = 0;
  for (const observation of preview.observations) {
    if (!presentString(observation.id) || !presentString(observation.contentHash)
        || !presentString(observation.identityKey) || ids.has(observation.id)
        || !observation.source || observation.source.fileId !== observation.source.sha256
        || !sourceNames.get(observation.source.fileId)?.has(observation.source.fileName)
        || !Number.isSafeInteger(observation.source.rowNumber) || observation.source.rowNumber < 1
        || !observation.quantity || !['VALID', 'UNKNOWN', 'INVALID'].includes(observation.quantity.status)) {
      throw new Error('EXPERIMENT_OBSERVATION_INVALID');
    }
    ids.add(observation.id);
    if (observation.quantity.status === 'VALID') validRows++;
  }
  if (validRows !== preview.validRows) throw new Error('EXPERIMENT_PREVIEW_COUNTS_MISMATCH');

  // Snapshot mutable objects before opening the transaction. Parsed rows are
  // deliberately omitted: observations and exact source text contain the archive.
  return {
    sources: [...uniqueSources.values()],
    observations: structuredClone(preview.observations),
    receipt: {
      schemaVersion: EXPERIMENT_SCHEMA_VERSION,
      files: sources.map(sourceMetadata),
      mappings: structuredClone(preview.mappings),
      options: structuredClone(preview.options),
      totalRows: preview.totalRows,
      validRows: preview.validRows,
      quarantinedRows: preview.quarantinedRows,
      duplicateRows: preview.duplicateRows,
      issues: structuredClone(preview.issues),
    },
  };
}

async function readInChunks<T>(keys: readonly string[], get: (key: string) => Promise<T | undefined>): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  for (let offset = 0; offset < keys.length; offset += REQUEST_CHUNK_SIZE) {
    const chunk = keys.slice(offset, offset + REQUEST_CHUNK_SIZE);
    const values = await Promise.all(chunk.map(key => get(key)));
    values.forEach((value, index) => { if (value !== undefined) found.set(chunk[index], value); });
  }
  return found;
}

function assessRecords(observations: readonly ExperimentObservation[], existing: ReadonlyMap<string, ExperimentObservation>): ExperimentAssessment {
  const known = new Map(existing);
  const assessment: ExperimentAssessment = { newRows: 0, duplicateRows: 0, conflicts: [] };
  for (const observation of observations) {
    const previous = known.get(observation.id);
    if (previous) {
      if (previous.contentHash === observation.contentHash) assessment.duplicateRows++;
      else assessment.conflicts.push({
        observationId: observation.id,
        fileName: observation.source.fileName,
        rowNumber: observation.source.rowNumber,
      });
    } else {
      known.set(observation.id, observation);
      assessment.newRows++;
    }
  }
  return assessment;
}

export class ExperimentIdentityConflictError extends Error {
  readonly conflicts: ExperimentAssessment['conflicts'];

  constructor(conflicts: ExperimentAssessment['conflicts']) {
    super(`EXPERIMENT_IDENTITY_CONFLICT: ${conflicts.length}`);
    this.name = 'ExperimentIdentityConflictError';
    this.conflicts = conflicts;
  }
}

/** Local, append-only experiment storage, independent of the product catalog.
 * An import receipt is published only after all three stores commit together.
 */
export class IndexedDBExperimentRepository implements ExperimentRepository {
  private dbPromise: Promise<IDBPDatabase<ExperimentDatabase>> | null = null;

  private getDB(): Promise<IDBPDatabase<ExperimentDatabase>> {
    if (this.dbPromise) return this.dbPromise;
    let connection: IDBPDatabase<ExperimentDatabase> | undefined;
    const opening = openDB<ExperimentDatabase>(EXPERIMENT_DATABASE_NAME, EXPERIMENT_SCHEMA_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('observations')) db.createObjectStore('observations', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sources')) db.createObjectStore('sources', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('imports')) {
          const imports = db.createObjectStore('imports', { keyPath: 'id' });
          imports.createIndex('by-createdAt', 'createdAt');
        }
      },
      blocking: () => {
        connection?.close();
        if (this.dbPromise === opening) this.dbPromise = null;
      },
      terminated: () => {
        if (this.dbPromise === opening) this.dbPromise = null;
      },
    }).then(db => {
      connection = db;
      return db;
    });
    this.dbPromise = opening;
    void opening.catch(() => { if (this.dbPromise === opening) this.dbPromise = null; });
    return opening;
  }

  async assess(observations: readonly ExperimentObservation[]): Promise<ExperimentAssessment> {
    if (!observations.length) return { newRows: 0, duplicateRows: 0, conflicts: [] };
    if (observations.some(observation => !presentString(observation.id) || !presentString(observation.contentHash) || !observation.source)) {
      throw new Error('EXPERIMENT_OBSERVATION_INVALID');
    }
    const snapshot = structuredClone(observations);
    const db = await this.getDB();
    const transaction = db.transaction('observations', 'readonly');
    return completeTransaction(transaction, async () => {
      const existing = await readInChunks([...new Set(snapshot.map(observation => observation.id))], key => transaction.store.get(key));
      return assessRecords(snapshot, existing);
    });
  }

  async commit(preview: ExperimentPreview): Promise<ExperimentImportReceipt> {
    const prepared = prepareImport(preview);
    const db = await this.getDB();
    const transaction = db.transaction(['observations', 'imports', 'sources'], 'readwrite');
    return completeTransaction(transaction, async () => {
      const observations = transaction.objectStore('observations');
      const sources = transaction.objectStore('sources');
      const existing = await readInChunks(prepared.observations.map(observation => observation.id), key => observations.get(key));
      const assessment = assessRecords(prepared.observations, existing);
      if (assessment.conflicts.length) throw new ExperimentIdentityConflictError(assessment.conflicts);

      // The transaction serializes competing imports, including a commit that
      // arrives after a successful assess() but before this call.
      for (const source of prepared.sources) {
        const previous = await sources.get(source.id);
        if (previous) {
          if (previous.sha256 !== source.sha256 || previous.text !== source.text || previous.byteLength !== source.byteLength) {
            throw new Error('EXPERIMENT_SOURCE_CONTENT_CONFLICT');
          }
        } else await sources.add(source);
      }
      const incoming = prepared.observations.filter(observation => !existing.has(observation.id));
      for (let offset = 0; offset < incoming.length; offset += REQUEST_CHUNK_SIZE) {
        await Promise.all(incoming.slice(offset, offset + REQUEST_CHUNK_SIZE).map(observation => observations.add(observation)));
      }
      const receipt: ExperimentImportReceipt = {
        ...prepared.receipt,
        id: `experiment-import-${globalThis.crypto.randomUUID()}`,
        createdAt: new Date().toISOString(),
        observationIds: prepared.observations.map(observation => observation.id),
        addedRows: assessment.newRows,
        duplicateRows: prepared.receipt.duplicateRows + assessment.duplicateRows,
      };
      await transaction.objectStore('imports').add(receipt);
      return receipt;
    });
  }

  async listImports(limit = 20): Promise<ExperimentImportReceipt[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('EXPERIMENT_IMPORT_LIMIT_INVALID');
    const count = Math.min(limit, 100);
    const db = await this.getDB();
    const transaction = db.transaction('imports', 'readonly');
    return completeTransaction(transaction, async () => {
      const receipts: ExperimentImportReceipt[] = [];
      let cursor = await transaction.store.index('by-createdAt').openCursor(undefined, 'prev');
      while (cursor && receipts.length < count) {
        receipts.push(cursor.value);
        if (receipts.length === count) break;
        cursor = await cursor.continue();
      }
      return receipts;
    });
  }

  async readImport(id: string): Promise<ExperimentArchive> {
    if (!presentString(id)) throw new Error('EXPERIMENT_IMPORT_ID_REQUIRED');
    const db = await this.getDB();
    const transaction = db.transaction(['observations', 'imports', 'sources'], 'readonly');
    return completeTransaction(transaction, async () => {
      const receipt = await transaction.objectStore('imports').get(id);
      if (!receipt) throw new Error('EXPERIMENT_IMPORT_NOT_FOUND');
      if (receipt.schemaVersion !== EXPERIMENT_SCHEMA_VERSION) throw new Error('EXPERIMENT_SCHEMA_VERSION_UNSUPPORTED');
      const storedObservations = await readInChunks(receipt.observationIds, key => transaction.objectStore('observations').get(key));
      const observations = receipt.observationIds.map(observationId => {
        const observation = storedObservations.get(observationId);
        if (!observation) throw new Error('EXPERIMENT_ARCHIVE_INCOMPLETE: observation');
        return observation;
      });
      const sourceIds = [...new Set([...receipt.files.map(file => file.id), ...observations.map(observation => observation.source.fileId)])];
      const storedSources = await readInChunks(sourceIds, key => transaction.objectStore('sources').get(key));
      const getSource = (sourceId: string): ExperimentSource => {
        const source = storedSources.get(sourceId);
        if (!source) throw new Error('EXPERIMENT_ARCHIVE_INCOMPLETE: source');
        return source;
      };
      // A digest can occur under multiple names. Keep each submitted filename in
      // this archive, while retaining the content-addressed source only once on disk.
      const sources = receipt.files.map(file => ({ ...file, text: getSource(file.id).text }));
      const supplied = new Set(sources.map(source => JSON.stringify([source.id, source.name])));
      for (const observation of observations) {
        const key = JSON.stringify([observation.source.fileId, observation.source.fileName]);
        if (!supplied.has(key)) {
          // A duplicate observation may retain its original source in an older
          // import. Include that raw source too so the archive is self-contained.
          sources.push({ ...getSource(observation.source.fileId), name: observation.source.fileName });
          supplied.add(key);
        }
      }
      return { schemaVersion: EXPERIMENT_SCHEMA_VERSION, receipt, sources, observations };
    });
  }

  async close(): Promise<void> {
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (pending) (await pending.catch(() => undefined))?.close();
  }
}

export const experimentRepository = new IndexedDBExperimentRepository();
