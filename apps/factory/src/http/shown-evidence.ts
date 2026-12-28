import type { RunDto } from '@ai-factory/shared';
import { type StoredResult, storedFiles, withResults } from '../attachments/screenshot-refs';
import { hasScreenshot } from '../files/screenshot-files';

export async function withShownEvidence(dataDir: string, taskId: number, runs: RunDto[]): Promise<RunDto[]> {
  return Promise.all(
    runs.map(async (run) => {
      if (!run.evidence) return run;
      const results = new Map<string, StoredResult>();
      for (const file of storedFiles(run.evidence)) {
        const kept = await hasScreenshot(dataDir, taskId, file);
        results.set(file, kept ? { url: `/api/tasks/${taskId}/screenshots/${file}` } : { reason: 'no longer stored' });
      }
      return results.size ? { ...run, evidence: withResults(run.evidence, results, undefined, 'as Markdown') } : run;
    }),
  );
}
