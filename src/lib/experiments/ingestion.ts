import Papa from 'papaparse';
import { canonicalizeCoreProperty, parseFiniteReal, resolveCorePropertyKey } from '@/lib/quantityRecord';
import type { DataGovernanceMetadata, QuantityRecord, RawQuantity, ResinSourceType } from '@/types/index';
import { sha256Text, stableStringify } from './identity';
import {
  DEFAULT_EXPERIMENT_OPTIONS, EXPERIMENT_FIELDS, EXPERIMENT_LIMITS, EXPERIMENT_SCHEMA_VERSION,
  REQUIRED_EXPERIMENT_FIELDS,
  type ExperimentField, type ExperimentFieldMapping, type ExperimentIngestionOptions,
  type ExperimentIssue, type ExperimentObservation, type ExperimentPreview, type ParsedExperimentFile,
} from './types';

export const EXPERIMENT_CSV_TEMPLATE = 'batchId,sampleId,runId,replicate,property,value,unit,measurementId,method,temperature,load,instrumentId,measuredAt,gradeName,sourceType\n';
export const DEMO_EXPERIMENT_CSV = `${EXPERIMENT_CSV_TEMPLATE}SYNTHETIC-HT-001,PP-DEMO-01,RUN-01,1,density,905,kg/m³,D-001,ISO 1183-1,23 °C,,DEMO-DENSITY,2026-01-01T09:00:00Z,PP synthetic example,SYNTHETIC\nSYNTHETIC-HT-001,PP-DEMO-01,RUN-01,1,flexuralModulus,0.47,GPa,F-001,ISO 178,23 °C,,DEMO-MECHANICAL,2026-01-01T09:05:00Z,PP synthetic example,SYNTHETIC\nSYNTHETIC-HT-001,PP-DEMO-01,RUN-01,2,density,907,kg/m³,D-002,ISO 1183-1,23 °C,,DEMO-DENSITY,2026-01-01T09:10:00Z,PP synthetic example,SYNTHETIC\nSYNTHETIC-HT-001,PP-DEMO-01,RUN-01,2,flexuralModulus,475,MPa,F-002,ISO 178,23 °C,,DEMO-MECHANICAL,2026-01-01T09:15:00Z,PP synthetic example,SYNTHETIC\nSYNTHETIC-HT-001,PP-DEMO-02,RUN-02,1,mfr,6.5,g/10min,M-001,ISO 1133-1,,,DEMO-MFR,2026-01-01T10:00:00Z,PP synthetic example,SYNTHETIC\nSYNTHETIC-HT-001,PP-DEMO-02,RUN-02,1,meltingTemperature,165,°C,T-001,ISO 11357-3,,,DEMO-DSC,2026-01-01T10:10:00Z,PP synthetic example,SYNTHETIC\n`;

const KEY_ALIASES: Record<ExperimentField, readonly string[]> = {
  batchId: ['batchId', 'batch', 'batch_id', '批次', '批次编号', '批号'],
  sampleId: ['sampleId', 'sample', 'sample_id', '样品', '样品编号', '试样编号'],
  runId: ['runId', 'run', 'run_id', '运行编号', '实验编号', '试验编号'],
  replicate: ['replicate', 'repeat', 'replicate_id', '重复序号', '重复编号', '重复'],
  property: ['property', 'propertyName', 'property_name', '测量项', '属性', '性能', '指标'],
  value: ['value', 'rawValue', 'result', '测量值', '数值', '原始值'],
  unit: ['unit', 'units', '单位'],
  measurementId: ['measurementId', 'measurement_id', 'observationId', 'event_id', '测量编号', '观测编号'],
  method: ['method', 'standard', 'testMethod', '测试方法', '方法', '标准'],
  temperature: ['temperature', 'temp', '测试温度', '温度'],
  load: ['load', '测试载荷', '载荷', '负荷'],
  conditions: ['conditions', 'conditionsJSON', '测试条件', '条件'],
  instrumentId: ['instrumentId', 'instrument', '仪器', '仪器编号', '设备编号'],
  measuredAt: ['measuredAt', 'timestamp', 'measured_at', '测量时间', '测试时间'],
  gradeName: ['gradeName', 'grade', 'material', '牌号', '材料名称'],
  sourceType: ['sourceType', 'source_type', '来源类型', '数据类型'],
};

