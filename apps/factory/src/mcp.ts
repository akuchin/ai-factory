import type { PipelineStep } from '@ai-factory/shared';
import { type Config, type McpServer, type RepoConfig, SECRET_REF } from './config';
import { readSecret } from './secrets';

export interface StepMcpServer {
  name: string;
  kind: 'stdio' | 'remote';
  command?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  tools: string[] | null;
}

export interface StepMcp {
  servers: StepMcpServer[];
  env: Record<string, string>;
  skipped: string[];
}

export const NO_MCP: StepMcp = { servers: [], env: {}, skipped: [] };

export const mcpVar = (secret: string) => `FACTORY_MCP_${secret.toUpperCase().replaceAll('-', '_')}`;

function withVars(values: Record<string, string> | undefined, used: Set<string>): Record<string, string> | undefined {
  if (!values) return undefined;
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      v.replace(SECRET_REF, (_, secret: string) => {
        used.add(secret);
        return `\${${mcpVar(secret)}}`;
      }),
    ]),
  );
}

export function resolveStepMcp(
  config: Pick<Config, 'mcpServers' | 'secrets'>,
  repo: Pick<RepoConfig, 'mcp'>,
  step: Pick<PipelineStep, 'mcp'>,
  processEnv: NodeJS.ProcessEnv = process.env,
): StepMcp {
  const granted = (repo.mcp ?? []).filter((n) => config.mcpServers[n]);
  const listed = step.mcp;
  const names = listed ? listed.filter((n) => granted.includes(n)) : granted;
  const skipped = (listed ?? []).filter((n) => !granted.includes(n));
  const used = new Set<string>();
  const servers = names.map((name): StepMcpServer => {
    const s = config.mcpServers[name] as McpServer;
    const common = { name, tools: s.tools ?? null };
    if ('command' in s) {
      const env = withVars(s.env, used);
      return { ...common, kind: 'stdio', command: s.command, ...(env ? { env } : {}) };
    }
    const headers = withVars(s.headers, used);
    return { ...common, kind: 'remote', url: s.url, ...(headers ? { headers } : {}) };
  });
  if (servers.length === 0 && skipped.length === 0) return NO_MCP;
  const dec = new TextDecoder();
  const env = Object.fromEntries(
    [...used].map((secret) => [mcpVar(secret), dec.decode(readSecret(config, secret, processEnv))]),
  );
  return { servers, env, skipped };
}

export function describeMcp(m: StepMcp): string {
  return `MCP servers: ${m.servers.map((s) => s.name).join(', ')}.`;
}
