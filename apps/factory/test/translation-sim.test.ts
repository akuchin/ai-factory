import { describe, expect, it } from 'vitest';
import { checkTranslation } from '../src/translation/check';
import { SimTranslator } from '../src/translation/sim';

describe('SimTranslator', () => {
  const t = new SimTranslator();

  it('puts [ru] before each block', async () => {
    expect(t.model).toBe('simulated');
    const out = await t.translateBlocks('ru', [
      { hash: 'a', kind: 'paragraph', text: 'One' },
      { hash: 'b', kind: 'text', text: 'Two' },
    ]);
    expect(out).toEqual([
      { hash: 'a', text: '[ru] One' },
      { hash: 'b', text: '[ru] Two' },
    ]);
  });

  it('puts the prefix after the marker of a heading, a list item, a quote, and a table, so the block kind stays', async () => {
    const items = [
      { hash: 'h', kind: 'heading' as const, text: '## Goal' },
      { hash: 'l', kind: 'list_item' as const, text: '- One\n  - Two' },
      { hash: 'q', kind: 'quote' as const, text: '> Note' },
      { hash: 't', kind: 'table' as const, text: '| a | b |\n|---|---|\n| 1 | 2 |' },
    ];
    const out = await t.translateBlocks('ru', items);
    expect(out.map((o) => o.text)).toEqual([
      '## [ru] Goal',
      '- [ru] One\n  - Two',
      '> [ru] Note',
      '| [ru] a | b |\n|---|---|\n| 1 | 2 |',
    ]);
    for (const [i, o] of out.entries()) expect(checkTranslation(items[i]!, o.text)).toBe(true);
  });

  it('puts the code of the language before a block', async () => {
    const out = await t.translateBlocks('it', [{ hash: 'a', kind: 'paragraph', text: 'One' }]);
    expect(out).toEqual([{ hash: 'a', text: '[it] One' }]);
  });

  it('puts the target language before a comment', async () => {
    expect(await t.translateComment('Привет', 'ru', 'en')).toBe('[en] Привет');
    expect(await t.translateComment('Hello', 'en', 'ru')).toBe('[ru] Hello');
  });

  it('throws for sim:translation-fail', async () => {
    await expect(
      t.translateBlocks('ru', [{ hash: 'a', kind: 'text', text: 'x sim:translation-fail' }]),
    ).rejects.toThrow(/sim:translation-fail/);
    await expect(t.translateComment('sim:translation-fail', 'en', 'ru')).rejects.toThrow();
  });
});
