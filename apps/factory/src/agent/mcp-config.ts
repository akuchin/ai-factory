import type { StepMcpServer } from '../mcp';

const VAR_REF = /\$\{([A-Za-z0-9_]+)\}/g;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const split = (s: StepMcpServer) => {
  const [command = '', ...args] = s.command ?? [];
  return { command, args };
};

export function claudeMcpFile(servers: StepMcpServer[]): { mcpServers: Record<string, unknown> } {
  const mcpServers: Record<string, unknown> = {};
  for (const s of servers) {
    if (s.kind === 'stdio') {
      const { command, args } = split(s);
      mcpServers[s.name] = { type: 'stdio', command, args, env: s.env ?? {} };
    } else {
      mcpServers[s.name] = { type: 'http', url: s.url, headers: s.headers ?? {} };
    }
  }
  return { mcpServers };
}

export const claudeToolMatcher = (s: { name: string; tools: string[] }) =>
  `^mcp__${escapeRegExp(s.name)}__(?!(${s.tools.map(escapeRegExp).join('|')})$)`;

export function claudeHookSettings(servers: StepMcpServer[]): Record<string, unknown> {
  const limited = servers.filter((s): s is StepMcpServer & { tools: string[] } => s.tools !== null);
  if (limited.length === 0) return {};
  const command = "echo 'This tool is not allowed for this step.' >&2; exit 2";
  return {
    disableAllHooks: false,
    hooks: {
      PreToolUse: limited.map((s) => ({
        matcher: claudeToolMatcher(s),
        hooks: [{ type: 'command', command }],
      })),
    },
  };
}

export function copilotMcpFile(servers: StepMcpServer[]): { mcpServers: Record<string, unknown> } {
  const mcpServers: Record<string, unknown> = {};
  for (const s of servers) {
    const tools = s.tools ?? ['*'];
    if (s.kind === 'stdio') {
      const { command, args } = split(s);
      mcpServers[s.name] = { type: 'local', command, args, env: s.env ?? {}, tools };
    } else {
      mcpServers[s.name] = { type: 'http', url: s.url, headers: s.headers ?? {}, tools };
    }
  }
  return { mcpServers };
}

const toOpenCodeRefs = (values: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(values ?? {}).map(([k, v]) => [k, v.replace(VAR_REF, '{env:$1}')]));

export function opencodeMcpContent(servers: StepMcpServer[]): {
  mcp?: Record<string, unknown>;
  permission?: Record<string, string>;
} {
  if (servers.length === 0) return {};
  const mcp: Record<string, unknown> = {};
  const permission: Record<string, string> = {};
  for (const s of servers) {
    mcp[s.name] =
      s.kind === 'stdio'
        ? { type: 'local', command: s.command ?? [], environment: toOpenCodeRefs(s.env), enabled: true }
        : { type: 'remote', url: s.url, headers: toOpenCodeRefs(s.headers), enabled: true };
    if (s.tools) {
      permission[`${s.name}_*`] = 'deny';
      for (const t of s.tools) permission[`${s.name}_${t}`] = 'allow';
    }
  }
  return Object.keys(permission).length ? { mcp, permission } : { mcp };
}
