import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHttp } from '../src/http';
import { type Fake, startFake, task } from './fake';

let fake: Fake;
let server: Server;
let stdio: Client;
let http: Client;

beforeAll(async () => {
  fake = await startFake();
  fake.data.live = [task(1, { title: 'Alpha' })];
  server = await startHttp({ factoryUrl: fake.url, token: null, host: '127.0.0.1', port: 0, allowedOrigins: [] });
  const port = (server.address() as AddressInfo).port;
  stdio = new Client({ name: 't', version: '1' });
  await stdio.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', join(import.meta.dirname, '..', 'src', 'main.ts')],
      env: { PATH: process.env.PATH ?? '', FACTORY_URL: fake.url, FACTORY_TOKEN: 'aif_stdio' },
      cwd: join(import.meta.dirname, '..'),
      stderr: 'pipe',
    }),
  );
  http = new Client({ name: 't', version: '1' });
  await http.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: 'Bearer aif_http' } },
    }),
  );
});

afterAll(async () => {
  await stdio.close();
  await http.close();
  server.close();
  await fake.close();
});

describe('transports', () => {
  it('list the same tools', async () => {
    const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();
    expect(await names(stdio)).toEqual(await names(http));
  });

  it('give the same answer and send the token', async () => {
    const args = { name: 'factory_tasks', arguments: { status: 'all' } };
    const a = await stdio.callTool(args);
    const b = await http.callTool(args);
    expect(a.structuredContent).toEqual(b.structuredContent);
    expect(fake.requests.some((r) => r.headers.authorization === 'Bearer aif_stdio')).toBe(true);
    expect(fake.requests.some((r) => r.headers.authorization === 'Bearer aif_http')).toBe(true);
  });
});