const PROPERTY_NAMES: Record<string, string> = {
  density: '密度', mfr: '熔体质量流动速率', tensileYield: '拉伸屈服应力',
  flexuralModulus: '弯曲模量', izodImpact: '悬臂梁缺口冲击强度', charpyImpact: '简支梁缺口冲击强度',
};
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const SOURCE_TYPES: readonly ResinSourceType[] = ['DEMO', 'SYNTHETIC', 'REFERENCE', 'MEASURED', 'IMPORTED', 'UNKNOWN'];
const normalizedHeader = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/[\s_-]/gu, '');

/** Exact aliases only: ambiguous headers require an explicit user mapping. */
export function inferExperimentMapping(headers: string[]): ExperimentFieldMapping {
  const mapping: ExperimentFieldMapping = {};
  for (const field of EXPERIMENT_FIELDS) {
    const aliases = new Set(KEY_ALIASES[field].map(normalizedHeader));
    const matches = headers.filter(header => aliases.has(normalizedHeader(header)));
    if (matches.length === 1) mapping[field] = matches[0];
  }
  return mapping;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function safeJSONCell(value: unknown, depth = 0): boolean {
  if (depth > 5) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.length <= EXPERIMENT_LIMITS.cellLength;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= EXPERIMENT_LIMITS.columns && value.every(item => safeJSONCell(item, depth + 1));
  if (!plainObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= EXPERIMENT_LIMITS.columns
    && entries.every(([key, item]) => key.length <= 256 && !FORBIDDEN_KEYS.has(key) && safeJSONCell(item, depth + 1));
}

function issue(fileName: string, code: string, message: string, rowNumber?: number, field?: string, severity: ExperimentIssue['severity'] = 'error'): ExperimentIssue {
  return { fileName, code, message, ...(rowNumber !== undefined ? { rowNumber } : {}), ...(field ? { field } : {}), severity };
}

/** Parse UTF-8 instrument exports; never infer units or coerce missing cells to zero. */
export async function parseExperimentSource(name: string, text: string): Promise<ParsedExperimentFile> {
  if (typeof name !== 'string' || !name.trim() || name.length > 512) throw new Error('INVALID_SOURCE_NAME');
  if (typeof text !== 'string') throw new Error('SOURCE_TEXT_REQUIRED');
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > EXPERIMENT_LIMITS.bytesPerFile) throw new Error('SOURCE_FILE_TOO_LARGE');
  const format = name.toLowerCase().endsWith('.json') ? 'json' : 'csv';
  if (!/\.(csv|json)$/iu.test(name)) throw new Error('UNSUPPORTED_SOURCE_FORMAT');
  const sha256 = await sha256Text(text);
  const file: ParsedExperimentFile = { id: sha256, name, format, sha256, byteLength, text, headers: [], rows: [], issues: [] };
  // UTF-8 BOM is part of the stored source and digest, but not part of a column name.
  const input = text.replace(/^\uFEFF/u, '');
  if (!input.trim()) {
    file.issues.push(issue(name, 'EMPTY_SOURCE', '文件为空 / Empty source file.'));
    return file;
  }

  if (format === 'json') {
    try {
      const document: unknown = JSON.parse(input);
      let records: unknown[];
      if (Array.isArray(document)) records = document;
      else if (plainObject(document) && document.schemaVersion === EXPERIMENT_SCHEMA_VERSION && Array.isArray(document.rows)) {
        records = document.rows;
        if (document.sourceType !== undefined) {
          if (!SOURCE_TYPES.includes(document.sourceType as ResinSourceType)) throw new Error('INVALID_SOURCE_TYPE');
          file.declaredSourceType = document.sourceType as ResinSourceType;
        }
      } else throw new Error('EXPECTED_ROWS_ENVELOPE_SCHEMA_V1');
      if (records.length > EXPERIMENT_LIMITS.rows) throw new Error('ROW_LIMIT_EXCEEDED');
      const headers = new Set<string>();
      for (const [index, record] of records.entries()) {
        if (!plainObject(record) || !safeJSONCell(record)) {
          file.issues.push(issue(name, 'INVALID_JSON_ROW', 'JSON 行必须为有限、扁平字段的对象 / Invalid JSON row.', index + 1));
          file.rows.push({ rowNumber: index + 1, values: {} });
          continue;
        }
        const keys = Object.keys(record);
        if (keys.some(key => !key.trim() || key.length > 256) || keys.length > EXPERIMENT_LIMITS.columns) {
          file.issues.push(issue(name, 'INVALID_HEADERS', '字段名为空或超出列限制 / Invalid field names.', index + 1));
          file.rows.push({ rowNumber: index + 1, values: {} });
          continue;
        }
        keys.forEach(key => headers.add(key));
        file.rows.push({ rowNumber: index + 1, values: record });
      }
      file.headers = [...headers];
    } catch (error) {
      file.issues.push(issue(name, 'INVALID_JSON', error instanceof Error ? error.message : 'INVALID_JSON'));
    }
  } else {
    let previousCursor = 0;
    let physicalLine = 1;
    let hasHeader = false;
    Papa.parse<string[]>(input, {
      skipEmptyLines: false,
      dynamicTyping: false,
      step(result, parser) {
        const rowNumber = physicalLine;
        const consumed = input.slice(previousCursor, result.meta.cursor);
        physicalLine += (consumed.match(/\r\n|\r|\n/gu) ?? []).length;
        previousCursor = result.meta.cursor;
        const cells = result.data;
        if (cells.every(cell => cell.trim() === '') && result.errors.length === 0) return;
        for (const error of result.errors) file.issues.push(issue(name, `CSV_${error.code}`, error.message, rowNumber));
        if (!hasHeader) {
          hasHeader = true;
          file.headers = cells;
          const normalized = cells.map(normalizedHeader);
          if (cells.some(cell => !cell.trim() || cell.length > 256 || FORBIDDEN_KEYS.has(cell.trim()))
            || new Set(normalized).size !== cells.length || cells.length > EXPERIMENT_LIMITS.columns) {
            file.issues.push(issue(name, 'INVALID_HEADERS', '表头重复、为空或超出列限制 / Duplicate, empty or excessive headers.', rowNumber));
            parser.abort();
          }
          return;
        }
        if (file.rows.length >= EXPERIMENT_LIMITS.rows) {
          file.issues.push(issue(name, 'ROW_LIMIT_EXCEEDED', '超过单批行数限制 / Row limit exceeded.', rowNumber));
          parser.abort();
          return;
        }
        if (cells.length !== file.headers.length) file.issues.push(issue(name, 'CSV_COLUMN_COUNT', '数据列数与表头不一致 / Row width does not match the header.', rowNumber));
        if (cells.some(cell => cell.length > EXPERIMENT_LIMITS.cellLength)) {
          file.issues.push(issue(name, 'CELL_TOO_LARGE', '单元格超出长度限制 / Cell length limit exceeded.', rowNumber));
          parser.abort();
          return;
        }
        file.rows.push({ rowNumber, values: Object.fromEntries(file.headers.map((header, column) => [header, cells[column] ?? ''])) });
      },
    });
  }
  if (file.headers.length > EXPERIMENT_LIMITS.columns) file.issues.push(issue(name, 'COLUMN_LIMIT_EXCEEDED', '超过列数限制 / Column limit exceeded.'));
  if (!file.rows.length && !file.issues.length) file.issues.push(issue(name, 'NO_DATA_ROWS', '没有数据行 / No data rows.'));
  // Built-in examples remain synthetic even after download, renaming and reimport.
  if (text === DEMO_EXPERIMENT_CSV) file.declaredSourceType = 'SYNTHETIC';
  return file;
}

function mappedValue(row: Record<string, unknown>, mapping: ExperimentFieldMapping, field: ExperimentField): unknown {
  const header = mapping[field];
  return header && Object.hasOwn(row, header) ? row[header] : undefined;
}

function optionalText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function validTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const [year, month, day, hour, minute, second] = [yearText, monthText, dayText, hourText, minuteText, secondText].map(Number);
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && hour < 24 && minute < 60 && second < 60 && Number.isFinite(Date.parse(value));
}

