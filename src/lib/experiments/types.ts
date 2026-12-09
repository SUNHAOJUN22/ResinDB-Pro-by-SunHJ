import type { DataGovernanceMetadata, Product, QuantityRecord, ResinSourceType } from '@/types/index';

export const EXPERIMENT_SCHEMA_VERSION = 1 as const;
export const EXPERIMENT_LIMITS = Object.freeze({ files: 20, bytesPerFile: 20 * 1024 * 1024, totalBytes: 40 * 1024 * 1024, rows: 50_000, columns: 64, cellLength: 16_384 });

export const EXPERIMENT_FIELDS = ['batchId', 'sampleId', 'runId', 'replicate', 'property', 'value', 'unit', 'measurementId', 'method', 'temperature', 'load', 'conditions', 'instrumentId', 'measuredAt', 'gradeName', 'sourceType'] as const;
export type ExperimentField = typeof EXPERIMENT_FIELDS[number];
export const REQUIRED_EXPERIMENT_FIELDS: readonly ExperimentField[] = ['batchId', 'sampleId', 'runId', 'replicate', 'property', 'value'];
export type ExperimentFieldMapping = Partial<Record<ExperimentField, string>>;

export interface ExperimentIssue {
  severity: 'error' | 'warning';
  code: string;
  fileName: string;
  rowNumber?: number;
  field?: string;
  message: string;
}

export interface ExperimentSource {
  id: string;
  name: string;
  format: 'csv' | 'json';
  sha256: string;
  byteLength: number;
  /** Exact decoded UTF-8 input, including a BOM when present. */
  text: string;
  declaredSourceType?: ResinSourceType;
}

export interface ParsedExperimentFile extends ExperimentSource {
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, unknown> }>;
  issues: ExperimentIssue[];
}

export interface ExperimentIngestionOptions {
  sourceType: 'IMPORTED' | 'MEASURED' | 'SYNTHETIC';
  confidentiality: DataGovernanceMetadata['confidentiality'];
  license: string;
}

export const DEFAULT_EXPERIMENT_OPTIONS: ExperimentIngestionOptions = { sourceType: 'IMPORTED', confidentiality: 'INTERNAL', license: 'UNKNOWN' };

export interface ExperimentObservation {
  id: string;
  identityKey: string;
  contentHash: string;
  batchId: string;
  sampleId: string;
  runId: string;
  replicate: number;
  property: string;
  sourceProperty: string;
  measurementId?: string;
  gradeName?: string;
  instrumentId?: string;
  measuredAt?: string;
  quantity: QuantityRecord;
  rawRow: Record<string, unknown>;
  source: { fileId: string; fileName: string; sha256: string; rowNumber: number };
  governance: DataGovernanceMetadata;
}

export interface ExperimentPreview {
  schemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
  files: ParsedExperimentFile[];
  mappings: Record<string, ExperimentFieldMapping>;
  options: ExperimentIngestionOptions;
  observations: ExperimentObservation[];
  issues: ExperimentIssue[];
  totalRows: number;
  validRows: number;
  quarantinedRows: number;
  duplicateRows: number;
  rejectedRows: number;
  canCommit: boolean;
}

export interface ExperimentAssessment {
  newRows: number;
  duplicateRows: number;
  conflicts: Array<{ observationId: string; fileName: string; rowNumber: number }>;
}

export interface ExperimentImportReceipt {
  id: string;
  schemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
  createdAt: string;
  files: Array<Omit<ExperimentSource, 'text'>>;
  mappings: Record<string, ExperimentFieldMapping>;
  options: ExperimentIngestionOptions;
  observationIds: string[];
  totalRows: number;
  addedRows: number;
  duplicateRows: number;
  validRows: number;
  quarantinedRows: number;
  issues: ExperimentIssue[];
}

export interface ExperimentArchive {
  schemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
  receipt: ExperimentImportReceipt;
  sources: ExperimentSource[];
  observations: ExperimentObservation[];
}

export interface ExperimentProjection {
  products: Product[];
  excludedObservationIds: string[];
  issues: string[];
}

export interface ExperimentRepository {
  assess(observations: readonly ExperimentObservation[]): Promise<ExperimentAssessment>;
  commit(preview: ExperimentPreview): Promise<ExperimentImportReceipt>;
  listImports(limit?: number): Promise<ExperimentImportReceipt[]>;
  readImport(id: string): Promise<ExperimentArchive>;
  close(): Promise<void>;
}
