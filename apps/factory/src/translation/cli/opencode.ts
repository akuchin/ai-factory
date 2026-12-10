import { setCredentials } from '../../agent/first-credential';
import { OPENCODE_CONFIG } from '../../agent/opencode';
import { OpenCodeStreamParser } from '../../agent/opencode-stream';
import { CliTranslator } from './base';

export class OpenCodeTranslator extends CliTranslator {
  protected readonly id = 'opencode';
  protected readonly label = 'OpenCode';
  protected readonly credentialName = null;

  protected credentials(): Record<string, string> {
    return setCredentials(this.settings.credentialEnv, this.env, this.label);
  }

  protected command(model: string | null): string[] {
    const args = ['env', `OPENCODE_CONFIG_CONTENT=${OPENCODE_CONFIG}`, 'opencode', 'run', '--format', 'json', '--pure'];
    if (model) args.push('--model', model);
    return args;
  }

  protected answer(stdout: string): { text: string; costUsd: number } {
    const parser = new OpenCodeStreamParser();
    for (const line of stdout.split('\n')) parser.push(line);
    const r = parser.result;
    if (!r || r.isError) throw new Error(`${this.label} returned an error: ${(r?.text ?? 'no result').slice(0, 300)}`);
    return { text: r.text, costUsd: parser.usage().costUsd };
  }
}
