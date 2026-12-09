import type { ExperimentFieldMapping, ExperimentIngestionOptions, ExperimentPreview, ParsedExperimentFile } from './types';

type Progress = (completed: number, total: number) => void;
interface WorkerReply<T> { type: 'result' | 'error' | 'progress'; result?: T; error?: string; completed?: number; total?: number }

function runWorker<T>(payload: object, onProgress?: Progress, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
    const worker = new Worker(new URL('../../workers/experimentIngestionWorker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (value?: T, error?: Error) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      signal?.removeEventListener('abort', abort);
      clearTimeout(timeout);
      if (error) reject(error); else resolve(value as T);
    };
    const abort = () => finish(undefined, new DOMException('Cancelled', 'AbortError'));
    const timeout = setTimeout(() => finish(undefined, new Error('EXPERIMENT_WORKER_TIMEOUT')), 120_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerReply<T>>) => {
      if (settled) return;
      if (event.data.type === 'progress') onProgress?.(event.data.completed ?? 0, event.data.total ?? 0);
      if (event.data.type === 'error') finish(undefined, new Error(event.data.error ?? 'EXPERIMENT_WORKER_FAILED'));
      if (event.data.type === 'result') finish(event.data.result);
    };
    worker.onerror = event => { event.preventDefault(); finish(undefined, new Error(event.message || 'EXPERIMENT_WORKER_FAILED')); };
    worker.onmessageerror = () => finish(undefined, new Error('EXPERIMENT_WORKER_MESSAGE_ERROR'));
    try { worker.postMessage(payload); } catch (error) { finish(undefined, error instanceof Error ? error : new Error(String(error))); }
  });
}

export async function runExperimentFileParsing(name: string, text: string, signal?: AbortSignal): Promise<ParsedExperimentFile> {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (typeof Worker === 'undefined') {
    const { parseExperimentSource } = await import('./ingestion');
    const result = await parseExperimentSource(name, text);
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    return result;
  }
  return runWorker<ParsedExperimentFile>({ type: 'parse', name, text }, undefined, signal);
}

export async function runExperimentPreparation(files: ParsedExperimentFile[], mappings: Record<string, ExperimentFieldMapping>, options: ExperimentIngestionOptions, onProgress?: Progress, signal?: AbortSignal): Promise<ExperimentPreview> {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (typeof Worker === 'undefined') {
    const { prepareExperimentPreview } = await import('./ingestion');
    const result = await prepareExperimentPreview(files, mappings, options, onProgress, signal);
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    return result;
  }
  return runWorker<ExperimentPreview>({ type: 'prepare', files, mappings, options }, onProgress, signal);
}
