const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8090;

export interface Settings {
  factoryUrl: string;
  token: string | null;
  host: string;
  port: number;
  allowedOrigins: string[];
}

export class SettingsError extends Error {}

export function readSettings(env: NodeJS.ProcessEnv): Settings {
  const raw = env.FACTORY_URL?.trim();
  if (!raw) throw new SettingsError('FACTORY_URL is required. Example: FACTORY_URL=http://127.0.0.1:8080');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SettingsError(`FACTORY_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SettingsError('FACTORY_URL must start with http:// or https://.');
  }
  const port = env.MCP_PORT ? Number(env.MCP_PORT) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new SettingsError(`MCP_PORT is not a port: ${env.MCP_PORT}`);
  }
  return {
    factoryUrl: raw.replace(/\/+$/, ''),
    token: env.FACTORY_TOKEN?.trim() || null,
    host: env.MCP_HOST?.trim() || DEFAULT_HOST,
    port,
    allowedOrigins: (env.MCP_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  };
}

export const USAGE = `Usage: ai-factory-mcp [--http] [--help]

MCP server for AI Factory. Three read-only tools: factory_tasks, factory_task, factory_status.

  (no argument)  stdio transport
  --http         stateless Streamable HTTP transport: POST /mcp, GET /health
  --help         this text

Environment variables:
  FACTORY_URL           Address of the factory, for example http://127.0.0.1:8080. Required.
  FACTORY_TOKEN         stdio only. API token (aif_...). Sent as "Authorization: Bearer <token>".
  MCP_HOST              HTTP only. Listen address. Default ${DEFAULT_HOST}.
  MCP_PORT              HTTP only. Listen port. Default ${DEFAULT_PORT}.
  MCP_ALLOWED_ORIGINS   HTTP only. Comma list of allowed Origin values. With no list, only requests with no Origin pass.
`;
