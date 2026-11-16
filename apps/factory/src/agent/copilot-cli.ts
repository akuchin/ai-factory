import { type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { type AgentStream, ContainerAgent, type ContainerAgentSettings } from './container-agent';
import { CopilotStreamParser, nanoAiuToUsd, USD_PER_AI_CREDIT } from './copilot-stream';
import type { AgentContext, AgentInput } from './types';

const dec = new TextDecoder();

/**
 * The settings of Copilot CLI in factory.yaml. The models are full Copilot model IDs, for example "claude-sonnet-5.5".
 */
export type CopilotCliSettings = ContainerAgentSettings;

/** The only variable names that Copilot CLI reads for the token. The factory gives the value under the first one. */
export const COPILOT_TOKEN_ENV = 'COPILOT_GITHUB_TOKEN';

/** Copilot CLI refuses a session limit below this number of AI credits. */
export const MIN_AI_CREDITS = 30;

/** The usage file of Copilot CLI, relative to /work. It is not in /work/out: the agent does not write it. */
const USAGE_FILE = 'copilot-usage.json';

/** The AI credit limit for a step cost limit in USD. Copilot CLI has a minimum. */
export function aiCreditsFor(maxCostUsd: number): number {
  return Math.max(MIN_AI_CREDITS, Math.ceil(maxCostUsd / USD_PER_AI_CREDIT));
}

interface UsageFile {
  totalNanoAiu?: number;
  modelMetrics?: Record<string, { usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } }>;
}

/** The usage from the usage file of Copilot CLI. Its input tokens include the cache reads. */
export function usageFromFile(file: UsageFile): Usage {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  for (const m of Object.values(file.modelMetrics ?? {})) {
    input += m.usage?.inputTokens ?? 0;
    output += m.usage?.outputTokens ?? 0;
    cacheRead += m.usage?.cacheReadTokens ?? 0;
  }
  return {
    ...ZERO_USAGE,
    inputTokens: Math.max(0, input - cacheRead),
    outputTokens: output,
    cacheReadTokens: cacheRead,
    costUsd: nanoAiuToUsd(file.totalNanoAiu ?? 0),
  };
}

/**
 * GitHub Copilot CLI in prompt mode: "copilot --output-format json" with the prompt on stdin.
 * The token is a fine-grained personal access token with only the account permission "Copilot Requests".
 * The cost limit is in AI credits. It is a soft limit: one model call can go above it.
 */
export class CopilotCliAgent extends ContainerAgent {
  readonly id = 'copilot-cli';
  protected readonly label = 'Copilot CLI';

  protected credentials(): Record<string, string> {
    const value = Object.values(this.credentialValues())[0]!;
    return { [COPILOT_TOKEN_ENV]: value };
  }

  protected command(input: AgentInput, model: string | null): string[] {
    const args = ['copilot', '--output-format', 'json'];
    // No questions and no confirmations: the run has no person at the terminal.
    args.push('--yolo', '--no-ask-user');
    // The version of the image, no update during a run.
    args.push('--no-auto-update');
    // No GitHub MCP server with the token of the agent: the container has no GitHub access.
    args.push('--disable-builtin-mcps', '--disable-client-telemetry');
    // The shell commands of the agent do not see the token.
    args.push('--secret-env-vars', COPILOT_TOKEN_ENV);
    args.push('--max-ai-credits', String(aiCreditsFor(input.step.maxCostUsd)));
    args.push('--usage-output-file', `/work/${USAGE_FILE}`);
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new CopilotStreamParser();
  }

  protected async finalUsage(stream: AgentStream, ctx: AgentContext): Promise<Usage> {
    const files = await ctx.runner.copyOut(ctx.workspace, [USAGE_FILE]);
    const raw = files[USAGE_FILE];
    if (!raw) return stream.usage();
    try {
      return usageFromFile(JSON.parse(dec.decode(raw)) as UsageFile);
    } catch {
      ctx.emit('factory', {
        type: 'log',
        level: 'warn',
        text: `${USAGE_FILE} is not correct. The usage comes from the output.`,
      });
      return stream.usage();
    }
  }
}
