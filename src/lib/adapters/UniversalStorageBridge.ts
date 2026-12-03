import type { DataGovernanceMetadata, Product, PropertyValue, QuantityRecord } from '@/types/index';
import {
  LAB_RECORDS,
  OPEN_MARKET_RECORDS,
  PRODUCT_CATALOG,
  categoryIdFromText,
  categoryNameFromId,
} from '@/data/resinData';
import { PolymerDataValidator } from './PolymerDataValidator';
import { resolveCorePropertyKey } from '@/lib/quantityRecord';
import type { MaterialPropertyValue, MaterialRecord, MaterialPhysicsSpecs } from './types';

function normalizedRecordKey(record: Pick<MaterialRecord, 'grade' | 'manufacturer'>): string {
  // Preserve the tuple boundary even when either user-supplied label contains
  // separators. Normalization must not merge two different material identities.
  return JSON.stringify([record.grade.trim().toLowerCase(), record.manufacturer.trim().toLowerCase()]);
}

function finiteDisplayValue(value: unknown): string | number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 'UNKNOWN';
  if (typeof value === 'string') return value;
  return 'UNKNOWN';
}

function conditionDisplayValue(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function conservativeGovernance(record: MaterialRecord): DataGovernanceMetadata {
  if (record.governance) {
    return {
      ...record.governance,
      provenanceRefs: [...record.governance.provenanceRefs],
    };
  }
  return {
    sourceType: 'UNKNOWN',
    recordStatus: 'UNKNOWN',
    confidentiality: 'UNKNOWN',
    license: 'UNSPECIFIED',
    provenanceRefs: [],
  };
}

function quantityFromMaterialProperty(property: MaterialPropertyValue): QuantityRecord {
  return {
    raw: property.raw ?? {
      value: property.value,
      unit: property.unit,
      method: property.method,
      standard: property.standard,
      temperature: property.temperature,
      temp: property.temp,
      load: property.load,
      sampleId: property.sampleId,
      batchId: property.batchId,
      referenceId: property.referenceId,
      sourceUrl: property.sourceUrl,
    },
    canonical: property.canonical,
    status: property.status ?? 'UNKNOWN',
    reasonCodes: [...(property.reasonCodes ?? ['UNVALIDATED_LEGACY_PROPERTY'])],
    provenanceRefs: [...(property.provenanceRefs ?? [])],
  };
}

function materialToProductProperty(property: MaterialPropertyValue): PropertyValue {
  const quantity = quantityFromMaterialProperty(property);
  const displayValue = quantity.status === 'VALID' && quantity.canonical
    ? quantity.canonical.value
    : finiteDisplayValue(quantity.raw.value);
  return {
    value: displayValue,
    unit: quantity.canonical?.unit ?? quantity.raw.unit,
    method: quantity.raw.method,
    standard: quantity.raw.standard,
    temperature: quantity.raw.temperature ?? quantity.raw.temp ?? conditionDisplayValue(quantity.raw.conditions?.temperature),
    temp: typeof quantity.raw.temp === 'string' ? quantity.raw.temp : undefined,
    load: quantity.raw.load,
    sampleId: quantity.raw.sampleId,
    batchId: quantity.raw.batchId,
    referenceId: quantity.raw.referenceId,
    sourceUrl: quantity.raw.sourceUrl,
    provenanceRefs: quantity.provenanceRefs,
    quantity,
  };
}

function productToMaterialProperty(property: PropertyValue): MaterialPropertyValue {
  const quantity = property.quantity;
  if (quantity) {
    return {
      value: quantity.raw.value,
      unit: quantity.raw.unit,
      method: quantity.raw.method,
      standard: quantity.raw.standard,
      temperature: quantity.raw.temperature,
      temp: quantity.raw.temp,
      load: quantity.raw.load,
      sampleId: quantity.raw.sampleId,
      batchId: quantity.raw.batchId,
      referenceId: quantity.raw.referenceId,
      sourceUrl: quantity.raw.sourceUrl,
      raw: { ...quantity.raw, conditions: quantity.raw.conditions ? { ...quantity.raw.conditions } : undefined },
      canonical: quantity.canonical ? { ...quantity.canonical } : undefined,
      status: quantity.status,
      reasonCodes: [...quantity.reasonCodes],
      provenanceRefs: [...quantity.provenanceRefs],
    };
  }
  return {
    value: property.value,
    unit: property.unit,
    method: property.method,
    standard: property.standard,
    temperature: property.temperature,
    temp: property.temp,
    load: property.load,
    sampleId: property.sampleId,
    batchId: property.batchId,
    referenceId: property.referenceId,
    sourceUrl: property.sourceUrl,
    raw: {
      value: property.value,
      unit: property.unit,
      method: property.method,
      standard: property.standard,
      temperature: property.temperature,
      temp: property.temp,
      load: property.load,
      sampleId: property.sampleId,
      batchId: property.batchId,
      referenceId: property.referenceId,
      sourceUrl: property.sourceUrl,
    },
    // No quantity declaration exists yet; validation assigns its initial status.
    provenanceRefs: [...(property.provenanceRefs ?? [])],
  };
}

export class UniversalStorageBridge {
  private static readonly LAB_STORAGE_KEY = 'resindb_pro_my_lab_data';
  private static readonly OPEN_STORAGE_KEY = 'resindb_pro_open_market_data';

  /**
   * Read once without modifying persistent data. Keep the original records for
   * mutation and separate governed copies for display; never silently drop rows.
   * Only an absent key may select seed data. A corrupt/unreadable existing key
   * must block a mutation instead of being replaced with a display fallback.
   */
  private static readCollection(
    key: string,
    defaults: () => MaterialRecord[],
  ): { originals: MaterialRecord[]; cleaned: MaterialRecord[] } {
    const data = localStorage.getItem(key);
    const records: unknown = data === null ? defaults() : JSON.parse(data);
    if (!Array.isArray(records)) throw new Error('INVALID_STORED_MATERIAL_COLLECTION');
    const originals: MaterialRecord[] = [];
    const cleaned: MaterialRecord[] = [];
    for (const value of records) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('INVALID_STORED_MATERIAL_RECORD');
      }
      const record = value as MaterialRecord;
      const governed = PolymerDataValidator.validateAndClean(record);
      if (!governed) throw new Error('INVALID_STORED_MATERIAL_RECORD');
      originals.push(record);
      cleaned.push(governed);
    }
    return { originals, cleaned };
  }

  private static defaultOpenMarketRecords(): MaterialRecord[] {
    const merged: MaterialRecord[] = [];
    const seen = new Set<string>();
    for (const sourceRecord of OPEN_MARKET_RECORDS) {
      const key = normalizedRecordKey(sourceRecord);
      if (!seen.has(key)) {
        merged.push(sourceRecord);
        seen.add(key);
      }
    }
    for (const catalogRecord of PRODUCT_CATALOG.map((product) =>
      this.productToRecord(product, 'open_market'),
    )) {
      const key = normalizedRecordKey(catalogRecord);
      if (!seen.has(key)) {
        merged.push(catalogRecord);
        seen.add(key);
      }
    }
    return merged;
  }

  public static getLabRecords(options: { allowFallback?: boolean } = {}): MaterialRecord[] {
    try {
      return this.readCollection(this.LAB_STORAGE_KEY, () => LAB_RECORDS).cleaned;
    } catch (error) {
      if (options.allowFallback === false) throw error;
      // Legacy display recovery only: saving/deleting never calls this fallback.
      console.error('Failed to read lab records from storage:', error);
      return PolymerDataValidator.cleanBatch(LAB_RECORDS);
    }
  }

  private static preserveLabSourceFields(record: MaterialRecord, previous: MaterialRecord): MaterialRecord {
    // Product projections do not encode these source fields. Core quantities
    // and their aliases still belong entirely to the newly committed product.
    const unmapped = Object.fromEntries(Object.entries(previous.properties ?? {})
      .filter(([key]) => resolveCorePropertyKey(key) === null));
    return {
      ...record,
      batchNo: record.batchNo === undefined ? previous.batchNo : record.batchNo,
      description: record.description === undefined ? previous.description : record.description,
      properties: { ...unmapped, ...record.properties },
    };
  }

  public static saveLabRecord(
    record: MaterialRecord,
    options: { preserveUnmappedSourceFields?: boolean } = {},
  ): void {
    const validated = PolymerDataValidator.validateAndClean(record);
    if (!validated) throw new Error('INVALID_MATERIAL_RECORD');
    const { originals: records } = this.readCollection(this.LAB_STORAGE_KEY, () => LAB_RECORDS);
    const index = records.findIndex((candidate) => candidate.id === validated.id);
    if (index >= 0) records[index] = options.preserveUnmappedSourceFields
      ? this.preserveLabSourceFields(validated, records[index])
      : validated;
    else records.push(validated);
    localStorage.setItem(this.LAB_STORAGE_KEY, JSON.stringify(records));
  }

  public static deleteLabRecord(id: string): void {
    const { originals: records } = this.readCollection(this.LAB_STORAGE_KEY, () => LAB_RECORDS);
    if (!records.some((record) => record.id === id)) return;
    // Let persistence errors reach the caller; a failed deletion is not success.
    localStorage.setItem(
      this.LAB_STORAGE_KEY,
      JSON.stringify(records.filter((record) => record.id !== id)),
    );
  }

  public static replaceLabRecords(records: MaterialRecord[]): void {
    const validated = records.map((record) => {
      const cleaned = PolymerDataValidator.validateAndClean(record);
      if (!cleaned) throw new Error('INVALID_MATERIAL_RECORD');
      return cleaned;
    });
    // Preserve unreadable existing bytes instead of replacing a display fallback.
    const { originals } = this.readCollection(this.LAB_STORAGE_KEY, () => LAB_RECORDS);
    const previousById = new Map(originals.map((record) => [record.id, record]));
    const replacement = validated.map((record) => {
      const previous = previousById.get(record.id);
      return previous ? this.preserveLabSourceFields(record, previous) : record;
    });
    localStorage.setItem(this.LAB_STORAGE_KEY, JSON.stringify(replacement));
  }

  public static getOpenMarketRecords(): MaterialRecord[] {
    try {
      return this.readCollection(this.OPEN_STORAGE_KEY, () => this.defaultOpenMarketRecords()).cleaned;
    } catch (error) {
      console.error('Failed to read open market records from storage:', error);
      return PolymerDataValidator.cleanBatch(OPEN_MARKET_RECORDS);
    }
  }

  public static saveOpenMarketRecord(record: MaterialRecord): void {
    const validated = PolymerDataValidator.validateAndClean(record);
    if (!validated) throw new Error('INVALID_MATERIAL_RECORD');
    const { originals: records } = this.readCollection(
      this.OPEN_STORAGE_KEY, () => this.defaultOpenMarketRecords(),
    );
    const key = normalizedRecordKey(validated);
    const identityIndex = records.findIndex((candidate) => candidate.id === validated.id);
    const tupleIndex = records.findIndex((candidate) => normalizedRecordKey(candidate) === key);
    // A rename must not overwrite a different row or create duplicate IDs.
    // Reject before writing so the outcome never depends on collection order.
    if (identityIndex >= 0 && tupleIndex >= 0 && identityIndex !== tupleIndex) {
      throw new Error('CONFLICTING_MATERIAL_IDENTITY');
    }
    const index = identityIndex >= 0 ? identityIndex : tupleIndex;
    if (index >= 0) records[index] = validated;
    else records.push(validated);
    localStorage.setItem(this.OPEN_STORAGE_KEY, JSON.stringify(records));
  }

  public static findOpenMarketGrade(category: string, grade: string): MaterialRecord | null {
    const normalizedGrade = grade.toLowerCase().trim();
    if (!normalizedGrade) return null;
    const list = this.getOpenMarketRecords();
    const normalizedCategory = category.toLowerCase().trim();
    if (normalizedCategory) {
      const exactCategoryMatch = list.find(
        (record) =>
          record.grade.toLowerCase() === normalizedGrade &&
          record.category.toLowerCase() === normalizedCategory,
      );
      if (exactCategoryMatch) return exactCategoryMatch;
    }
    const exactGradeMatch = list.find((record) => record.grade.toLowerCase() === normalizedGrade);
    if (exactGradeMatch) return exactGradeMatch;
    return list.find((record) => {
      const candidate = record.grade.toLowerCase();
      return candidate.includes(normalizedGrade) || normalizedGrade.includes(candidate);
    }) ?? null;
  }

  public static recordToProduct(record: MaterialRecord): Product {
    const governed = PolymerDataValidator.validateAndClean(record) ?? record;
    const timestamp = Number.isFinite(governed.timestamp) ? governed.timestamp : Date.now();
    const date = new Date(timestamp).toISOString().split('T')[0];
    const properties: Record<string, PropertyValue> = {};
    const specs = governed.properties;
    if (specs.density) properties['密度'] = materialToProductProperty(specs.density);
    if (specs.mfr) properties['熔体质量流动速率'] = materialToProductProperty(specs.mfr);
    if (specs.tensileYield) properties['拉伸屈服应力'] = materialToProductProperty(specs.tensileYield);
    if (specs.flexuralModulus) properties['弯曲模量'] = materialToProductProperty(specs.flexuralModulus);
    if (specs.izodImpact) properties['悬臂梁缺口冲击强度'] = materialToProductProperty(specs.izodImpact);
    if (specs.charpyImpact) properties['简支梁缺口冲击强度'] = materialToProductProperty(specs.charpyImpact);
    return {
      id: governed.id,
      gradeName: governed.grade,
      manufacturer: governed.manufacturer,
      manufacturerId: governed.source === 'my_lab' ? 'm-exp-lab' : 'm-open-market',
      categoryIds: [categoryIdFromText(governed.category)],
      properties,
      createdAt: date,
      updatedAt: date,
      isExperimental: governed.source === 'my_lab',
      governance: conservativeGovernance(governed),
    };
  }

  public static productToRecord(
    product: Product,
    defaultSource: 'open_market' | 'my_lab' = 'open_market',
  ): MaterialRecord {
    const props = product.properties ?? {};
    const density = props['密度'] || props.Density || props.density;
    const mfr = props['熔体质量流动速率'] || props.MFR || props.mfr;
    const tensile = props['拉伸屈服应力'] || props.Tensile || props.tensileYield;
    const modulus = props['弯曲模量'] || props.Modulus || props.flexuralModulus;
    const izodImpact = props['悬臂梁缺口冲击强度'] || props['Izod Impact'] || props.izodImpact;
    const charpyImpact = props['简支梁缺口冲击强度'] || props['Charpy Impact'] || props.charpyImpact;
    const specs: MaterialPhysicsSpecs = {};
    if (density) specs.density = productToMaterialProperty(density);
    if (mfr) specs.mfr = productToMaterialProperty(mfr);
    if (tensile) specs.tensileYield = productToMaterialProperty(tensile);
    if (modulus) specs.flexuralModulus = productToMaterialProperty(modulus);
    if (izodImpact) specs.izodImpact = productToMaterialProperty(izodImpact);
    if (charpyImpact) specs.charpyImpact = productToMaterialProperty(charpyImpact);

    const createdTimestamp = product.createdAt ? Date.parse(product.createdAt) : Number.NaN;
    const source = product.isExperimental ? 'my_lab' : defaultSource;
    const record: MaterialRecord = {
      id: product.id,
      source,
      category: categoryNameFromId(product.categoryIds?.[0] || 'root_plastic'),
      grade: product.gradeName,
      manufacturer: product.manufacturer,
      properties: specs,
      timestamp: Number.isFinite(createdTimestamp) ? createdTimestamp : Date.now(),
      governance: product.governance
        ? { ...product.governance, provenanceRefs: [...product.governance.provenanceRefs] }
        : {
            sourceType: 'UNKNOWN',
            recordStatus: 'UNKNOWN',
            confidentiality: 'UNKNOWN',
            license: 'UNSPECIFIED',
            provenanceRefs: [],
          },
    };
    // Assign initial legacy status here; existing declared states remain governed.
    const governed = PolymerDataValidator.validateAndClean(record);
    if (!governed) throw new Error('INVALID_MATERIAL_RECORD');
    return governed;
  }
}
