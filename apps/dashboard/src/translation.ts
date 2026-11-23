import { textHash, type SpecBlock, type SpecCommentDto } from '@ai-factory/shared';
import type { SpecLang } from './storage';

export type Translations = Record<string, string>;

const NOT_TRANSLATED = new Set(['code', 'mermaid']);

export function blockView(
  block: SpecBlock,
  translations: Translations | null,
): { text: string; untranslated: boolean } {
  if (!translations || NOT_TRANSLATED.has(block.kind)) return { text: block.text, untranslated: false };
  const text = translations[block.hash];
  return text === undefined ? { text: block.text, untranslated: true } : { text, untranslated: false };
}

export function translated(text: string, translations: Translations | null): string {
  return translations?.[textHash(text)] ?? text;
}

export function commentBody(c: Pick<SpecCommentDto, 'body' | 'bodyOriginal' | 'lang'>, lang: SpecLang): string {
  return lang !== 'en' && c.lang === lang && c.bodyOriginal !== null ? c.bodyOriginal : c.body;
}
