import { parseExperimentSource, prepareExperimentPreview } from '@/lib/experiments/ingestion';
import type { ExperimentFieldMapping, ExperimentIngestionOptions, ParsedExperimentFile } from '@/lib/experiments/types';

type Request = { type: 'parse'; name: string; text: string }
  | { type: 'prepare'; files: ParsedExperimentFile[]; mappings: Record<string, ExperimentFieldMapping>; options: ExperimentIngestionOptions };

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const request = event.data;
    const result = request.type === 'parse'
      ? await parseExperimentSource(request.name, request.text)
      : await prepareExperimentPreview(request.files, request.mappings, request.options,
        (completed, total) => self.postMessage({ type: 'progress', completed, total }));
    self.postMessage({ type: 'result', result });
  } catch (error) {
    self.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
