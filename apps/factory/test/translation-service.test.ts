import { describe, expect, it } from 'vitest';
import { translateVersion, type TranslationStore } from '../src/translation/service';
import { SimTranslator } from '../src/translation/sim';
import type { TranslationItem, Translator } from '../src/translation/types';
import { commentRow, specVersionRow } from './helpers/typed-fakes';
import type { SpecVersionDto } from '@ai-factory/shared';
import type { StoredComment } from '../src/db/comments';

function memory(versions: Record<number, Partial<SpecVersionDto>>, comments: StoredComment[] = []) {
  const cache = new Map<string, string>();
  const store: TranslationStore = {
    spec: {
      getSpecVersion: async (_t, v) => (versions[v] ? specVersionRow({ version: v, ...versions[v] }) : null),
      getTranslations: async (_l, hashes) => new Map(hashes.flatMap((h) => (cache.has(h) ? [[h, cache.get(h)!]] : []))),
      saveTranslations: async (_l, _m, items) => {
        for (const i of items) if (!cache.has(i.hash)) cache.set(i.hash, i.text);
      },
    },
    comments: { listComments: async () => comments },
  };
  return { store, cache };
}

function recording(inner: Translator = new SimTranslator()) {
  const sent: TranslationItem[][] = [];
  const translator: Translator = {
    model: 'rec',
    translateBlocks: async (lang, items) => {
      sent.push(items);
      return inner.translateBlocks(lang, items);
    },
    translateComment: (t, f, to) => inner.translateComment(t, f, to),
  };
  return { translator, sent };
}

const V1 = '## Goal\n\nFirst.\n\n```ts\nconst a = 1;\n```\n\n```mermaid\ngraph TD; A-->B\n```\n\nSecond.\n';

describe('translateVersion', () => {
  it('does not send code and mermaid blocks', async () => {
    const { store } = memory({ 1: { content: V1 } });
    const { translator, sent } = recording();
    const map = await translateVersion({ store, translator }, 1, 1, 'ru');
    expect(sent.flat().map((i) => i.kind)).toEqual(['heading', 'paragraph', 'paragraph']);
    expect([...map.values()]).toEqual(['## [ru] Goal', '[ru] First.', '[ru] Second.']);
  });

  it('sends only the changed block of v2', async () => {
    const { store } = memory({ 1: { content: V1 }, 2: { content: V1.replace('Second.', 'Third.') } });
    const { translator, sent } = recording();
    await translateVersion({ store, translator }, 1, 1, 'ru');
    sent.length = 0;
    const map = await translateVersion({ store, translator }, 1, 2, 'ru');
    expect(sent.flat().map((i) => i.text)).toEqual(['Third.']);
    expect(map.size).toBe(3);
  });

  it('translates replies of the version, questions, and options', async () => {
    const { store } = memory(
      {
        1: {
          content: 'Text.\n',
          questions: [{ id: 'q1', question: 'Which?', options: ['A', 'B'], recommended: 0 }],
        },
      },
      [
        commentRow({ id: 1, reply: 'Done.', replyVersion: 1 }),
        commentRow({ id: 2, reply: 'Old.', replyVersion: 0 }),
        commentRow({ id: 3, reply: null, replyVersion: null }),
      ],
    );
    const { translator } = recording();
    const map = await translateVersion({ store, translator }, 1, 1, 'ru');
    expect([...map.values()].sort()).toEqual(['[ru] A', '[ru] B', '[ru] Done.', '[ru] Text.', '[ru] Which?']);
  });

  it('does not save a rejected block or an unknown hash', async () => {
    const { store, cache } = memory({ 1: { content: 'One.\n\nTwo.\n' } });
    const translator: Translator = {
      model: 'bad',
      translateBlocks: async (_l, items) => [
        { hash: items[0]!.hash, text: 'A\n\nB' },
        { hash: items[1]!.hash, text: 'Два.' },
        { hash: 'unknown', text: 'x' },
      ],
      translateComment: async (t) => t,
    };
    const map = await translateVersion({ store, translator }, 1, 1, 'ru');
    expect([...map.values()]).toEqual(['Два.']);
    expect(cache.size).toBe(1);
  });

  it('leaves the cache unchanged when the translator throws', async () => {
    const { store, cache } = memory({ 1: { content: 'One. sim:translation-fail\n' } });
    await expect(translateVersion({ store, translator: new SimTranslator() }, 1, 1, 'ru')).rejects.toThrow();
    expect(cache.size).toBe(0);
  });
});
