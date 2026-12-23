import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHttp } from '../src/http';
import { type Fake, startFake, task } from './fake';

let fake: Fake;
let server: Server;
let base: string;

const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'factory_tasks', arguments: {} } };
const padded = (size: number) =>
  JSON.stringify({ ...rpc, params: { ...rpc.params, _meta: { padding: 'x'.repeat(size) } } });
const post = (headers: Record<string, string>, body = JSON.stringify(rpc)) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });

beforeAll(async () => {
  fake = await startFake();
  fake.data.live = [task(1, { title: 'Alpha' })];
  server = await startHttp({
    factoryUrl: fake.url,
    token: null,
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: ['https://mcp.example.com'],
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  await fake.close();
});

describe('HTTP transport', () => {
  it('refuses a request with no Authorization, with no factory call', async () => {
    fake.requests.length = 0;
    const res = await post({});
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect((await res.json()).error.code).toBeDefined();
    expect(fake.requests).toHaveLength(0);
  });

  it('sends the header to the factory with no change and no cookie', async () => {
    fake.requests.length = 0;
    const res = await post({ authorization: 'Bearer aif_one', cookie: 'session=secret' });
    expect(res.status).toBe(200);
    expect(fake.requests.length).toBeGreaterThan(0);
    for (const r of fake.requests) {
      expect(r.headers.authorization).toBe('Bearer aif_one');
      expect(r.headers.cookie).toBeUndefined();
    }
  });

  it('refuses a bad Origin, with no factory call; passes no Origin and a good one', async () => {
    fake.requests.length = 0;
    expect((await post({ authorization: 'Bearer a', origin: 'https://evil.example' })).status).toBe(403);
    expect(fake.requests).toHaveLength(0);
    expect((await post({ authorization: 'Bearer a', origin: 'https://mcp.example.com' })).status).toBe(200);
    expect((await post({ authorization: 'Bearer a' })).status).toBe(200);
  });

  it.each([
    ['wrong JSON', '{"jsonrpc":'],
    ['a body of more than 1 MB', padded(1_000_000)],
  ])('refuses %s, with no factory call', async (_name, body) => {
    fake.requests.length = 0;
    const res = await post({ authorization: 'Bearer a' }, body);
    expect(res.status).toBe(400);
    expect(fake.requests).toHaveLength(0);
  });

  it('accepts a large body below 1 MB', async () => {
    expect((await post({ authorization: 'Bearer a' }, padded(900_000))).status).toBe(200);
  });

  it('gives 405 for GET and DELETE /mcp, 200 for /health, 404 for other paths', async () => {
    fake.requests.length = 0;
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
    expect((await fetch(`${base}/mcp`, { method: 'DELETE' })).status).toBe(405);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/other`)).status).toBe(404);
    expect(fake.requests).toHaveLength(0);
  });

  it('keeps each token apart and sets no session id', async () => {
    fake.requests.length = 0;
    const [a, b] = await Promise.all([
      post({ authorization: 'Bearer aif_a' }),
      post({ authorization: 'Bearer aif_b' }),
    ]);
    expect(a.headers.get('mcp-session-id')).toBeNull();
    expect(b.headers.get('mcp-session-id')).toBeNull();
    const tokens = new Set(fake.requests.map((r) => r.headers.authorization));
    expect(tokens).toEqual(new Set(['Bearer aif_a', 'Bearer aif_b']));
    const result = (await a.json()).result;
    expect(result.structuredContent.tasks[0].title).toBe('Alpha');
  });
});
