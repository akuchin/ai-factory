import { aiCreditsFor, COPILOT_TOKEN_ENV } from '../../agent/copilot-cli';
import { CopilotStreamParser } from '../../agent/copilot-stream';
import { CliTranslator } from './base';

export class CopilotCliTranslator extends CliTranslator {
  protected readonly id = 'copilot-cli';
  protected readonly label = 'Copilot CLI';
  protected readonly credentialName = COPILOT_TOKEN_ENV;

  protected command(model: string | null): string[] {
    const args = ['copilot', '--output-format', 'json', '--no-ask-user', '--no-auto-update'];
    args.push('--disable-builtin-mcps', '--disable-client-telemetry', '--secret-env-vars', COPILOT_TOKEN_ENV);
    // A soft limit: one model call can go above it.
    args.push('--max-ai-credits', String(aiCreditsFor(this.translation.maxCostUsd)));
    if (model) args.push('--model', model);
    return args;
  }

  protected answer(stdout: string): { text: string; costUsd: number } {
    const parser = new CopilotStreamParser();
    for (const line of stdout.split('\n')) parser.push(line);
    const r = parser.result;
    if (!r || r.isError) throw new Error(`${this.label} returned an error: ${(r?.text ?? 'no result').slice(0, 300)}`);
    return { text: r.text, costUsd: parser.usage().costUsd };
  }
}
