import { ClaudeStreamParser } from './claude-stream';
import { ContainerAgent, type ContainerAgentSettings } from './container-agent';
import type { AgentStream } from './types';
import type { AgentInput } from './types';

export const CLAUDE_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';

export const ANTHROPIC_KEY_ENV = 'ANTHROPIC_API_KEY';

/** The models are model aliases or full model names. */
export type ClaudeCodeSettings = ContainerAgentSettings;

export class ClaudeCodeAgent extends ContainerAgent {
  readonly id = 'claude-code';
  protected readonly label = 'Claude Code';

  protected command(input: AgentInput, model: string | null): string[] {
    const args = ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'];
    // No co-author line or other attribution in commits and PRs.
    args.push('--settings', JSON.stringify({ attribution: { commit: '', pr: '', sessionUrl: false } }));
    args.push('--max-budget-usd', String(input.step.maxCostUsd));
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new ClaudeStreamParser();
  }
}
