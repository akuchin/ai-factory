import { findRepo } from '../config/select';
import { agentFor, configuredAgent, type Config } from '../config';
import { ClaudeCliTranslator } from './cli/claude';
import { CopilotCliTranslator } from './cli/copilot';
import { OpenCodeTranslator } from './cli/opencode';
import type { CliTools } from './cli/tools';
import { SimTranslator } from './sim';
import type { Translator } from './types';

type Settings = Pick<Config, 'claude' | 'copilot' | 'opencode' | 'translation'>;
type Source = { current(): Settings & Pick<Config, 'agent' | 'repositories'> };

export function translatorFor(
  config: Settings,
  agentName: string,
  tools: CliTools,
  env: NodeJS.ProcessEnv = process.env,
): Translator {
  const agent = configuredAgent(config, agentName);
  if (!agent) return new SimTranslator();
  const { settings, type, name } = agent;
  if (type === 'claude-code') return new ClaudeCliTranslator(settings, config.translation, tools, env, name);
  if (type === 'copilot-cli') return new CopilotCliTranslator(settings, config.translation, tools, env, name);
  return new OpenCodeTranslator(settings, config.translation, tools, env, name);
}

export interface RepoTranslators {
  forRepo(repo: string): Translator | null;
}

function liveTranslator(holder: Source, repo: string, tools: CliTools, env: NodeJS.ProcessEnv): Translator {
  const current = () => {
    const config = holder.current();
    const own = findRepo(config, repo);
    return translatorFor(config, own ? agentFor(config, own) : config.agent, tools, env);
  };
  return {
    get model() {
      return current().model;
    },
    translateBlocks: (lang, items) => current().translateBlocks(lang, items),
    translateComment: (text, from, to) => current().translateComment(text, from, to),
  };
}

export function liveTranslators(
  holder: Source,
  tools: CliTools,
  env: NodeJS.ProcessEnv = process.env,
): RepoTranslators {
  return { forRepo: (repo) => liveTranslator(holder, repo, tools, env) };
}
