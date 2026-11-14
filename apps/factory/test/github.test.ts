import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithTimeout } from '../src/github/github';

describe('fetchWithTimeout', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    // /slow never answers. /fast answers at once.
    server = createServer((req, res) => {
      if (req.url === '/fast') res.end('ok');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('stops a request that has no answer', async () => {
    await expect(fetchWithTimeout(`${url}/slow`, {}, 200)).rejects.toThrow(/took more than 200 ms/);
  });

  it('returns the answer of a fast request', async () => {
    const res = await fetchWithTimeout(`${url}/fast`, {}, 2000);
    expect(await res.text()).toBe('ok');
  });

  it('keeps the signal of the caller', async () => {
    const c = new AbortController();
    const p = fetchWithTimeout(`${url}/slow`, { signal: c.signal }, 5000);
    c.abort();
    await expect(p).rejects.toThrow();
  });
});
