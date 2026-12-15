import type { SearchBounds } from '@/compute/designSpace';
import { useCallback } from 'react';
import { useWorkerManager } from './useWorkerManager';
import type { BayesMessage, BayesResponse } from '@/workers/bayesWorker';

export function useBayesWorker() {
  const {
    isCalculating,
    result: bayesResult,
    setResult: setBayesResult,
    cancel, progress, error,
    postMessage
  } = useWorkerManager<BayesMessage, BayesResponse['payload']>(
    useCallback(() => new Worker(new URL('../../workers/bayesWorker.ts', import.meta.url), { type: 'module' }), []),
    'BAYES_RESULT'
  );

  const runBayesOpt = useCallback((
    data: Record<string, number>[], 
    features: string[], 
    target: string, 
    maximize: boolean,
    iterations: number = 10000,
    bounds?: SearchBounds,
    seed?: string,
    total?: number
  ) => {
    setBayesResult(null);
    postMessage({
      type: 'RUN_BAYES',
      payload: { data, features, target, maximize, iterations, bounds, seed, total }
    });
  }, [postMessage, setBayesResult]);

  const clear = useCallback(() => { cancel(); setBayesResult(null); }, [cancel, setBayesResult]);
  return { clear, progress, isCalculating, bayesResult, error, runBayesOpt };
}
