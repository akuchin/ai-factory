import { setCredentials } from '../../agent/first-credential';
import { OPENCODE_CONFIG } from '../../agent/opencode';
import { OpenCodeStreamParser } from '../../agent/opencode-stream';
import { CliTranslator } from './base';

export class OpenCodeTranslator extends CliTranslator {
  protected readonly id = 'opencode';
  protected readonly label = 'OpenCode';

  protected credentials(): Record<string, string> {
    return setCredentials(this.settings.credentialEnv, this.env, this.agentName ?? this.id);
  }

  protected command(model: string | null): string[] {
    const args = ['env', `OPENCODE_CONFIG_CONTENT=${OPENCODE_CONFIG}`, 'opencode', 'run', '--format', 'json', '--pure'];
    if (model) args.push('--model', model);
    return args;
  }

  protected answer(stdout: string): { text: string; costUsd: number } {
    return this.streamAnswer(new OpenCodeStreamParser(), stdout);
  }
}
