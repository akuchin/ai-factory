import type { SpecBlockKind, TranslationLang } from '@ai-factory/shared';

export interface TranslationItem {
  hash: string;
  /** 'text': a reply, a question, or an option. It has no block structure. */
  kind: SpecBlockKind | 'text';
  text: string;
}

export interface Translator {
  /** Written in the cache, so a person can see which translator made a text. */
  readonly model: string;
  translateBlocks(lang: TranslationLang, items: TranslationItem[]): Promise<{ hash: string; text: string }[]>;
  translateComment(text: string, from: TranslationLang | 'en', to: TranslationLang | 'en'): Promise<string>;
}
