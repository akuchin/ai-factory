import type { RunDto } from '@ai-factory/shared';
import { type StoredResult, storedFiles, withResults } from '../attachments/screenshot-refs';
import { SCREENSHOT_FILE } from '../files/screenshot-files';
import { screenshotPrefix } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage, log } from '../util';

const LIST_LIMIT_MS = 5000;

async function listFiles(objects: ObjectStore, taskId: number): Promise<Set<string>> {
  const prefix = screenshotPrefix(taskId);
  const files = new Set<string>();
  for await (const { key } of objects.list(prefix)) files.add(key.slice(prefix.length));
  return files;
}

async function storedScreenshots(objects: ObjectStore, taskId: number): Promise<Set<string> | null> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the list did not end in ${LIST_LIMIT_MS} ms.`)), LIST_LIMIT_MS);
  });
  try {
    return await Promise.race([listFiles(objects, taskId), limit]);
  } catch (err) {
    log('http', `task ${taskId}: cannot list the screenshots: ${errorMessage(err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function withShownEvidence(objects: ObjectStore, taskId: number, runs: RunDto[]): Promise<RunDto[]> {
  const named = runs.map((run) => (run.evidence ? [...storedFiles(run.evidence)] : []));
  if (!named.some((files) => files.length)) return runs;
  const stored = await storedScreenshots(objects, taskId);
  return runs.map((run, i) => {
    const files = named[i] ?? [];
    if (!run.evidence || !files.length) return run;
    const results = new Map<string, StoredResult>(
      files.map((file) => {
        const kept = SCREENSHOT_FILE.test(file) && (stored === null || stored.has(file));
        return [
          file,
          kept ? { url: `/api/tasks/${taskId}/screenshots/${file}` } : { reason: 'no longer stored' as const },
        ];
      }),
    );
    return { ...run, evidence: withResults(run.evidence, results, undefined, 'as Markdown') };
  });
}
