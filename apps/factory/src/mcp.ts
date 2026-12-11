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
  readOnly: boolean;
}

export interface StepMcp {
  servers: StepMcpServer[];
  env: Record<string, string>;
  skipped: string[];
}

export const NO_MCP: StepMcp = { servers: [], env: {}, skipped: [] };

const READ_ONLY_ROLES: string[] = ['spec', 'plan', 'triage'];

export const mcpVar = (secret: string) => `FACTORY_MCP_${secret.toUpperCase().replaceAll('-', '_')}`;

const isReadOnlyWithTools = (s: McpServer) => s.readOnly === true && (s.tools?.length ?? 0) > 0;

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
  step: Pick<PipelineStep, 'role' | 'mcp'>,
  processEnv: NodeJS.ProcessEnv = process.env,
): StepMcp {
  const granted = (repo.mcp ?? []).filter((n) => config.mcpServers[n]);
  const readOnlyRole = READ_ONLY_ROLES.includes(step.role);
  const skipped: StepMcp['skipped'] = [];
  const listed = step.mcp;
  const names = listed ? listed.filter((n) => granted.includes(n)) : granted;
  for (const n of listed ?? []) {
    if (!granted.includes(n)) skipped.push(n);
  }
  const chosen = names.filter((n) => {
    const server = config.mcpServers[n];
    if (!server || !readOnlyRole || isReadOnlyWithTools(server)) return true;
    if (listed) skipped.push(n);
    return false;
  });
  const used = new Set<string>();
  const servers = chosen.map((name): StepMcpServer => {
    const s = config.mcpServers[name] as McpServer;
    const common = { name, tools: s.tools ?? null, readOnly: s.readOnly === true };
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
