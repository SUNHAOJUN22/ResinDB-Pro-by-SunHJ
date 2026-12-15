import type { Product } from '@/types';

/** A deterministic teaching surface. Never inserted into IndexedDB or sent to Q&A. */
export const designExample: Product[] = Array.from({ length: 11 }, (_, index) => {
  const fraction = 10 + 3 * index;
  return {
    id: 'synthetic-blend-' + index, gradeName: 'PP/SEBS ' + index, categoryIds: [],
    manufacturerId: '', manufacturer: '', createdAt: '', updatedAt: '',
    governance: { sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL',
      provenanceRefs: ['resindb:teaching-surface:v1'], license: 'DEMO' },
    properties: {
      PP: { value: 100 - fraction, unit: 'wt%' },
      SEBS: { value: fraction, unit: 'wt%' },
      弯曲模量: { value: 1200 - 18 * fraction, unit: 'MPa', method: 'SYNTHETIC' },
      '冲击响应 / Impact response': { value: 35 - 0.04 * (fraction - 31) ** 2, unit: 'kJ/m²', method: 'SYNTHETIC' },
    },
  };
});
