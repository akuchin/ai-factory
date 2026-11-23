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

export type SpecLang = string;

const SPEC_LANG_KEY = 'spec-lang';

export function readSpecLang(allowed: readonly string[]): SpecLang {
  const v = readStored(SPEC_LANG_KEY);
  return v !== null && allowed.includes(v) ? v : 'en';
}

export function writeSpecLang(lang: SpecLang): void {
  writeStored(SPEC_LANG_KEY, lang);
}
