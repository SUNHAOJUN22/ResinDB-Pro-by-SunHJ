// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runExperimentFileParsing, runExperimentPreparation } from '@/lib/experiments/workerClient';
import { DEFAULT_EXPERIMENT_OPTIONS } from '@/lib/experiments/types';
import type { ExperimentPreview, ParsedExperimentFile } from '@/lib/experiments/types';

const fallback = vi.hoisted(() => ({ parse: vi.fn(), prepare: vi.fn() }));
vi.mock('@/lib/experiments/ingestion', () => ({
  parseExperimentSource: fallback.parse,
  prepareExperimentPreview: fallback.prepare,
}));

let postFailure: Error | undefined;
class WorkerDouble {
  static instances: WorkerDouble[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn((_payload: unknown) => { if (postFailure) throw postFailure; });
  terminate = vi.fn();
  constructor(readonly url: URL, readonly options: WorkerOptions) { WorkerDouble.instances.push(this); }
  reply(data: unknown): void { this.onmessage?.({ data } as MessageEvent); }
}

const file: ParsedExperimentFile = {
  id: 'synthetic-file', name: 'synthetic.csv', format: 'csv', sha256: 'a'.repeat(64), byteLength: 4,
  text: 'a,b\n', headers: ['a', 'b'], rows: [], issues: [], declaredSourceType: 'SYNTHETIC',
};
const preview: ExperimentPreview = {
  schemaVersion: 1, files: [file], mappings: {}, options: DEFAULT_EXPERIMENT_OPTIONS,
  observations: [], issues: [], totalRows: 0, validRows: 0, quarantinedRows: 0,
  duplicateRows: 0, rejectedRows: 0, canCommit: false,
};

beforeEach(() => {
  postFailure = undefined;
  WorkerDouble.instances = [];
  vi.stubGlobal('Worker', WorkerDouble);
  vi.clearAllMocks();
  fallback.parse.mockResolvedValue(file);
  fallback.prepare.mockResolvedValue(preview);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('experiment worker client lifecycle', () => {
  it('parses in a module worker and terminates after the result', async () => {
    const pending = runExperimentFileParsing('synthetic.csv', file.text);
    const worker = WorkerDouble.instances[0];
    expect(worker.options).toEqual({ type: 'module' });
    expect(worker.url.pathname).toContain('experimentIngestionWorker.ts');
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'parse', name: 'synthetic.csv', text: file.text });
    worker.reply({ type: 'result', result: file });
    await expect(pending).resolves.toEqual(file);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('reports progress only before completion and removes the abort listener', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    const pending = runExperimentPreparation([file], {}, DEFAULT_EXPERIMENT_OPTIONS, onProgress, controller.signal);
    const worker = WorkerDouble.instances[0];
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'prepare', files: [file], mappings: {}, options: DEFAULT_EXPERIMENT_OPTIONS });
    worker.reply({ type: 'progress', completed: 128, total: 256 });
    expect(onProgress).toHaveBeenCalledWith(128, 256);
    worker.reply({ type: 'result', result: preview });
    await expect(pending).resolves.toEqual(preview);
    worker.reply({ type: 'progress', completed: 256, total: 256 });
    worker.reply({ type: 'result', result: { ...preview, totalRows: 999 } });
    worker.reply({ type: 'error', error: 'late error' });
    controller.abort();
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects an already aborted operation without starting a worker or a fallback', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runExperimentFileParsing(file.name, file.text, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(runExperimentPreparation([file], {}, DEFAULT_EXPERIMENT_OPTIONS, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(WorkerDouble.instances).toHaveLength(0);
    expect(fallback.parse).not.toHaveBeenCalled();
    expect(fallback.prepare).not.toHaveBeenCalled();
  });

  it('aborts immediately, terminates once and ignores late progress/results', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    const pending = runExperimentPreparation([file], {}, DEFAULT_EXPERIMENT_OPTIONS, onProgress, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const worker = WorkerDouble.instances[0];
    controller.abort();
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.reply({ type: 'progress', completed: 1, total: 1 });
    worker.reply({ type: 'result', result: preview });
    await rejected;
    expect(onProgress).not.toHaveBeenCalled();
    expect(fallback.prepare).not.toHaveBeenCalled();
  });

  it('rejects a worker-reported parsing failure without switching to a fallback', async () => {
    const pending = runExperimentFileParsing(file.name, file.text);
    const worker = WorkerDouble.instances[0];
    worker.reply({ type: 'error', error: 'INVALID_SOURCE_FORMAT' });
    await expect(pending).rejects.toThrow('INVALID_SOURCE_FORMAT');
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('rejects browser runtime and message-decoding errors and terminates each worker', async () => {
    const pending = runExperimentFileParsing(file.name, file.text);
    const worker = WorkerDouble.instances[0];
    const preventDefault = vi.fn();
    worker.onerror?.({ message: 'Worker script failed', preventDefault } as unknown as ErrorEvent);
    await expect(pending).rejects.toThrow('Worker script failed');
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();

    const malformed = runExperimentFileParsing(file.name, file.text);
    const second = WorkerDouble.instances[1];
    second.onmessageerror?.({} as MessageEvent);
    await expect(malformed).rejects.toThrow('EXPERIMENT_WORKER_MESSAGE_ERROR');
    expect(second.terminate).toHaveBeenCalledOnce();
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('fails a blocked worker constructor without pretending that the worker is unavailable', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('Worker blocked'); } });
    await expect(runExperimentFileParsing(file.name, file.text)).rejects.toThrow('Worker blocked');
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('terminates and rejects when posting the request fails', async () => {
    postFailure = new DOMException('Request cannot be cloned', 'DataCloneError');
    const pending = runExperimentFileParsing(file.name, file.text);
    await expect(pending).rejects.toMatchObject({ name: 'DataCloneError' });
    expect(WorkerDouble.instances[0].terminate).toHaveBeenCalledOnce();
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('bounds a stalled worker with a timeout and suppresses its later result', async () => {
    vi.useFakeTimers();
    const pending = runExperimentFileParsing(file.name, file.text);
    const rejected = expect(pending).rejects.toThrow('EXPERIMENT_WORKER_TIMEOUT');
    const worker = WorkerDouble.instances[0];
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    worker.reply({ type: 'result', result: file });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(fallback.parse).not.toHaveBeenCalled();
  });

  it('uses the same parser and validator only when Worker is unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    const controller = new AbortController();
    const onProgress = vi.fn();
    await expect(runExperimentFileParsing(file.name, file.text, controller.signal)).resolves.toEqual(file);
    await expect(runExperimentPreparation([file], {}, DEFAULT_EXPERIMENT_OPTIONS, onProgress, controller.signal)).resolves.toEqual(preview);
    expect(fallback.parse).toHaveBeenCalledWith(file.name, file.text);
    expect(fallback.prepare).toHaveBeenCalledWith([file], {}, DEFAULT_EXPERIMENT_OPTIONS, onProgress, controller.signal);
    expect(WorkerDouble.instances).toHaveLength(0);
  });

  it('rejects an aborted fallback parse even if it finishes after cancellation', async () => {
    vi.stubGlobal('Worker', undefined);
    const controller = new AbortController();
    let finish!: (result: ParsedExperimentFile) => void;
    fallback.parse.mockImplementation(() => new Promise<ParsedExperimentFile>(resolve => { finish = resolve; }));
    const pending = runExperimentFileParsing(file.name, file.text, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fallback.parse).toHaveBeenCalledOnce());
    controller.abort();
    finish(file);
    await rejected;
  });

  it('does not publish a fallback validation result that arrives after cancellation', async () => {
    vi.stubGlobal('Worker', undefined);
    const controller = new AbortController();
    let finish!: (result: ExperimentPreview) => void;
    fallback.prepare.mockImplementation(() => new Promise<ExperimentPreview>(resolve => { finish = resolve; }));
    const pending = runExperimentPreparation([file], {}, DEFAULT_EXPERIMENT_OPTIONS, undefined, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fallback.prepare).toHaveBeenCalledOnce());
    controller.abort();
    finish(preview);
    await rejected;
  });
});
