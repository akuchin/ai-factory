import { type AgentType, agentsOf, configuredAgent, type Config, SIMULATED_AGENT } from '../config';
import type { PromptService } from '../prompts/service';
import { ClaudeCodeAgent } from './claude-code';
import type { ContainerAgent, ContainerAgentSettings } from './container-agent';
import { CopilotCliAgent } from './copilot-cli';
import { OpenCodeAgent } from './opencode';
import type { Agent } from './types';

interface Source {
  current(): Config;
}

type Make = new (
  settings: () => ContainerAgentSettings,
  prompts: PromptService,
  maxStories: () => number,
  screenshots: () => boolean,
  env: NodeJS.ProcessEnv | undefined,
  name: string,
) => ContainerAgent;

const CLASSES: Record<AgentType, Make> = {
  'claude-code': ClaudeCodeAgent,
  'copilot-cli': CopilotCliAgent,
  opencode: OpenCodeAgent,
};

export class AgentRegistry {
  readonly agents: Record<string, Agent>;

  constructor(
    private readonly holder: Source,
    private readonly prompts: PromptService,
    simulated: Agent,
    private readonly env?: NodeJS.ProcessEnv,
  ) {
    this.agents = { [SIMULATED_AGENT]: simulated };
  }

  sync(): void {
    const config = this.holder.current();
    const wanted = agentsOf(config);
    for (const name of Object.keys(this.agents)) {
      if (name !== SIMULATED_AGENT && !wanted.some((a) => a.name === name)) delete this.agents[name];
    }
    for (const { name, type } of wanted) {
      const existing = this.agents[name];
      if (existing && (existing as ContainerAgent).type === type) continue;
      const settings = () => {
        const found = configuredAgent(this.holder.current(), name);
        if (!found) throw new Error(`The agent "${name}" is not in factory.yaml.`);
        return found.settings;
      };
      this.agents[name] = new CLASSES[type](
        settings,
        this.prompts,
        () => this.holder.current().epicPlan.maxStories,
        () => this.holder.current().screenshots.maxCount > 0,
        this.env,
        name,
      );
    }
  }
}
