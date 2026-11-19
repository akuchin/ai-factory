import { CliTranslator } from './base';

export class ClaudeCliTranslator extends CliTranslator {
  protected readonly id = 'claude-code';
  protected readonly label = 'Claude Code';
  protected readonly credentialName = null;

  protected command(model: string | null): string[] {
    const args = ['claude', '-p', '--output-format', 'json'];
    // No co-author line or other attribution in the text.
    args.push('--settings', JSON.stringify({ attribution: { commit: '', pr: '', sessionUrl: false } }));
    args.push('--max-budget-usd', String(this.translation.maxCostUsd));
    if (model) args.push('--model', model);
    return args;
  }

  protected answer(stdout: string): { text: string; costUsd: number } {
    let v: { is_error?: unknown; result?: unknown; total_cost_usd?: unknown } | null;
    try {
      v = JSON.parse(stdout.trim()) as typeof v;
    } catch {
      v = null;
    }
    if (typeof v !== 'object' || v === null) throw new Error(`${this.label} did not give one JSON object.`);
    if (v.is_error === true || typeof v.result !== 'string') {
      throw new Error(`${this.label} returned an error: ${String(v.result ?? 'no result').slice(0, 300)}`);
    }
    return { text: v.result, costUsd: typeof v.total_cost_usd === 'number' ? v.total_cost_usd : 0 };
  }
}
