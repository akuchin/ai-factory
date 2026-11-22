import { splitBlocks } from '@ai-factory/shared';
import type { TranslationItem } from './types';

export function checkTranslation(item: TranslationItem, text: string): boolean {
  if (item.kind === 'text') return text.trim().length > 0;
  const blocks = splitBlocks(text);
  return blocks.length === 1 && blocks[0]?.kind === item.kind;
}
