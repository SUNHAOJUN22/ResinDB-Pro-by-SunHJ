import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Papa from 'papaparse';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportModal } from '@/components/modals/ImportModal';
import { LanguageProvider } from '@/contexts/LanguageContext';
import type { Product } from '@/types/index';

const product = (id: string, gradeName: string): Product => ({
  id, gradeName, manufacturer: 'Lab', manufacturerId: 'lab', categoryIds: [],
  createdAt: '2026-12-03', updatedAt: '2026-12-03',
  properties: { density: { value: 0.95, unit: 'g/cm³' } },
});

function preview(incoming: Product[], existing: Product[], policy: string) {
  const onImport = vi.fn().mockResolvedValue(true);
  render(<LanguageProvider><ImportModal isOpen onClose={vi.fn()} onImport={onImport} allProducts={existing} /></LanguageProvider>);
  fireEvent.click(screen.getByRole('button', { name: '📋 Paste a table' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Table to import' }), {
    target: { value: Papa.unparse(incoming.map(record => ({ Grade: record.gradeName, RecordJSON: JSON.stringify(record) }))) },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Parse table' }));
  fireEvent.click(screen.getByRole('radio', { name: new RegExp(policy) }));
  fireEvent.click(screen.getByRole('button', { name: 'Prepare import preview' }));
  return onImport;
}

beforeEach(() => { localStorage.clear(); localStorage.setItem('resindb-language', 'en'); });
afterEach(cleanup);

describe('structured import identity ambiguity', () => {
  it.each([false, true])('rejects an ambiguous manual grade, reversed=%s', reversed => {
    const records = [product('id-a', 'Shared'), product('id-b', 'Shared')];
    const onImport = vi.fn().mockResolvedValue(true);
    render(<LanguageProvider><ImportModal isOpen onClose={vi.fn()} onImport={onImport} allProducts={reversed ? [...records].reverse() : records} /></LanguageProvider>);
    fireEvent.click(screen.getByRole('button', { name: /Enter one record/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Grade name' }), { target: { value: 'Shared' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Density' }), { target: { value: '0.95' } });
    fireEvent.click(screen.getByRole('button', { name: 'Prepare one record for review' }));
    expect(screen.queryByText('Import preview')).toBeNull();
    expect(screen.getByText(/identity.*conflict|conflict.*identity/i)).toBeTruthy();
    expect(onImport).not.toHaveBeenCalled();
  });

  it.each([
    ['Merge properties', false], ['Merge properties', true],
    ['Replace record', false], ['Replace record', true],
  ] as const)('rejects conflicting ID and grade with %s, reversed=%s', (policy, reversed) => {
    const original = [product('id-a', 'Grade-A'), product('id-b', 'Grade-B')];
    const records = reversed ? [...original].reverse() : original;
    const before = JSON.stringify(records);
    const onImport = preview([product('id-a', 'Grade-B')], records, policy);
    expect(screen.queryByText('Import preview')).toBeNull();
    expect(screen.getByText(/identity.*conflict|conflict.*identity/i)).toBeTruthy();
    expect(onImport).not.toHaveBeenCalled();
    expect(JSON.stringify(records)).toBe(before);
  });

  it.each(['Merge properties', 'Replace record'])('rejects staged identity conflicts with %s', policy => {
    const onImport = preview([
      product('id-a', 'Grade-A'), product('id-b', 'Grade-B'), product('id-a', 'Grade-B'),
    ], [], policy);
    expect(screen.queryByText('Import preview')).toBeNull();
    expect(screen.getByText(/identity.*conflict|conflict.*identity/i)).toBeTruthy();
    expect(onImport).not.toHaveBeenCalled();
  });

  it.each(['Merge properties', 'Replace record'])('allows an unambiguous same-ID rename with %s', policy => {
    preview([product('id-a', 'Renamed')], [product('id-a', 'Grade-A')], policy);
    expect(screen.getByText('Import preview')).toBeTruthy();
    expect(screen.getByText('Renamed')).toBeTruthy();
  });

  it.each(['Merge properties', 'Replace record'])('selects the explicit ID among intentionally duplicated grades with %s', async policy => {
    const existing = [product('id-b', 'Shared'), product('id-a', 'Shared')];
    const onImport = preview([product('id-a', 'Shared')], existing, policy);
    fireEvent.click(screen.getByRole('button', { name: /Confirm and merge\/import/ }));
    await waitFor(() => expect(onImport).toHaveBeenCalledOnce());
    expect(onImport.mock.calls[0][0]).toHaveLength(1);
    expect(onImport.mock.calls[0][0][0].id).toBe('id-a');
  });

  it.each(['Merge properties', 'Replace record'])('rejects an ambiguous grade without a known ID with %s', policy => {
    preview([product('new-id', 'Shared')], [product('id-a', 'Shared'), product('id-b', 'Shared')], policy);
    expect(screen.queryByText('Import preview')).toBeNull();
    expect(screen.getByText(/identity.*conflict|conflict.*identity/i)).toBeTruthy();
  });

  it('keeps a new independent identity when the user explicitly selects keep as new', async () => {
    const existing = [product('id-a', 'Grade-A'), product('id-b', 'Grade-B')];
    const before = JSON.stringify(existing);
    const onImport = preview([product('id-a', 'Grade-B')], existing, 'Keep as a new record');
    fireEvent.click(screen.getByRole('button', { name: /Confirm and merge\/import/ }));
    await waitFor(() => expect(onImport).toHaveBeenCalledOnce());
    expect(onImport.mock.calls[0][0]).toHaveLength(1);
    expect(['id-a', 'id-b']).not.toContain(onImport.mock.calls[0][0][0].id);
    expect(JSON.stringify(existing)).toBe(before);
  });

  it.each(['Merge properties', 'Replace record'])('uses the staged rename instead of the stale stored grade with %s', async policy => {
    const onImport = preview([
      product('id-a', 'Renamed'), product('id-c', 'Grade-A'),
    ], [product('id-a', 'Grade-A')], policy);
    fireEvent.click(screen.getByRole('button', { name: /Confirm and merge\/import/ }));
    await waitFor(() => expect(onImport).toHaveBeenCalledOnce());
    expect(onImport.mock.calls[0][0].map((item: Product) => [item.id, item.gradeName])).toEqual([
      ['id-a', 'Renamed'], ['id-c', 'Grade-A'],
    ]);
  });
});
