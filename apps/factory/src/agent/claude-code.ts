import { ClaudeStreamParser } from './claude-stream';
import { claudeHookSettings, claudeMcpFile } from './mcp-config';
import { ContainerAgent } from './container-agent';
import type { AgentStream } from './types';
import type { AgentInput } from './types';

export const CLAUDE_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';

export const ANTHROPIC_KEY_ENV = 'ANTHROPIC_API_KEY';

const MCP_FILE = 'mcp.json';

export class ClaudeCodeAgent extends ContainerAgent {
  readonly type = 'claude-code' as const;
  protected readonly label = 'Claude Code';

  protected mcpConfig(input: AgentInput): Record<string, Uint8Array> {
    return { [MCP_FILE]: new TextEncoder().encode(JSON.stringify(claudeMcpFile(input.mcp?.servers ?? []))) };
  }

  protected command(input: AgentInput, model: string | null): string[] {
    const args = ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'];
    const attribution = { commit: '', pr: '', sessionUrl: false };
    const servers = input.mcp?.servers ?? [];
    args.push('--settings', JSON.stringify({ attribution, ...claudeHookSettings(servers) }));
    args.push('--strict-mcp-config', '--mcp-config', `/work/${MCP_FILE}`);
    args.push('--max-budget-usd', String(input.step.maxCostUsd));
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new ClaudeStreamParser();
  }
}
