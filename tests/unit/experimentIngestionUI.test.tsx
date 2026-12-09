import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/contexts/LanguageContext';
import type { Product } from '@/types/index';
import type { ExperimentArchive, ExperimentImportReceipt, ExperimentObservation, ExperimentPreview, ParsedExperimentFile } from '@/lib/experiments/types';

const services = vi.hoisted(() => ({
  parse: vi.fn(), prepare: vi.fn(), assess: vi.fn(), commit: vi.fn(), listImports: vi.fn(), readImport: vi.fn(), project: vi.fn(),
}));
vi.mock('@/lib/experiments/ingestion', () => ({
  DEMO_EXPERIMENT_CSV: 'batchId,sampleId,runId,replicate,property,value,unit\nB,S,R,1,density,900,kg/m³',
  EXPERIMENT_CSV_TEMPLATE: 'batchId,sampleId,runId,replicate,property,value,unit\n',
  inferExperimentMapping: (headers: string[]) => Object.fromEntries(headers.map(header => [header, header])),
}));
vi.mock('@/lib/experiments/workerClient', () => ({ runExperimentFileParsing: services.parse, runExperimentPreparation: services.prepare }));
vi.mock('@/lib/experiments/repository', () => ({ experimentRepository: { assess: services.assess, commit: services.commit, listImports: services.listImports, readImport: services.readImport } }));
vi.mock('@/lib/experiments/projection', () => ({ projectExperimentObservations: services.project }));
import { ExperimentIngestionModal } from '@/components/modals/ExperimentIngestionModal';

const file: ParsedExperimentFile = {
  id: 'source-1', name: 'synthetic-experiment-demo.csv', format: 'csv', sha256: 'a'.repeat(64), byteLength: 100,
  text: 'batchId,sampleId,runId,replicate,property,value,unit\nB,S,R,1,density,900,kg/m³',
  headers: ['batchId', 'sampleId', 'runId', 'replicate', 'property', 'value', 'unit'],
  rows: [{ rowNumber: 2, values: { batchId: 'B', sampleId: 'S', runId: 'R', replicate: '1', property: 'density', value: '900', unit: 'kg/m³' } }], issues: [],
};
const observation: ExperimentObservation = {
  id: 'observation-1', identityKey: 'identity-1', contentHash: 'b'.repeat(64), batchId: 'B', sampleId: 'S', runId: 'R', replicate: 1,
  property: '密度', sourceProperty: 'density', quantity: { raw: { value: '900', unit: 'kg/m³' }, canonical: { value: 0.9, unit: 'g/cm³', dimension: 'mass_density' }, status: 'VALID', reasonCodes: [], provenanceRefs: ['source-1:2'] },
  rawRow: file.rows[0].values, source: { fileId: file.id, fileName: file.name, sha256: file.sha256, rowNumber: 2 },
  governance: { sourceType: 'SYNTHETIC', recordStatus: 'SYNTHETIC', confidentiality: 'INTERNAL', license: 'UNKNOWN', provenanceRefs: ['source-1:2'] },
};
const preview: ExperimentPreview = {
  schemaVersion: 1, files: [file], mappings: { [file.id]: { batchId: 'batchId' } },
  options: { sourceType: 'SYNTHETIC', confidentiality: 'INTERNAL', license: 'UNKNOWN' }, observations: [observation], issues: [],
  totalRows: 1, validRows: 1, quarantinedRows: 0, duplicateRows: 0, rejectedRows: 0, canCommit: true,
};
const receipt: ExperimentImportReceipt = {
  id: 'import-1', schemaVersion: 1, createdAt: '2026-12-09T10:00:00.000Z',
  files: [{ id: file.id, name: file.name, format: file.format, sha256: file.sha256, byteLength: file.byteLength, declaredSourceType: 'SYNTHETIC' }],
  mappings: preview.mappings, options: preview.options, observationIds: [observation.id], totalRows: 1, addedRows: 1, duplicateRows: 0, validRows: 1, quarantinedRows: 0, issues: [],
};
const archive: ExperimentArchive = { schemaVersion: 1, receipt, sources: [file], observations: [observation] };
const product: Product = { id: 'ht-product-1', gradeName: 'S · R · r1', manufacturer: 'Experimental data', manufacturerId: 'experiment', categoryIds: [], properties: { 密度: { value: 900, unit: 'kg/m³', quantity: observation.quantity } }, createdAt: '2026-12-09', updatedAt: '2026-12-09', isExperimental: true, governance: observation.governance };

