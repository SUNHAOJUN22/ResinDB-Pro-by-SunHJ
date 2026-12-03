import { beforeEach, describe, expect, it } from 'vitest';
import type { MaterialRecord } from '@/lib/adapters/types';
import { UniversalStorageBridge } from '@/lib/adapters/UniversalStorageBridge';

const OPEN_KEY = 'resindb_pro_open_market_data';

function record(id: string, grade: string, manufacturer: string): MaterialRecord {
  return {
    id, grade, manufacturer, source: 'open_market', category: 'PP',
    properties: { density: { value: 0.91, unit: 'g/cm³' } },
    timestamp: Date.parse('2026-01-01'),
  };
}

describe('open-market compound identity boundaries', () => {
  beforeEach(() => localStorage.setItem(OPEN_KEY, '[]'));

  it.each([false, true])('retains distinct grade/manufacturer tuples containing separators, reversed=%s', reverse => {
    const rows = [
      record('synthetic-a', 'Series::Variant', 'Maker'),
      record('synthetic-b', 'Series', 'Variant::Maker'),
    ];
    for (const row of reverse ? [...rows].reverse() : rows) UniversalStorageBridge.saveOpenMarketRecord(row);
    const saved = UniversalStorageBridge.getOpenMarketRecords();
    expect(saved).toHaveLength(2);
    for (const row of rows) {
      expect(saved.find(item => item.id === row.id)).toMatchObject({
        grade: row.grade, manufacturer: row.manufacturer, source: row.source,
      });
    }
  });

  it('still replaces case and whitespace variants of the same tuple', () => {
    UniversalStorageBridge.saveOpenMarketRecord(record('synthetic-a', ' Series::Variant ', ' Maker '));
    UniversalStorageBridge.saveOpenMarketRecord(record('synthetic-b', 'series::variant', 'maker'));
    expect(UniversalStorageBridge.getOpenMarketRecords()).toHaveLength(1);
    expect(UniversalStorageBridge.getOpenMarketRecords()[0].id).toBe('synthetic-b');
  });

  it('still updates an existing explicit identity when its labels change', () => {
    UniversalStorageBridge.saveOpenMarketRecord(record('synthetic-a', 'Original', 'Maker'));
    UniversalStorageBridge.saveOpenMarketRecord(record('synthetic-a', 'Changed::Grade', 'Changed Maker'));
    const saved = UniversalStorageBridge.getOpenMarketRecords();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: 'synthetic-a', grade: 'Changed::Grade', manufacturer: 'Changed Maker' });
  });

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])('rejects an edit that collides with another identity, reversed=%s normalized=%s', (reverse, normalize) => {
    const rows = [record('synthetic-a', 'Alpha', 'Maker'), record('synthetic-b', 'Beta', 'Maker')];
    for (const row of reverse ? [...rows].reverse() : rows) UniversalStorageBridge.saveOpenMarketRecord(row);
    const before = localStorage.getItem(OPEN_KEY);
    const conflicting = record('synthetic-b', normalize ? ' ALPHA ' : 'Alpha', normalize ? ' maker ' : 'Maker');
    expect(() => UniversalStorageBridge.saveOpenMarketRecord(conflicting)).toThrow('CONFLICTING_MATERIAL_IDENTITY');
    expect(localStorage.getItem(OPEN_KEY)).toBe(before);
    expect(UniversalStorageBridge.getOpenMarketRecords().map(row => row.id).sort())
      .toEqual(['synthetic-a', 'synthetic-b']);
  });
});
