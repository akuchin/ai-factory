import { ContainerAgent } from './container-agent';
import { setCredentials } from './first-credential';
import { OpenCodeStreamParser } from './opencode-stream';
import type { AgentInput, AgentStream } from './types';

export const OPENCODE_CONFIG = JSON.stringify({ autoupdate: false, share: 'disabled' });

export class OpenCodeAgent extends ContainerAgent {
  readonly id = 'opencode';
  protected readonly label = 'OpenCode';

  protected credentials(): Record<string, string> {
    return setCredentials(this.settings.credentialEnv, this.env, this.label);
  }

  protected command(_input: AgentInput, model: string | null): string[] {
    const args = ['env', `OPENCODE_CONFIG_CONTENT=${OPENCODE_CONFIG}`, 'opencode', 'run'];
    args.push('--format', 'json', '--auto', '--pure');
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new OpenCodeStreamParser();
  }
}
