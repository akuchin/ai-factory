import { splitBlocks, textHash, type TranslationLang } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { checkTranslation } from './check';
import type { TranslationItem, Translator } from './types';

export type TranslationStore = {
  spec: Pick<Store['spec'], 'getSpecVersion' | 'getTranslations' | 'saveTranslations'>;
  comments: Pick<Store['comments'], 'listComments'>;
};

interface TranslationDeps {
  store: TranslationStore;
  translator: Translator;
}

const NOT_TRANSLATED = new Set(['code', 'mermaid']);

export async function versionItems(
  store: {
    spec: Pick<Store['spec'], 'getSpecVersion'>;
    comments: Pick<Store['comments'], 'listComments'>;
  },
  taskId: number,
  version: number,
): Promise<TranslationItem[] | null> {
  const spec = await store.spec.getSpecVersion(taskId, version);
  if (!spec) return null;
  const items = new Map<string, TranslationItem>();
  const add = (kind: TranslationItem['kind'], text: string, hash = textHash(text)) => {
    if (text.trim() && !items.has(hash)) items.set(hash, { hash, kind, text });
  };
  for (const b of splitBlocks(spec.content)) if (!NOT_TRANSLATED.has(b.kind)) add(b.kind, b.text, b.hash);
  for (const c of await store.comments.listComments(taskId)) {
    if (c.reply && c.replyVersion === version) add('text', c.reply);
  }
  for (const q of spec.questions ?? []) {
    add('text', q.question);
    for (const o of q.options) add('text', o);
  }
  return [...items.values()];
}

export async function translateVersion(
  { store, translator }: TranslationDeps,
  taskId: number,
  version: number,
  lang: TranslationLang,
): Promise<Map<string, string>> {
  const items = await versionItems(store, taskId, version);
  if (!items) throw new Error(`Spec v${version} of task ${taskId} does not exist.`);
  const known = await store.spec.getTranslations(
    lang,
    items.map((i) => i.hash),
  );
  const missing = items.filter((i) => !known.has(i.hash));
  if (missing.length) {
    const sent = new Map(missing.map((i) => [i.hash, i]));
    const results = await translator.translateBlocks(lang, missing);
    const accepted: { hash: string; text: string }[] = [];
    for (const r of results) {
      const item = sent.get(r.hash);
      if (item && checkTranslation(item, r.text)) {
        accepted.push({ hash: r.hash, text: r.text });
        sent.delete(r.hash);
      }
    }
    await store.spec.saveTranslations(lang, translator.model, accepted);
    for (const a of accepted) known.set(a.hash, a.text);
  }
  return known;
}
