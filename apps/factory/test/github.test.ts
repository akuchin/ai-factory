import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithTimeout } from '../src/github/fetch';

describe('fetchWithTimeout', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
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
      off.comment({ repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x', authors: 'trusted' }, 1, 'text'),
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

describe('GitHubClient trusted authors', () => {
  const repo = { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'factory', authors: 'trusted' } as never;
  const anyRepo = { ...(repo as object), authors: 'any' } as never;
  const user = (login: string, type = 'User') => ({ login, type });

  async function client(api: Record<string, unknown>) {
    const { OctokitGitHubClient: GitHubClient } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const gh = new GitHubClient(true, new GitHubTokens({}));
    const octokit = { ...api, paginate: async (fn: () => Promise<unknown>) => fn() };
    (gh as unknown as { client: () => unknown }).client = () => octokit;
    return gh;
  }

  it('keeps only the issue comments of owners, members, collaborators, and Apps', async () => {
    const comment = (login: string, association: string, type = 'User') => ({
      user: user(login, type),
      author_association: association,
      body: `text of ${login}`,
      created_at: '2026-11-25T10:00:00Z',
    });
    const gh = await client({
      issues: {
        get: async () => ({ data: { title: 'T', body: 'B', html_url: 'u' } }),
        listComments: async () => [
          comment('owner', 'OWNER'),
          comment('member', 'MEMBER'),
          comment('helper', 'COLLABORATOR'),
          comment('stranger', 'NONE'),
          comment('past', 'CONTRIBUTOR'),
          comment('ak-ai-factory[bot]', 'NONE', 'Bot'),
        ],
      },
    });
    const issue = await gh.issueSnapshot(repo, 1);
    expect(issue.comments.map((c) => c.author)).toEqual(['owner', 'member', 'helper', 'ak-ai-factory[bot]']);
    expect(issue.hiddenComments).toBe(2);
  });

  it('keeps all issue comments with authors: any', async () => {
    const comment = (login: string, association: string) => ({
      user: user(login),
      author_association: association,
      body: `text of ${login}`,
      created_at: '2026-11-25T10:00:00Z',
    });
    const gh = await client({
      issues: {
        get: async () => ({ data: { title: 'T', body: 'B', html_url: 'u' } }),
        listComments: async () => [
          comment('owner', 'OWNER'),
          comment('stranger', 'NONE'),
          comment('past', 'CONTRIBUTOR'),
        ],
      },
    });
    const issue = await gh.issueSnapshot(anyRepo, 1);
    expect(issue.comments.map((c) => c.author)).toEqual(['owner', 'stranger', 'past']);
    expect(issue.hiddenComments).toBe(0);
  });

  it('marks a labeled issue of a NONE or CONTRIBUTOR author as trusted with authors: any', async () => {
    const issue = (number: number, association: string) => ({
      number,
      title: `#${number}`,
      html_url: `u${number}`,
      user: user('someone'),
      author_association: association,
    });
    const gh = await client({ issues: { listForRepo: async () => [issue(1, 'NONE'), issue(2, 'CONTRIBUTOR')] } });
    expect((await gh.listLabeledIssues(anyRepo)).map((i) => i.trusted)).toEqual([true, true]);
    expect((await gh.listLabeledIssues(repo)).map((i) => i.trusted)).toEqual([false, false]);
  });

  it('marks a labeled issue of a person with no access as not trusted', async () => {
    const issue = (number: number, login: string, association: string, type = 'User') => ({
      number,
      title: `#${number}`,
      html_url: `u${number}`,
      user: user(login, type),
      author_association: association,
    });
    const gh = await client({
      issues: {
        listForRepo: async () => [
          issue(1, 'owner', 'OWNER'),
          issue(2, 'stranger', 'NONE'),
          issue(3, 'ak-ai-factory[bot]', 'NONE', 'Bot'),
          { ...issue(4, 'owner', 'OWNER'), pull_request: {} },
        ],
      },
    });
    expect(await gh.listLabeledIssues(repo)).toEqual([
      { number: 1, title: '#1', url: 'u1', author: 'owner', trusted: true },
      { number: 2, title: '#2', url: 'u2', author: 'stranger', trusted: false },
      { number: 3, title: '#3', url: 'u3', author: 'ak-ai-factory[bot]', trusted: true },
    ]);
  });
});
