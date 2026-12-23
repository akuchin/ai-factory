import type { Emit } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { errorMessage } from '../util';
import { translateToEnglish } from './to-english';
import type { Translator } from './types';

export async function retryCommentTranslations(
  store: Pick<Store, 'openComments' | 'setCommentTranslation'>,
  translator: Translator | null,
  taskId: number,
  emit: Emit,
): Promise<void> {
  if (!translator) return;
  for (const c of await store.openComments(taskId)) {
    if (c.translated || !c.lang) continue;
    try {
      await store.setCommentTranslation(
        taskId,
        c.id,
        await translateToEnglish(translator, c.bodyOriginal ?? c.body, c.lang),
      );
    } catch (err) {
      emit('factory', {
        type: 'log',
        level: 'warn',
        text: `Comment ${c.id} stays untranslated (${c.lang}): ${errorMessage(err)}`,
      });
    }
  }
}
