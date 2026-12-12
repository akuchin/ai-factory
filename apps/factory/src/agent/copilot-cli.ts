import { type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { copilotMcpFile } from './mcp-config';
import { ContainerAgent } from './container-agent';
import type { AgentStream } from './types';
import { CopilotStreamParser, nanoAiuToUsd, USD_PER_AI_CREDIT } from './copilot-stream';
import type { AgentContext, AgentInput } from './types';

const dec = new TextDecoder();

/** why: Copilot CLI reads the token only from this variable. */
export const COPILOT_TOKEN_ENV = 'COPILOT_GITHUB_TOKEN';

const MIN_AI_CREDITS = 30;

const MCP_FILE = 'copilot-mcp.json';

const USAGE_FILE = 'copilot-usage.json';

export function aiCreditsFor(maxCostUsd: number): number {
  return Math.max(MIN_AI_CREDITS, Math.ceil(maxCostUsd / USD_PER_AI_CREDIT));
}

interface UsageFile {
  totalNanoAiu?: number;
  modelMetrics?: Record<string, { usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } }>;
}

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

export class CopilotCliAgent extends ContainerAgent {
  readonly id = 'copilot-cli';
  protected readonly label = 'Copilot CLI';

  protected credentials(): Record<string, string> {
    const [, value] = this.firstCredential();
    return { [COPILOT_TOKEN_ENV]: value };
  }

  protected mcpConfig(input: AgentInput): Record<string, Uint8Array> {
    const servers = input.mcp?.servers ?? [];
    if (servers.length === 0) return {};
    return { [MCP_FILE]: new TextEncoder().encode(JSON.stringify(copilotMcpFile(servers))) };
  }

  protected command(input: AgentInput, model: string | null): string[] {
    const args = ['copilot', '--output-format', 'json'];
    args.push('--yolo', '--no-ask-user');
    args.push('--no-auto-update');
    args.push('--disable-builtin-mcps', '--disable-client-telemetry');
    const servers = input.mcp?.servers ?? [];
    if (servers.length) args.push('--additional-mcp-config', `@/work/${MCP_FILE}`);
    args.push('--secret-env-vars', [COPILOT_TOKEN_ENV, ...Object.keys(input.mcp?.env ?? {})].join(','));
    args.push('--max-ai-credits', String(aiCreditsFor(input.step.maxCostUsd)));
    args.push('--usage-output-file', `/work/${USAGE_FILE}`);
    if (model) args.push('--model', model);
    return args;
  }

  protected stream(): AgentStream {
    return new CopilotStreamParser();
  }

  protected async finalUsage(stream: AgentStream, ctx: AgentContext): Promise<Usage> {
    const files = await ctx.runner.copyOut(ctx.workspace, [USAGE_FILE], { signal: ctx.signal });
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
