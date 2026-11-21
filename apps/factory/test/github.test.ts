import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithTimeout } from '../src/github/fetch';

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

describe('GitHubClient write setting', () => {
  it('R9: reads the setting at each request', async () => {
    const { OctokitGitHubClient: GitHubClient } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const { ConfigHolder } = await import('../src/config-holder');
    const holder = new ConfigHolder({ github: { write: true } } as never);
    const gh = new GitHubClient(() => holder.current().github.write, new GitHubTokens({}));
    expect(gh.write).toBe(true);
    await holder.replace({ github: { write: false } } as never);
    expect(gh.write).toBe(false);
    await holder.replace({ github: { write: true } } as never);
    expect(gh.write).toBe(true);
    expect(new GitHubClient(false, new GitHubTokens({})).write).toBe(false);
  });

  it('R5: withWrite gives a view with a fixed value', async () => {
    const { OctokitGitHubClient: GitHubClient } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const { ConfigHolder } = await import('../src/config-holder');
    const holder = new ConfigHolder({ github: { write: false } } as never);
    const gh = new GitHubClient(() => holder.current().github.write, new GitHubTokens({ TOK: 'x' }));
    const on = gh.withWrite(true);
    const off = gh.withWrite(false);
    await holder.replace({ github: { write: true } } as never);
    expect(on.write).toBe(true);
    expect(off.write).toBe(false);
    await expect(
      off.comment({ repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x' }, 1, 'text'),
    ).rejects.toThrow('GitHub writes are off');
  });
});

describe('GitHubClient.pullRequestEnd', () => {
  it('maps mergeable, mergeable_state, and base.ref', async () => {
    const { OctokitGitHubClient: GitHubClient } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const gh = new GitHubClient(true, new GitHubTokens({}));
    const answer = (data: Record<string, unknown>) => {
      (gh as unknown as { client: () => unknown }).client = () => ({ pulls: { get: async () => ({ data }) } });
    };
    const repo = { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x' } as never;
    answer({
      state: 'open',
      merged_at: null,
      closed_at: null,
      mergeable: false,
      mergeable_state: 'dirty',
      base: { ref: 'dev' },
    });
    expect(await gh.pullRequestEnd(repo, 3)).toEqual({
      open: true,
      mergedAt: null,
      closedAt: null,
      mergeable: false,
      mergeableState: 'dirty',
      baseRef: 'dev',
    });
    answer({
      state: 'open',
      merged_at: null,
      closed_at: null,
      mergeable: null,
      mergeable_state: 'unknown',
      base: { ref: 'main' },
    });
    expect(await gh.pullRequestEnd(repo, 3)).toMatchObject({
      mergeable: null,
      mergeableState: 'unknown',
      baseRef: 'main',
    });
  });
});
