import type { SearchBounds } from '@/compute/designSpace';
import { useCallback } from 'react';
import { useWorkerManager } from './useWorkerManager';
import type { MooMessage, MooResponse, MooTarget } from '@/workers/mooWorker';

export function useMooWorker() {
  const {
    isCalculating,
    result: mooResult,
    setResult: setMooResult,
    cancel, progress, error,
    postMessage
  } = useWorkerManager<MooMessage, MooResponse['payload']>(
    useCallback(() => new Worker(new URL('../../workers/mooWorker.ts', import.meta.url), { type: 'module' }), []),
    'MOO_RESULT'
  );

  const runMooOpt = useCallback((
    data: Record<string, number>[], 
    features: string[], 
    targets: MooTarget[], 
    iterations: number = 10000,
    bounds?: SearchBounds,
    seed?: string,
    total?: number
  ) => {
    setMooResult(null);
    postMessage({
      type: 'RUN_MOO',
      payload: { data, features, targets, iterations, bounds, seed, total }
    });
  }, [postMessage, setMooResult]);

  const clear = useCallback(() => { cancel(); setMooResult(null); }, [cancel, setMooResult]);
  return { clear, progress, isCalculating, mooResult, error, runMooOpt };
}
