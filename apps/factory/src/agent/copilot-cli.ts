import { type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { COPILOT_TOKEN_ENV } from './credentials';
import { copilotMcpFile } from './mcp-config';
import { ContainerAgent } from './container-agent';
import type { AgentStream, AgentContext, AgentInput } from './types';
import { CopilotStreamParser, nanoAiuToUsd, USD_PER_AI_CREDIT } from './copilot-stream';

const dec = new TextDecoder();

const MIN_AI_CREDITS = 30;

const MCP_FILE = 'copilot-mcp.json';

const USAGE_FILE = 'copilot-usage.json';

export function aiCreditsFor(maxCostUsd: number): number {
  return Math.max(MIN_AI_CREDITS, Math.ceil(maxCostUsd / USD_PER_AI_CREDIT));
}

interface UsageFile {
  totalNanoAiu?: number;
  modelMetrics?: Record<
    string,
    { usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } }
  >;
}

export function usageFromFile(file: UsageFile): Usage {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite: number | undefined;
  for (const m of Object.values(file.modelMetrics ?? {})) {
    input += m.usage?.inputTokens ?? 0;
    output += m.usage?.outputTokens ?? 0;
    cacheRead += m.usage?.cacheReadTokens ?? 0;
    const write = m.usage?.cacheWriteTokens;
    if (write !== undefined) cacheWrite = (cacheWrite ?? 0) + write;
  }
  return {
    ...ZERO_USAGE,
    inputTokens: Math.max(0, input - cacheRead),
    outputTokens: output,
    cacheReadTokens: cacheRead,
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    costUsd: nanoAiuToUsd(file.totalNanoAiu ?? 0),
  };
}

export class CopilotCliAgent extends ContainerAgent {
  readonly type = 'copilot-cli' as const;
  protected readonly label = 'Copilot CLI';

  protected readonly defaultCredentialAs = COPILOT_TOKEN_ENV;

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
