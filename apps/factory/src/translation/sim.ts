import type { TranslationLang } from '@ai-factory/shared';
import type { TranslationItem, Translator } from './types';

const FAIL_MARKER = 'sim:translation-fail';

function check(texts: string[]): void {
  if (texts.some((t) => t.includes(FAIL_MARKER))) throw new Error(`Simulated translation failure (${FAIL_MARKER}).`);
}

const BLOCK_MARKER = /^(\s*(?:#{1,6}[ \t]+|[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]?|\|[ \t]*))/;

function prefixed(item: TranslationItem): string {
  if (item.kind === 'html') return item.text;
  if (item.kind === 'text' || item.kind === 'paragraph') return `[ru] ${item.text}`;
  const marker = BLOCK_MARKER.exec(item.text)?.[1] ?? '';
  return `${marker}[ru] ${item.text.slice(marker.length)}`;
}

export class SimTranslator implements Translator {
  readonly model = 'simulated';

  async translateBlocks(_lang: TranslationLang, items: TranslationItem[]) {
    check(items.map((i) => i.text));
    return items.map((i) => ({ hash: i.hash, text: prefixed(i) }));
  }

  async translateComment(text: string, _from: TranslationLang | 'en', to: TranslationLang | 'en'): Promise<string> {
    check([text]);
    return `[${to}] ${text}`;
  }
}
