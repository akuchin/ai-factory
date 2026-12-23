import { ContainerAgent } from './container-agent';
import { opencodeMcpContent } from './mcp-config';
import { setCredentials } from './first-credential';
import { OpenCodeStreamParser } from './opencode-stream';
import type { AgentInput, AgentStream } from './types';

export const OPENCODE_CONFIG = JSON.stringify({ autoupdate: false, share: 'disabled' });

export class OpenCodeAgent extends ContainerAgent {
  readonly type = 'opencode' as const;
  protected readonly label = 'OpenCode';

  protected credentials(): Record<string, string> {
    return setCredentials(this.settings.credentialEnv, this.env, this.id);
  }

  protected command(input: AgentInput, model: string | null): string[] {
    const content = JSON.stringify({
      ...JSON.parse(OPENCODE_CONFIG),
      ...opencodeMcpContent(input.mcp?.servers ?? []),
    });
    const args = ['env', 'OPENCODE_DISABLE_PROJECT_CONFIG=1', `OPENCODE_CONFIG_CONTENT=${content}`, 'opencode', 'run'];
    args.push('--format', 'json', '--auto', '--pure');
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new OpenCodeStreamParser();
  }
}
