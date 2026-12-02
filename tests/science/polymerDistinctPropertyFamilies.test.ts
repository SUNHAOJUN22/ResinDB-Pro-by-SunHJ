import { beforeEach, describe, expect, it } from 'vitest';
import type { MaterialPhysicsSpecs, MaterialPropertyValue, MaterialRecord } from '@/lib/adapters/types';
import { PolymerDataValidator } from '@/lib/adapters/PolymerDataValidator';
import { UniversalStorageBridge } from '@/lib/adapters/UniversalStorageBridge';

const density: MaterialPropertyValue = { value: 0.91, unit: 'g/cm³' };
const mfr: MaterialPropertyValue = {
  value: 3, unit: 'g/10min', method: 'declared MFR method', temp: '230℃', load: '2.16kg',
};

function material(properties: MaterialPhysicsSpecs): MaterialRecord {
  return {
    id: 'synthetic-family-count', source: 'my_lab', category: 'PP',
    grade: 'Synthetic family-count regression', manufacturer: 'Synthetic fixture',
    timestamp: Date.parse('2026-01-01'), properties,
    governance: {
      sourceType: 'SYNTHETIC', recordStatus: 'NOT_FOR_RELEASE', confidentiality: 'INTERNAL',
      license: 'UNSPECIFIED', provenanceRefs: ['SYNTHETIC-FAMILY-COUNT'],
    },
  };
}

const aliasCases: Array<[string, string, string, MaterialPropertyValue]> = [
  ['density', 'density', '密度', density],
  ['MFR', 'mfr', '熔体质量流动速率', mfr],
  ['tensile', 'tensileYield', '拉伸屈服应力', { value: 30, unit: 'MPa', method: 'declared tensile method' }],
  ['flexural modulus', 'flexuralModulus', '弯曲模量', { value: 1200, unit: 'MPa', method: 'declared flexural method' }],
  ['Izod', 'izodImpact', '悬臂梁缺口冲击强度', { value: 7, unit: 'kJ/m²', standard: 'ISO 180' }],
  ['Charpy', 'charpyImpact', '简支梁缺口冲击强度', { value: 8, unit: 'kJ/m²', standard: 'ISO 179-1' }],
];

describe('distinct core-property families in material validation', () => {
  beforeEach(() => localStorage.clear());

  it.each(aliasCases)('keeps repeated %s aliases at HOLD and preserves each raw declaration', (_family, key, alias, value) => {
    const source = material({ [key]: { ...value }, [alias]: { ...value } });
    const original = structuredClone(source);
    const result = PolymerDataValidator.validateAndClean(source);
    expect(result?.properties[key]?.status).toBe('VALID');
    expect(result?.properties[alias]?.status).toBe('VALID');
    expect(result?.validationStatus).toBe('HOLD');
    expect(result?.validationReasonCodes).toContain('INSUFFICIENT_VALID_CORE_PROPERTIES');
    expect(result?.properties[key]?.raw?.value).toEqual(value.value);
    expect(result?.properties[alias]?.raw?.value).toEqual(value.value);
    expect(source).toEqual(original);
  });

  it('counts equivalent units and normalized spellings as one family through storage', () => {
    localStorage.setItem('resindb_pro_my_lab_data', '[]');
    UniversalStorageBridge.saveLabRecord(material({
      density, ' Density ': { value: 910, unit: 'kg/m³' }, 'ＤＥＮＳＩＴＹ': density,
    }));
    const [stored] = UniversalStorageBridge.getLabRecords({ allowFallback: false });
    expect(stored.validationStatus).toBe('HOLD');
    expect(stored.properties[' Density ']?.raw?.value).toBe(910);
    expect(stored.properties[' Density ']?.canonical?.value).toBeCloseTo(0.91);
    expect(Object.keys(stored.properties)).toHaveLength(3);
  });

  it('still admits two distinct valid families even when one has aliases', () => {
    const result = PolymerDataValidator.validateAndClean(material({ density, 密度: density, mfr }));
    expect(result?.validationStatus).toBe('VALID');
    expect(result?.validationReasonCodes).not.toContain('INSUFFICIENT_VALID_CORE_PROPERTIES');
  });

  it('keeps independent Izod and Charpy contracts distinct', () => {
    const result = PolymerDataValidator.validateAndClean(material({
      'Izod Impact': { value: 7, unit: 'kJ/m²', standard: 'ISO 180' },
      'Charpy Impact': { value: 8, unit: 'kJ/m²', standard: 'ISO 179-1' },
    }));
    expect(result?.validationStatus).toBe('VALID');
  });

  it('keeps INVALID precedence when another alias and a second family are valid', () => {
    const result = PolymerDataValidator.validateAndClean(material({
      density, 密度: { value: 9, unit: 'g/cm³' }, mfr,
    }));
    expect(result?.validationStatus).toBe('INVALID');
    expect(result?.properties['密度']?.raw?.value).toBe(9);
    expect(result?.validationReasonCodes).toContain('density:OUTSIDE_SUPPORTED_PHYSICAL_RANGE');
  });
});
