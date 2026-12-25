import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { translateSpec } from '../src/temporal/translate';
import type { Deps } from '../src/temporal/deps';
import { SimTranslator } from '../src/translation/sim';
import { specVersionRow, taskRow } from './helpers/typed-fakes';

function setup(repoLanguages: string[] | undefined) {
  const langs: string[] = [];
  const translator = new SimTranslator();
  const spy = {
    ...translator,
    model: 'sim',
    translateBlocks: async (lang: string, items: never[]) => {
      langs.push(lang);
      return translator.translateBlocks(lang, items);
    },
    translateComment: translator.translateComment,
  };
  const deps = {
    translators: { forRepo: () => spy },
    config: {
      translation: { languages: ['ru'] },
      repositories: [{ repo: 'a/b', ...(repoLanguages ? { translation: { languages: repoLanguages } } : {}) }],
    } as unknown as Config,
    store: {
      tasks: { getTask: async () => taskRow({ id: 1, repo: 'a/b' }) },
      spec: {
        getSpecVersion: async () => specVersionRow({ version: 1, content: '## Goal\n\nText.\n' }),
        getTranslations: async () => new Map(),
        saveTranslations: async () => {},
      },
      comments: { listComments: async () => [] },
    },
  } as unknown as Deps;
  return { deps, langs };
}

describe('translateSpec', () => {
  it('translates to the languages of the repository only', async () => {
    const s = setup(['ru', 'it']);
    expect(await translateSpec(s.deps, { taskId: 1, version: 1 })).toEqual({ ok: true });
    expect(s.langs).toEqual(['ru', 'it']);
  });

  it('uses the global list for a repository with no list', async () => {
    const s = setup(undefined);
    await translateSpec(s.deps, { taskId: 1, version: 1 });
    expect(s.langs).toEqual(['ru']);
  });

  it('translates nothing with an empty list', async () => {
    const s = setup([]);
    expect(await translateSpec(s.deps, { taskId: 1, version: 1 })).toEqual({ ok: true });
    expect(s.langs).toEqual([]);
  });
});
