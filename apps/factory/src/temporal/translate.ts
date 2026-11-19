import { TRANSLATION_LANGS } from '@ai-factory/shared';
import { translateVersion } from '../translation/service';
import { errorMessage, log } from '../util';
import type { Deps } from './deps';

export type TranslateResult = { ok: true; skipped?: true } | { ok: false; error: string };

/** A translation never fails the task: the dashboard then shows English and the endpoint translates on request. */
export async function translateSpec(deps: Deps, input: { taskId: number; version: number }): Promise<TranslateResult> {
  const { translator, store } = deps;
  if (!translator) return { ok: true, skipped: true };
  for (const lang of TRANSLATION_LANGS) {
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
