import { TRANSLATION_LANGS, type TranslationLang } from '@ai-factory/shared';

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export type SpecLang = 'en' | TranslationLang;

const SPEC_LANG_KEY = 'spec-lang';

export function readSpecLang(): SpecLang {
  const v = readStored(SPEC_LANG_KEY);
  return (TRANSLATION_LANGS as readonly string[]).includes(v ?? '') ? (v as TranslationLang) : 'en';
}

export function writeSpecLang(lang: SpecLang): void {
  writeStored(SPEC_LANG_KEY, lang);
}
