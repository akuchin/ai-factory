import type { SpecTranslationDto } from '@ai-factory/shared';
import { reviewLanguage } from '../commands/review-language';
import type { CommandResult } from '../commands/task-commands';
import type { ConfigHolder } from '../config-holder';
import type { Task } from '../domain/task';
import type { RepoTranslators } from '../translation/select';
import { type TranslationStore, translateVersion, versionItems } from '../translation/service';
import { errorMessage, log } from '../util';

export interface SpecTranslationDeps {
  store: TranslationStore;
  holder: ConfigHolder;
  translators: RepoTranslators | null;
}

export function createSpecTranslationQueries({ store, holder, translators }: SpecTranslationDeps) {
  const textsOf = async (task: Task, version: number, lang: string, hashes: string[]): Promise<Map<string, string>> => {
    const translator = translators?.forRepo(task.repo);
    if (!translator) return new Map();
    try {
      return await translateVersion({ store, translator }, task.id, version, lang);
    } catch (err) {
      log('http', `Translation of task ${task.id} spec v${version} (${lang}) failed: ${errorMessage(err)}`);
      return store.spec.getTranslations(lang, hashes);
    }
  };

  return {
    async translate(
      task: Task,
      version: number | null,
      wantedLang: string | undefined,
    ): Promise<CommandResult<{ translation: SpecTranslationDto }>> {
      const language = reviewLanguage(holder.current(), task.repo, wantedLang);
      if (!language.ok) return language;
      const { lang } = language;
      const items = version === null ? null : await versionItems(store, task.id, version);
      if (version === null || !items) return { ok: false, kind: 'not_found', error: 'Spec version not found.' };
      const hashes = items.map((i) => i.hash);
      const texts = await textsOf(task, version, lang, hashes);
      return { ok: true, translation: { version, lang, translations: Object.fromEntries(texts) } };
    },
  };
}

export type SpecTranslationQueries = ReturnType<typeof createSpecTranslationQueries>;