function requiredIdentity(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' && value.trim() && value.trim().length <= 256 && ![...value].some(character => character.charCodeAt(0) < 32)
    ? value.trim() : undefined;
}

function conditionsValue(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!plainObject(parsed) || !safeJSONCell(parsed)) throw new Error('INVALID_CONDITIONS_JSON');
  return parsed;
}

function optionsValid(options: ExperimentIngestionOptions): boolean {
  return ['IMPORTED', 'MEASURED', 'SYNTHETIC'].includes(options.sourceType)
    && ['PUBLIC', 'INTERNAL', 'RESTRICTED', 'UNKNOWN'].includes(options.confidentiality)
    && typeof options.license === 'string' && options.license.trim().length > 0 && options.license.length <= 1024;
}

async function buildObservation(file: ParsedExperimentFile, row: ParsedExperimentFile['rows'][number], mapping: ExperimentFieldMapping, options: ExperimentIngestionOptions): Promise<{ observation?: ExperimentObservation; issues: ExperimentIssue[] }> {
  const issues: ExperimentIssue[] = [];
  const get = (field: ExperimentField) => mappedValue(row.values, mapping, field);
  const batchId = requiredIdentity(get('batchId'));
  const sampleId = requiredIdentity(get('sampleId'));
  const runId = requiredIdentity(get('runId'));
  const sourceProperty = requiredIdentity(get('property'));
  const replicate = parseFiniteReal(get('replicate'));
  for (const [field, value] of Object.entries({ batchId, sampleId, runId, property: sourceProperty })) {
    if (!value) issues.push(issue(file.name, 'MISSING_IDENTITY', '缺少有效的测量身份字段 / Missing or invalid observation identity.', row.rowNumber, field));
  }
  if (replicate === null || !Number.isSafeInteger(replicate) || replicate < 1) issues.push(issue(file.name, 'INVALID_REPLICATE', '重复序号必须是正整数 / Replicate must be a positive integer.', row.rowNumber, 'replicate'));
  for (const field of ['measurementId', 'gradeName', 'instrumentId', 'measuredAt', 'unit', 'method', 'temperature', 'load', 'sourceType'] as const) {
    const value = get(field);
    const stringOnly = ['measuredAt', 'unit', 'method', 'sourceType'].includes(field);
    const numericAllowed = field === 'temperature' || field === 'load' ? Number.isFinite(value) : Number.isSafeInteger(value);
    if (value !== undefined && value !== null && typeof value !== 'string' && (stringOnly || typeof value !== 'number' || !numericAllowed)) {
      issues.push(issue(file.name, 'INVALID_FIELD_TYPE', '字段应为文本或有限数值 / Expected text or a finite number.', row.rowNumber, field));
    }
  }
  const measuredAt = optionalText(get('measuredAt'));
  if (measuredAt && !validTimestamp(measuredAt)) {
    issues.push(issue(file.name, 'INVALID_TIMESTAMP', '时间须使用带时区的 ISO 8601 格式 / Timestamp requires ISO 8601 with timezone.', row.rowNumber, 'measuredAt'));
  }
  let conditions: Record<string, unknown> | undefined;
  try { conditions = conditionsValue(get('conditions')); }
  catch { issues.push(issue(file.name, 'INVALID_CONDITIONS', '条件须为 JSON 对象 / Conditions must be a JSON object.', row.rowNumber, 'conditions')); }
  const rowSourceType = optionalText(get('sourceType')) as ResinSourceType | undefined;
  if (rowSourceType && !SOURCE_TYPES.includes(rowSourceType)) issues.push(issue(file.name, 'INVALID_SOURCE_TYPE', '来源类型不在支持列表中 / Unsupported source type.', row.rowNumber, 'sourceType'));
  if (issues.length || !batchId || !sampleId || !runId || !sourceProperty || replicate === null) return { issues };

  const coreKey = resolveCorePropertyKey(sourceProperty);
  const property = coreKey ? PROPERTY_NAMES[coreKey] : sourceProperty;
  const measurementId = optionalText(get('measurementId'));
  const gradeName = optionalText(get('gradeName'));
  const instrumentId = optionalText(get('instrumentId'));
  const identityKey = stableStringify([batchId, sampleId, runId, replicate, coreKey ?? sourceProperty, measurementId ?? null]);
  const provenanceRefs = [`sha256:${file.sha256}#row=${row.rowNumber}`, `source:${file.name}`, `experiment-run:${runId}`];
  const raw: RawQuantity = {
    value: get('value'), sampleId, batchId,
    ...(get('unit') !== undefined ? { unit: String(get('unit') ?? '') } : {}),
    ...(get('method') !== undefined ? { method: String(get('method') ?? '') } : {}),
    ...(get('temperature') !== undefined && get('temperature') !== null ? { temperature: get('temperature') as string | number } : {}),
    ...(get('load') !== undefined && get('load') !== null ? { load: get('load') as string | number } : {}),
    ...(conditions ? { conditions } : {}),
  };
  let quantity: QuantityRecord = canonicalizeCoreProperty(property, raw, provenanceRefs);
  // The core contract treats some malformed text as UNKNOWN. The ingestion
  // layer preserves it in quarantine and explicitly records the numeric error.
  if (parseFiniteReal(raw.value) === null) {
    quantity = { raw, status: 'INVALID', reasonCodes: [...new Set([...quantity.reasonCodes, 'INVALID_NUMERIC_VALUE'])], provenanceRefs };
  }
  // Source declarations are retained; a UI choice cannot promote synthetic data.
  const declarations = [file.declaredSourceType, rowSourceType].filter((type): type is ResinSourceType => type !== undefined);
  const sourceType = options.sourceType === 'SYNTHETIC' || declarations.includes('SYNTHETIC')
    ? 'SYNTHETIC' : declarations.includes('DEMO') ? 'DEMO'
      : new Set(declarations).size > 1 ? 'UNKNOWN' : declarations[0] ?? options.sourceType;
  const governance: DataGovernanceMetadata = {
    sourceType, recordStatus: sourceType === 'SYNTHETIC' || sourceType === 'DEMO' ? sourceType : 'NOT_FOR_RELEASE',
    confidentiality: options.confidentiality, license: options.license.trim(), provenanceRefs,
  };
  if (quantity.status !== 'VALID') for (const code of quantity.reasonCodes) {
    issues.push(issue(file.name, code, '已隔离；保留原始值与原因 / Quarantined; raw value and reason retained.', row.rowNumber, 'value', 'warning'));
  }
  const semanticPayload = { identityKey, property, raw, gradeName, instrumentId, measuredAt, governance: { ...governance, provenanceRefs: [] } };
  const [identityHash, contentHash] = await Promise.all([sha256Text(identityKey), sha256Text(stableStringify(semanticPayload))]);
  return {
    observation: {
      id: `obs:${identityHash}`, identityKey, contentHash, batchId, sampleId, runId, replicate, property, sourceProperty,
      ...(measurementId ? { measurementId } : {}), ...(gradeName ? { gradeName } : {}), ...(instrumentId ? { instrumentId } : {}), ...(measuredAt ? { measuredAt } : {}),
      quantity, rawRow: row.values, source: { fileId: file.id, fileName: file.name, sha256: file.sha256, rowNumber: row.rowNumber }, governance,
    },
    issues,
  };
}

