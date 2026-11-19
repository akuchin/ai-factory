import type { Config } from '../config';
import { SimTranslator } from './sim';
import type { Translator } from './types';

/**
 * The translator follows the main agent of the factory, not the agent of a repository. No translator for
 * claude-code and copilot-cli yet: the dashboard then shows English.
 */
export function translatorFor(config: Pick<Config, 'agent'>): Translator | null {
  if (config.agent === 'simulated') return new SimTranslator();
  return null;
}
