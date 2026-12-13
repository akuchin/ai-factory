import { type IncomingMessage, type Server, type ServerResponse, createServer as createHttpServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { FactoryClient } from './client';
import { errorMessage } from './format';
import { createServer } from './server';
import type { Settings } from './settings';

const MAX_BODY = 1_000_000;

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code: -32000, message }, id: null }, headers);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('The body is too large.');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleMcp(settings: Settings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const origin = req.headers.origin;
  if (origin !== undefined && !settings.allowedOrigins.includes(origin)) {
    return rpcError(res, 403, 'The Origin is not allowed.');
  }
  const authorization = req.headers.authorization;
  if (!authorization) {
    return rpcError(res, 401, 'The Authorization header is required.', { 'www-authenticate': 'Bearer' });
  }
  let body: unknown;
  try {
    body = await readBody(req);
  } catch {
    return rpcError(res, 400, 'The body is not valid JSON.');
  }
  const server = createServer(new FactoryClient(settings.factoryUrl, authorization));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

export function startHttp(settings: Settings): Promise<Server> {
  const http = createHttpServer((req, res) => {
    const path = (req.url ?? '').split('?', 1)[0];
    const route = async () => {
      if (path === '/health') return sendJson(res, 200, { ok: true });
      if (path !== '/mcp') return sendJson(res, 404, { error: 'Not found.' });
      if (req.method !== 'POST') return rpcError(res, 405, 'Use POST.', { allow: 'POST' });
      await handleMcp(settings, req, res);
    };
    route().catch((err) => {
      console.error(`ai-factory-mcp: request failed: ${errorMessage(err)}`);
      if (!res.headersSent) rpcError(res, 500, 'Internal error.');
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(settings.port, settings.host, () => {
      console.error(`ai-factory-mcp: http on ${settings.host}:${settings.port}, factory ${settings.factoryUrl}`);
      resolve(http);
    });
  });
}