export async function prepareExperimentPreview(
  files: ParsedExperimentFile[],
  mappings: Record<string, ExperimentFieldMapping>,
  options: ExperimentIngestionOptions = DEFAULT_EXPERIMENT_OPTIONS,
  onProgress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ExperimentPreview> {
  if (files.length === 0 || files.length > EXPERIMENT_LIMITS.files) throw new Error('INVALID_FILE_COUNT');
  if (!optionsValid(options)) throw new Error('INVALID_INGESTION_OPTIONS');
  const totalRows = files.reduce((sum, file) => sum + file.rows.length, 0);
  if (totalRows > EXPERIMENT_LIMITS.rows) throw new Error('BATCH_ROW_LIMIT_EXCEEDED');
  if (files.reduce((sum, file) => sum + file.byteLength, 0) > EXPERIMENT_LIMITS.totalBytes) throw new Error('BATCH_SIZE_LIMIT_EXCEEDED');
  const observations: ExperimentObservation[] = [];
  const issues: ExperimentIssue[] = [];
  const seen = new Map<string, ExperimentObservation>();
  let duplicateRows = 0;
  let rejectedRows = 0;
  let processed = 0;
  for (const file of files) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const mapping = mappings[file.id] ?? {};
    const fileIssues = [...file.issues];
    const mappedHeaders = Object.entries(mapping).filter(([, header]) => header);
    for (const field of REQUIRED_EXPERIMENT_FIELDS) if (!mapping[field]) fileIssues.push(issue(file.name, 'MISSING_MAPPING', '请映射必需字段 / Map the required field.', undefined, field));
    for (const [field, header] of mappedHeaders) if (!file.headers.includes(header!)) fileIssues.push(issue(file.name, 'UNKNOWN_MAPPING_HEADER', '所选列不存在 / Mapped column is missing.', undefined, field));
    if (new Set(mappedHeaders.map(([, header]) => header)).size !== mappedHeaders.length) fileIssues.push(issue(file.name, 'DUPLICATE_MAPPING', '一个源列不能用于多个目标字段 / A source column may map to only one field.'));
    issues.push(...fileIssues);
    if (fileIssues.some(item => item.severity === 'error')) {
      rejectedRows += file.rows.length;
      processed += file.rows.length;
      onProgress?.(processed, totalRows);
      continue;
    }
    // A bounded set of crypto operations avoids a promise per row for all 50k
    // records while keeping hashing and validation off the UI thread.
    for (let offset = 0; offset < file.rows.length; offset += 128) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const chunk = file.rows.slice(offset, offset + 128);
      const results = await Promise.all(chunk.map(row => buildObservation(file, row, mapping, options)));
      for (const result of results) {
        issues.push(...result.issues);
        const observation = result.observation;
        if (!observation) { rejectedRows += 1; continue; }
        const previous = seen.get(observation.id);
        if (previous) {
          if (previous.contentHash === observation.contentHash) duplicateRows += 1;
          else {
            rejectedRows += 1;
            issues.push(issue(file.name, 'OBSERVATION_IDENTITY_CONFLICT', '相同测量身份对应不同内容 / Same observation identity has different content.', observation.source.rowNumber));
          }
        } else {
          seen.set(observation.id, observation);
          observations.push(observation);
        }
      }
      processed += chunk.length;
      onProgress?.(processed, totalRows);
    }
  }
  const validRows = observations.filter(observation => observation.quantity.status === 'VALID').length;
  return {
    schemaVersion: EXPERIMENT_SCHEMA_VERSION, files, mappings, options: { ...options }, observations, issues, totalRows,
    validRows, quarantinedRows: observations.length - validRows, duplicateRows, rejectedRows,
    canCommit: observations.length > 0 && !issues.some(item => item.severity === 'error'),
  };
}