function renderModal(onImport = vi.fn().mockResolvedValue(true), onClose = vi.fn()) {
  const view = render(<LanguageProvider><ExperimentIngestionModal isOpen onClose={onClose} onImport={onImport} /></LanguageProvider>);
  return { ...view, onImport, onClose };
}
async function stage() {
  fireEvent.click(screen.getByRole('button', { name: 'Load synthetic example' }));
  await screen.findByText('Review field mappings');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Prepare validation preview' })).not.toBeDisabled());
}
async function prepare() {
  await stage();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare validation preview' }));
  await screen.findByText('Validation preview');
  await waitFor(() => expect(services.assess).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByText('Validating observations')).toBeNull());
}
async function save() {
  await prepare();
  fireEvent.click(screen.getByRole('button', { name: 'Save experiment batch' }));
  await screen.findByText('Experiment batch saved');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send eligible records to analysis' })).not.toBeDisabled());
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear(); localStorage.setItem('resindb-language', 'en');
  services.parse.mockResolvedValue(file);
  services.prepare.mockResolvedValue(preview);
  services.assess.mockResolvedValue({ newRows: 1, duplicateRows: 0, conflicts: [] });
  services.commit.mockResolvedValue(receipt);
  services.listImports.mockResolvedValue([]);
  services.readImport.mockResolvedValue(archive);
  services.project.mockResolvedValue({ products: [product], excludedObservationIds: [], issues: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('high-throughput experiment ingestion UI', () => {
  it('waits for an actual experiment commit, then separately waits for analysis persistence', async () => {
    let finishCommit!: (value: ExperimentImportReceipt) => void;
    services.commit.mockImplementation(() => new Promise<ExperimentImportReceipt>(resolve => { finishCommit = resolve; }));
    let finishAnalysis!: (value: boolean) => void;
    const onImport = vi.fn(() => new Promise<boolean>(resolve => { finishAnalysis = resolve; }));
    renderModal(onImport);
    await prepare();
    expect(services.commit).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save experiment batch' }));
    expect(screen.getByRole('button', { name: 'Save experiment batch' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close experiment ingestion' })).toBeDisabled();
    expect(screen.queryByText('Experiment batch saved')).toBeNull();
    await act(async () => finishCommit(receipt));
    await screen.findByText('Experiment batch saved');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send eligible records to analysis' })).not.toBeDisabled());
    expect(services.readImport).toHaveBeenCalledWith(receipt.id);
    expect(onImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send eligible records to analysis' }));
    await waitFor(() => expect(onImport).toHaveBeenCalledWith([product]));
    expect(screen.queryByText(/Confirmed \d+ analysis records\./)).toBeNull();
    await act(async () => finishAnalysis(true));
    expect(await screen.findByText('Confirmed 1 analysis records.')).toBeInTheDocument();
  });

  it('retains the preview after a failed transaction and never announces a save', async () => {
    services.commit.mockRejectedValue(new Error('Synthetic quota failure'));
    renderModal(); await prepare();
    fireEvent.click(screen.getByRole('button', { name: 'Save experiment batch' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic quota failure');
    expect(screen.getByText('Validation preview')).toBeInTheDocument();
    expect(screen.queryByText('Experiment batch saved')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save experiment batch' })).not.toBeDisabled();
    expect(services.readImport).not.toHaveBeenCalled();
  });

  it('reports analysis rejection while retaining the successfully saved experiment archive', async () => {
    const onImport = vi.fn().mockResolvedValue(false);
    renderModal(onImport); await save();
    fireEvent.click(screen.getByRole('button', { name: 'Send eligible records to analysis' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Analysis records were not confirmed saved');
    expect(screen.getByText('Experiment batch saved')).toBeInTheDocument();
    expect(screen.queryByText(/Confirmed \d+ analysis records\./)).toBeNull();
    expect(services.commit).toHaveBeenCalledOnce();
  });

  it('blocks conflicting identities before commit and identifies the source row', async () => {
    services.assess.mockResolvedValue({ newRows: 0, duplicateRows: 0, conflicts: [{ observationId: observation.id, fileName: 'collision.csv', rowNumber: 24 }] });
    renderModal(); await prepare();
    expect(screen.getByRole('alert')).toHaveTextContent('Experiment identities conflict with saved records');
    expect(screen.getByRole('alert')).toHaveTextContent('collision.csv · row 24');
    expect(screen.getByRole('button', { name: 'Save experiment batch' })).toBeDisabled();
    expect(services.commit).not.toHaveBeenCalled();
  });

  it('invalidates a preview whenever mappings or provenance declarations change', async () => {
    renderModal(); await prepare();
    fireEvent.change(screen.getByRole('combobox', { name: 'Raw unit — synthetic-experiment-demo.csv' }), { target: { value: '' } });
    expect(screen.queryByText('Validation preview')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save experiment batch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare validation preview' }));
    await screen.findByText('Validation preview');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Source declaration' })).not.toBeDisabled());
    fireEvent.change(screen.getByRole('combobox', { name: 'Source declaration' }), { target: { value: 'MEASURED' } });
    expect(screen.queryByText('Validation preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare validation preview' }));
    await waitFor(() => expect(services.prepare).toHaveBeenCalledTimes(3));
    expect(services.prepare.mock.calls[2][0][0].declaredSourceType).toBe('SYNTHETIC');
    expect(services.prepare.mock.calls[2][2].sourceType).toBe('MEASURED');
    expect(services.commit).not.toHaveBeenCalled();
  });

  it('aborts an in-flight worker request on close and ignores its late result', async () => {
    let finish!: (value: ExperimentPreview) => void;
    services.prepare.mockImplementation(() => new Promise<ExperimentPreview>(resolve => { finish = resolve; }));
    const { onClose } = renderModal();
    await stage();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare validation preview' }));
    await waitFor(() => expect(services.prepare).toHaveBeenCalledOnce());
    const signal: AbortSignal = services.prepare.mock.calls[0][4];
    fireEvent.click(screen.getByRole('button', { name: 'Close experiment ingestion' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(signal.aborted).toBe(true);
    await act(async () => finish(preview));
    expect(screen.queryByText('Validation preview')).toBeNull();
    expect(services.assess).not.toHaveBeenCalled();
  });

  it('renders bounded observation pages and keeps later samples accessible by filtering', async () => {
    const observations = Array.from({ length: 120 }, (_, index) => ({ ...observation, id: `obs-${index}`, sampleId: `sample-${String(index).padStart(3, '0')}` }));
    services.prepare.mockResolvedValue({ ...preview, observations, totalRows: 120, validRows: 120 });
    services.assess.mockResolvedValue({ newRows: 120, duplicateRows: 0, conflicts: [] });
    renderModal(); await prepare();
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(51);
    expect(screen.queryByText('sample-119')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next observations page' }));
    expect(screen.getByText('sample-050')).toBeInTheDocument();
    expect(screen.queryByText('sample-000')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter observations' }), { target: { value: 'sample-119' } });
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
    expect(screen.getByText('sample-119')).toBeInTheDocument();
  });

  it('rejects oversize files before reading or parsing them', async () => {
    const oversized = new File(['x'], 'oversized.csv', { type: 'text/csv' });
    Object.defineProperty(oversized, 'size', { value: 21 * 1024 * 1024 });
    const read = vi.fn(); Object.defineProperty(oversized, 'arrayBuffer', { value: read });
    renderModal();
    fireEvent.change(screen.getByLabelText('Experiment data files'), { target: { files: [oversized] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('File exceeds 20 MiB: oversized.csv');
    expect(read).not.toHaveBeenCalled();
    expect(services.parse).not.toHaveBeenCalled();
  });

  it('decodes UTF-8 without dropping the BOM and rejects invalid encoding', async () => {
    const original = '\uFEFFbatchId,sampleId\r\nB,S';
    const uploaded = new File([''], 'bom.csv', { type: 'text/csv' });
    Object.defineProperty(uploaded, 'arrayBuffer', { value: async () => new TextEncoder().encode(original).buffer });
    renderModal();
    fireEvent.change(screen.getByLabelText('Experiment data files'), { target: { files: [uploaded] } });
    await screen.findByText('Review field mappings');
    expect(services.parse.mock.calls[0][1]).toBe(original);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose CSV / JSON' })).not.toBeDisabled());
    const invalid = new File([''], 'invalid.csv', { type: 'text/csv' });
    Object.defineProperty(invalid, 'arrayBuffer', { value: async () => new Uint8Array([0xff]).buffer });
    fireEvent.change(screen.getByLabelText('Experiment data files'), { target: { files: [invalid] } });
    await screen.findByRole('alert');
    expect(services.parse).toHaveBeenCalledOnce();
    expect(screen.queryByText('Review field mappings')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prepare validation preview' })).toBeNull();
  });

  it('reads a saved batch from history and confirms every projection through the write target', async () => {
    services.listImports.mockResolvedValue([receipt]);
    const { onImport } = renderModal();
    fireEvent.click(await screen.findByRole('button', { name: /synthetic-experiment-demo.csv/ }));
    await screen.findByText('Experiment batch saved');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send eligible records to analysis' })).not.toBeDisabled());
    expect(services.readImport).toHaveBeenCalledWith(receipt.id);
    fireEvent.click(screen.getByRole('button', { name: 'Send eligible records to analysis' }));
    expect(await screen.findByText('Confirmed 1 analysis records.')).toBeInTheDocument();
    expect(onImport).toHaveBeenCalledWith([product]);
    expect(services.commit).not.toHaveBeenCalled();
  });

  it('localizes the whole ingestion workflow when the application language changes', async () => {
    renderModal(); await stage();
    act(() => window.dispatchEvent(new CustomEvent('resindb-language-change', { detail: 'zh' })));
    expect(screen.getByRole('heading', { name: '高通量实验接入' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成校验预览' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '样品编号 — synthetic-experiment-demo.csv' })).toBeInTheDocument();
    expect(screen.getByText('合成示例始终保留 SYNTHETIC 来源标记。')).toBeInTheDocument();
  });
});
