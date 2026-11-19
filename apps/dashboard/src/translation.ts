import { textHash, type SpecBlock, type SpecCommentDto } from '@ai-factory/shared';
import type { SpecLang } from './storage';

export type Translations = Record<string, string>;

// Must match NOT_TRANSLATED in apps/factory/src/translation/service.ts.
const NOT_TRANSLATED = new Set(['code', 'mermaid']);

export function blockView(
  block: SpecBlock,
  translations: Translations | null,
): { text: string; untranslated: boolean } {
  if (!translations || NOT_TRANSLATED.has(block.kind)) return { text: block.text, untranslated: false };
  const text = translations[block.hash];
  return text === undefined ? { text: block.text, untranslated: true } : { text, untranslated: false };
}

// The factory hashes the full untrimmed text of a reply or a question.
export function translated(text: string, translations: Translations | null): string {
  return translations?.[textHash(text)] ?? text;
}

export function commentBody(c: Pick<SpecCommentDto, 'body' | 'bodyOriginal'>, lang: SpecLang): string {
  return lang === 'en' ? c.body : (c.bodyOriginal ?? c.body);
}
