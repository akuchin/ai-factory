import type { Emit } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { errorMessage } from '../util';
import type { Translator } from './types';

/** One comment at a time: a bad comment does not block the others. A failure never throws. */
export async function retryCommentTranslations(
  store: Pick<Store, 'openComments' | 'setCommentTranslation'>,
  translator: Translator | null,
  taskId: number,
  emit: Emit,
): Promise<void> {
  if (!translator) return;
  for (const c of await store.openComments(taskId)) {
    if (c.translated) continue;
    try {
      const english = (await translator.translateComment(c.bodyOriginal ?? c.body, 'ru', 'en')).trim();
      if (!english) throw new Error('The translator returned an empty text.');
      await store.setCommentTranslation(taskId, c.id, english);
    } catch (err) {
      emit('factory', { type: 'log', level: 'warn', text: `Comment ${c.id} stays in Russian: ${errorMessage(err)}` });
    }
  }
}
