import type { NewCommentRequest } from '@ai-factory/shared';
import { reactive, ref, watch } from 'vue';
import { api } from '../api';
import { errorText } from '../format';
import type { SpecLang } from '../storage';

export type CommentText = Omit<NewCommentRequest, 'version' | 'blockId'>;

export interface CommentComposerOptions {
  taskId: () => number;
  lang: () => SpecLang;
  save: (comment: CommentText, onSaved: () => void) => unknown;
}

export type CommentComposerState = ReturnType<typeof useCommentComposer>;

export function useCommentComposer({ taskId, lang, save }: CommentComposerOptions) {
  const draft = ref('');
  const staged = ref<{ english: string } | { error: string } | null>(null);
  const translating = ref(false);
  let session = 0;

  const unstage = () => {
    staged.value = null;
  };
  const reset = () => {
    session++;
    draft.value = '';
    translating.value = false;
    unstage();
  };
  watch(lang, unstage);

  async function add() {
    const original = draft.value.trim();
    if (!original) return;
    const l = lang();
    if (l === 'en') return save({ body: original }, reset);
    const started = session;
    const wanted = () => session === started && lang() === l;
    translating.value = true;
    try {
      const { text } = await api.translateComment(taskId(), original, l);
      if (wanted()) staged.value = { english: text };
    } catch (e) {
      if (wanted()) staged.value = { error: errorText(e) };
    } finally {
      if (session === started) translating.value = false;
    }
  }

  function saveStaged() {
    if (!staged.value) return;
    const original = { bodyOriginal: draft.value.trim(), lang: lang() };
    if ('english' in staged.value) return save({ body: staged.value.english.trim(), ...original }, reset);
    return save({ body: draft.value.trim(), ...original, translated: false }, reset);
  }

  return reactive({ draft, staged, translating, unstage, reset, add, saveStaged });
}
