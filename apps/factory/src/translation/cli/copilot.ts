import { aiCreditsFor } from '../../agent/copilot-cli';
import { COPILOT_TOKEN_ENV } from '../../agent/credentials';
import { CopilotStreamParser } from '../../agent/copilot-stream';
import { CliTranslator } from './base';

export class CopilotCliTranslator extends CliTranslator {
  protected readonly id = 'copilot-cli';
  protected readonly label = 'Copilot CLI';
  protected readonly defaultCredentialAs = COPILOT_TOKEN_ENV;

  protected command(model: string | null): string[] {
    const args = ['copilot', '--output-format', 'json', '--no-ask-user', '--no-auto-update'];
    args.push('--disable-builtin-mcps', '--disable-client-telemetry', '--secret-env-vars', COPILOT_TOKEN_ENV);
    args.push('--max-ai-credits', String(aiCreditsFor(this.translation.maxCostUsd)));
    if (model) args.push('--model', model);
    return args;
  }

  protected answer(stdout: string): { text: string; costUsd: number } {
    return this.streamAnswer(new CopilotStreamParser(), stdout);
  }
}
