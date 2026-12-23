import { type Config, repoLanguages } from '../config';
import type { CommandResult } from './task-commands';

export function reviewLanguage(
  config: Pick<Config, 'translation' | 'repositories'>,
  repo: string,
  lang: string | undefined,
): CommandResult<{ lang: string }> {
  const allowed = repoLanguages(config, repo);
  if (lang && allowed.includes(lang)) return { ok: true, lang };
  const error = allowed.length ? `Use lang=${allowed.join(' or ')}.` : 'This repository has no review languages.';
  return { ok: false, kind: 'bad_input', error };
}
