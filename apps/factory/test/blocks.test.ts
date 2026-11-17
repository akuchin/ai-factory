import { describe, expect, it } from 'vitest';
import { previewBlockCount, splitBlocks } from '@ai-factory/shared';

const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i}`).join('\n\n');
const fence = (lang: string, lines: number) =>
  [`\`\`\`${lang}`, ...Array.from({ length: lines - 2 }, (_, i) => `line ${i}`), '```'].join('\n');

describe('previewBlockCount', () => {
  it('gives 0 for an empty list', () => {
    expect(previewBlockCount([])).toBe(0);
  });

  it('gives all blocks for a short spec', () => {
    const blocks = splitBlocks(paragraphs(5));
    expect(previewBlockCount(blocks)).toBe(blocks.length);
  });

  it('gives all blocks for exactly 15 lines', () => {
    const blocks = splitBlocks(paragraphs(15));
    expect(previewBlockCount(blocks)).toBe(blocks.length);
  });

  it('stops at 15 lines', () => {
    expect(previewBlockCount(splitBlocks(paragraphs(30)))).toBe(15);
  });

  it('does not cut a long first block', () => {
    const blocks = splitBlocks(`${fence('mermaid', 20)}\n\nAfter`);
    const n = previewBlockCount(blocks);
    expect(n).toBe(1);
    expect(blocks[0]!.kind).toBe('mermaid');
    expect(blocks[0]!.text.endsWith('```')).toBe(true);
  });

  it('includes a code block in full when it crosses the limit', () => {
    const blocks = splitBlocks(`${paragraphs(12)}\n\n${fence('', 10)}\n\nMore text`);
    const n = previewBlockCount(blocks);
    expect(blocks[n - 1]!.kind).toBe('code');
    expect(n).toBe(13);
  });

  it('does not count blank lines between blocks', () => {
    expect(previewBlockCount(splitBlocks(paragraphs(20)))).toBe(15);
  });

  it('uses the given limit', () => {
    expect(previewBlockCount(splitBlocks(paragraphs(10)), 3)).toBe(3);
  });
});
