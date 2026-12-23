import type { Translator } from './types';

export async function translateToEnglish(translator: Translator, text: string, lang: string): Promise<string> {
  const english = (await translator.translateComment(text, lang, 'en')).trim();
  if (!english) throw new Error('The translator returned an empty text.');
  return english;
}
