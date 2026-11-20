import type { Config } from '../config';
import { ClaudeCliTranslator } from './cli/claude';
import { CopilotCliTranslator } from './cli/copilot';
import { SimTranslator } from './sim';
import type { Translator } from './types';

type Source = { current(): Pick<Config, 'agent' | 'claude' | 'copilot' | 'translation'> };

/** The translator follows the main agent of the factory, not the agent of a repository. */
export function translatorFor(
  config: Pick<Config, 'agent' | 'claude' | 'copilot' | 'translation'>,
  env: NodeJS.ProcessEnv = process.env,
): Translator {
  if (config.agent === 'claude-code') return new ClaudeCliTranslator(config.claude, config.translation, env);
  if (config.agent === 'copilot-cli') return new CopilotCliTranslator(config.copilot, config.translation, env);
  return new SimTranslator();
}

/** The CLI translators keep no state, so a new one for each call is cheap. */
export function liveTranslator(holder: Source, env: NodeJS.ProcessEnv = process.env): Translator {
  return {
    get model() {
      return translatorFor(holder.current(), env).model;
    },
    translateBlocks: (lang, items) => translatorFor(holder.current(), env).translateBlocks(lang, items),
    translateComment: (text, from, to) => translatorFor(holder.current(), env).translateComment(text, from, to),
  };
}
