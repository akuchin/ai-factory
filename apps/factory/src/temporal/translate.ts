import { repoLanguages } from '../config';
import { translateVersion } from '../translation/service';
import { errorMessage, log } from '../util';
import type { Deps } from './deps';

type TranslateResult = { ok: true; skipped?: true } | { ok: false; error: string };

export async function translateSpec(deps: Deps, input: { taskId: number; version: number }): Promise<TranslateResult> {
  const { translator, store } = deps;
  if (!translator) return { ok: true, skipped: true };
  const task = await store.getTask(input.taskId);
  if (!task) return { ok: false, error: `Task ${input.taskId} does not exist.` };
  for (const lang of repoLanguages(deps.config, task.repo)) {
    try {
      await translateVersion({ store, translator }, input.taskId, input.version, lang);
    } catch (err) {
      const error = errorMessage(err);
      log('translation', `Task ${input.taskId} spec v${input.version} (${lang}): ${error}`);
      return { ok: false, error };
    }
  }
  return { ok: true };
}
