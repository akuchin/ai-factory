import { splitBlocks } from '@ai-factory/shared';
import type { TranslationItem } from './types';

/** A translation must keep the block structure: a list item or a table must stay one block of the same kind. */
export function checkTranslation(item: TranslationItem, text: string): boolean {
  if (item.kind === 'text') return text.trim().length > 0;
  const blocks = splitBlocks(text);
  return blocks.length === 1 && blocks[0]?.kind === item.kind;
}
