import type { Config } from '../config';
import { ClaudeCliTranslator } from './cli/claude';
import { CopilotCliTranslator } from './cli/copilot';
import { SimTranslator } from './sim';
import type { Translator } from './types';

/** The translator follows the main agent of the factory, not the agent of a repository. */
export function translatorFor(
  config: Pick<Config, 'agent' | 'claude' | 'copilot' | 'translation'>,
  env: NodeJS.ProcessEnv = process.env,
): Translator {
  if (config.agent === 'claude-code') return new ClaudeCliTranslator(config.claude, config.translation, env);
  if (config.agent === 'copilot-cli') return new CopilotCliTranslator(config.copilot, config.translation, env);
  return new SimTranslator();
}
