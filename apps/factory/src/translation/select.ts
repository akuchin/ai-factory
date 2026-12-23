import { agentFor, configuredAgent, type Config } from '../config';
import { ClaudeCliTranslator } from './cli/claude';
import { CopilotCliTranslator } from './cli/copilot';
import { OpenCodeTranslator } from './cli/opencode';
import { SimTranslator } from './sim';
import type { Translator } from './types';

type Settings = Pick<Config, 'claude' | 'copilot' | 'opencode' | 'translation'>;
type Source = { current(): Settings & Pick<Config, 'agent' | 'repositories'> };

export function translatorFor(config: Settings, agentName: string, env: NodeJS.ProcessEnv = process.env): Translator {
  const agent = configuredAgent(config, agentName);
  if (!agent) return new SimTranslator();
  const { settings, type, name } = agent;
  if (type === 'claude-code') return new ClaudeCliTranslator(settings, config.translation, env, name);
  if (type === 'copilot-cli') return new CopilotCliTranslator(settings, config.translation, env, name);
  return new OpenCodeTranslator(settings, config.translation, env, name);
}

export interface RepoTranslators {
  forRepo(repo: string): Translator | null;
}

function liveTranslator(holder: Source, repo: string, env: NodeJS.ProcessEnv): Translator {
  const current = () => {
    const config = holder.current();
    const own = config.repositories.find((r) => r.repo === repo);
    return translatorFor(config, own ? agentFor(config, own) : config.agent, env);
  };
  return {
    get model() {
      return current().model;
    },
    translateBlocks: (lang, items) => current().translateBlocks(lang, items),
    translateComment: (text, from, to) => current().translateComment(text, from, to),
  };
}

export function liveTranslators(holder: Source, env: NodeJS.ProcessEnv = process.env): RepoTranslators {
  return { forRepo: (repo) => liveTranslator(holder, repo, env) };
}
