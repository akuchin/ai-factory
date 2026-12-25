import type { Emit } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { retryCommentTranslations } from '../src/translation/comments';
import { SimTranslator } from '../src/translation/sim';
import { commentRow } from './helpers/typed-fakes';

function setup(comments: Parameters<typeof commentRow>[0][]) {
  const rows = comments.map((c) => commentRow(c));
  const logs: string[] = [];
  const emit: Emit = (_s, e) => void (e.type === 'log' && logs.push(`${e.level}: ${e.text}`));
  const store = {
    comments: {
      openComments: async () => rows,
      setCommentTranslation: async (_t: number, id: number, body: string) => {
        const r = rows.find((x) => x.id === id && !x.translated);
        if (!r) return false;
        Object.assign(r, { body, translated: true });
        return true;
      },
    },
  };
  return { rows, logs, emit, store };
}

describe('retryCommentTranslations', () => {
  it('translates a comment that is not translated', async () => {
    const s = setup([{ id: 1, body: 'Привет', bodyOriginal: 'Привет', lang: 'ru', translated: false }]);
    await retryCommentTranslations(s.store, new SimTranslator(), 1, s.emit);
    expect(s.rows[0]).toMatchObject({ body: '[en] Привет', translated: true });
  });

  it('keeps a failed comment, logs a warning, and goes on with the others', async () => {
    const s = setup([
      { id: 1, body: 'sim:translation-fail', bodyOriginal: 'sim:translation-fail', lang: 'ru', translated: false },
      { id: 2, body: 'Да', bodyOriginal: 'Да', lang: 'ru', translated: false },
    ]);
    await retryCommentTranslations(s.store, new SimTranslator(), 1, s.emit);
    expect(s.rows[0]).toMatchObject({ body: 'sim:translation-fail', translated: false });
    expect(s.rows[1]).toMatchObject({ body: '[en] Да', translated: true });
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toMatch(/^warn: Comment 1 stays untranslated \(ru\): /);
  });

  it('does not send a translated comment, and does nothing with no translator', async () => {
    let calls = 0;
    const counting = {
      model: 'x',
      translateBlocks: async () => [],
      translateComment: async (t: string) => {
        calls++;
        return t;
      },
    };
    const s = setup([{ id: 1, body: 'Hi', bodyOriginal: 'Привет', translated: true }]);
    await retryCommentTranslations(s.store, counting, 1, s.emit);
    expect(calls).toBe(0);
    const u = setup([{ id: 1, body: 'Привет', bodyOriginal: 'Привет', lang: 'ru', translated: false }]);
    await retryCommentTranslations(u.store, null, 1, u.emit);
    expect(u.rows[0]).toMatchObject({ body: 'Привет', translated: false });
  });

  it('uses the language of the comment and skips a comment with no language', async () => {
    const seen: string[] = [];
    const t = {
      model: 'x',
      translateBlocks: async () => [],
      translateComment: async (text: string, from: string) => {
        seen.push(from);
        return `en ${text}`;
      },
    };
    const s = setup([
      { id: 1, body: 'Ciao', bodyOriginal: 'Ciao', lang: 'it', translated: false },
      { id: 2, body: 'Hi', bodyOriginal: null, lang: null, translated: false },
    ]);
    await retryCommentTranslations(s.store, t, 1, s.emit);
    expect(seen).toEqual(['it']);
    expect(s.rows[1]).toMatchObject({ translated: false });
  });
});
