import type { Config } from '../config';
import { ClaudeCliTranslator } from './cli/claude';
import { CopilotCliTranslator } from './cli/copilot';
import { OpenCodeTranslator } from './cli/opencode';
import { SimTranslator } from './sim';
import type { Translator } from './types';

type Source = { current(): Pick<Config, 'agent' | 'claude' | 'copilot' | 'opencode' | 'translation'> };

export function translatorFor(
  config: Pick<Config, 'agent' | 'claude' | 'copilot' | 'opencode' | 'translation'>,
  env: NodeJS.ProcessEnv = process.env,
): Translator {
  if (config.agent === 'claude-code') return new ClaudeCliTranslator(config.claude, config.translation, env);
  if (config.agent === 'copilot-cli') return new CopilotCliTranslator(config.copilot, config.translation, env);
  if (config.agent === 'opencode') return new OpenCodeTranslator(config.opencode, config.translation, env);
  return new SimTranslator();
}

export function liveTranslator(holder: Source, env: NodeJS.ProcessEnv = process.env): Translator {
  return {
    get model() {
      return translatorFor(holder.current(), env).model;
    },
    translateBlocks: (lang, items) => translatorFor(holder.current(), env).translateBlocks(lang, items),
    translateComment: (text, from, to) => translatorFor(holder.current(), env).translateComment(text, from, to),
  };
}
