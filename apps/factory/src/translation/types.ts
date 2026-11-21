import type { SpecBlockKind, TranslationLang } from '@ai-factory/shared';

export interface TranslationItem {
  hash: string;
  kind: SpecBlockKind | 'text';
  text: string;
}

export interface Translator {
  readonly model: string;
  translateBlocks(lang: TranslationLang, items: TranslationItem[]): Promise<{ hash: string; text: string }[]>;
  translateComment(text: string, from: TranslationLang | 'en', to: TranslationLang | 'en'): Promise<string>;
}
