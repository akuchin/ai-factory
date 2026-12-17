import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubIssueRef } from '../src/domain/task';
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

describe('GitHubAccess write setting', () => {
  it('R9: reads the setting at each request', async () => {
    const { GitHubAccess } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const { ConfigHolder } = await import('../src/config-holder');
    const holder = new ConfigHolder({ github: { write: true } } as never);
    const gh = new GitHubAccess(() => holder.current().github.write, new GitHubTokens({}));
    expect(gh.write).toBe(true);
    await holder.replace({ github: { write: false } } as never);
    expect(gh.write).toBe(false);
    await holder.replace({ github: { write: true } } as never);
    expect(gh.write).toBe(true);
    expect(new GitHubAccess(false, new GitHubTokens({})).write).toBe(false);
  });

  it('R5: withWrite gives a view with a fixed value', async () => {
    const { GitHubAccess, GitHubCodeHost } = await import('../src/github/github');
    const { GitHubTracker } = await import('../src/github/tracker');
    const { GitHubTokens } = await import('../src/github/auth');
    const { ConfigHolder } = await import('../src/config-holder');
    const holder = new ConfigHolder({ github: { write: false } } as never);
    const access = new GitHubAccess(() => holder.current().github.write, new GitHubTokens({ TOK: 'x' }));
    const on = new GitHubTracker(access).withWrite(true);
    const off = new GitHubTracker(access).withWrite(false);
    const offHost = new GitHubCodeHost(access).withWrite(false);
    await holder.replace({ github: { write: true } } as never);
    expect(on.write).toBe(true);
    expect(off.write).toBe(false);
    await expect(
      off.comment(
        { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x', authors: 'trusted' },
        '1',
        'text',
      ),
    ).rejects.toThrow('GitHub writes are off');
    expect(offHost.write).toBe(false);
    await expect(
      offHost.commentOnPullRequest(
        { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x', authors: 'trusted' },
        1,
        'text',
      ),
    ).rejects.toThrow('GitHub writes are off');
  });
});

describe('GitHubCodeHost.pullRequestEnd', () => {
  it('maps mergeable, mergeable_state, and base.ref', async () => {
    const { GitHubAccess, GitHubCodeHost } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const gh = new GitHubCodeHost(access);
    const answer = (data: Record<string, unknown>) => {
      (access as unknown as { client: () => unknown }).client = () => ({ pulls: { get: async () => ({ data }) } });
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

describe('GitHubCodeHost.upsertPullRequest', () => {
  it('refuses an existing PR with a different required base', async () => {
    const { GitHubAccess, GitHubCodeHost } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const update = vi.fn();
    (access as unknown as { client: () => unknown }).client = () => ({
      pulls: { list: async () => ({ data: [{ number: 7, base: { ref: 'main' } }] }), update },
    });
    const repo = { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'x' } as never;
    await expect(
      new GitHubCodeHost(access).upsertPullRequest(repo, {
        head: 'factory/1',
        base: 'BU-master',
        title: 'Title',
        body: 'Body',
        draft: false,
        enforceBase: true,
      }),
    ).rejects.toThrow('targets main, not BU-master');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('GitHubTracker trusted authors', () => {
  const repo = { repo: 'o/r', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'factory', authors: 'trusted' } as never;
  const anyRepo = { ...(repo as object), authors: 'any' } as never;
  const user = (login: string, type = 'User') => ({ login, type });

  async function client(api: Record<string, unknown>) {
    const { GitHubAccess } = await import('../src/github/github');
    const { GitHubTracker } = await import('../src/github/tracker');
    const { GitHubTokens } = await import('../src/github/auth');
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const octokit = { ...api, paginate: async (fn: () => Promise<unknown>) => fn() };
    (access as unknown as { client: () => unknown }).client = () => octokit;
    return new GitHubTracker(access);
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
        get: async () => ({
          data: { title: 'T', body: 'Details\nTarget: bu-main', html_url: 'u' },
        }),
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
    const issue = await gh.issueSnapshot(repo, '1');
    expect(issue.body).toBe('Details\nTarget: bu-main');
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
    const issue = await gh.issueSnapshot(anyRepo, '1');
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
    expect((await gh.triggeredIssues(anyRepo)).map((i) => i.trusted)).toEqual([true, true]);
    expect((await gh.triggeredIssues(repo)).map((i) => i.trusted)).toEqual([false, false]);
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
    expect(await gh.triggeredIssues(repo)).toEqual([
      { ...githubIssueRef(1, '#1', 'u1'), author: 'owner', trusted: true },
      { ...githubIssueRef(2, '#2', 'u2'), author: 'stranger', trusted: false },
      { ...githubIssueRef(3, '#3', 'u3'), author: 'ak-ai-factory[bot]', trusted: true },
    ]);
  });
});

describe('GitHubCodeHost bootstrap calls', () => {
  const R = { repo: 'org/a', auth: { kind: 'token', env: 'X' }, label: 'f', authors: 'trusted' } as never;
  const make = async () => {
    const { GitHubAccess, GitHubCodeHost } = await import('../src/github/github');
    const { GitHubTokens } = await import('../src/github/auth');
    return new GitHubCodeHost(new GitHubAccess(true, new GitHubTokens({})));
  };

  it('R6: refuses a branch that is not a factory branch', async () => {
    const host = await make();
    await expect(host.resetBranch(R, { branch: 'main', sha: 'a' })).rejects.toThrow(/only its own branches/);
    await expect(
      host.commitFiles(R, { branch: 'main', message: 'm', author: { name: 'a', email: 'a@b.c' }, files: [] }),
    ).rejects.toThrow(/only its own branches/);
  });

  it('deletes only a branch under the branch prefix of the task', async () => {
    const host = await make();
    await expect(host.deleteBranch(R, 'main', 'factory')).rejects.toThrow(/only its own branches/);
    await expect(host.deleteBranch(R, 'factory/ng/12', 'ai-factory')).rejects.toThrow(/only its own branches/);
  });

  it('R5: findOpenPullRequest sends the head filter', async () => {
    const host = await make();
    const seen: unknown[] = [];
    (host as unknown as { client: unknown }).client = () => ({
      pulls: {
        list: async (o: unknown) => {
          seen.push(o);
          return { data: [{ number: 4, html_url: 'https://x/4' }] };
        },
      },
    });
    expect(await host.findOpenPullRequest(R, 'ai-factory/bootstrap')).toEqual({ number: 4, url: 'https://x/4' });
    expect(seen).toEqual([{ owner: 'org', repo: 'a', state: 'open', head: 'org:ai-factory/bootstrap', per_page: 1 }]);
  });
});

describe('GitHubAccess clients', () => {
  const tokenAuth = (tokenEnv: string) => ({ kind: 'token' as const, tokenEnv });

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function setup() {
    const { GitHubAccess } = await import('../src/github/github');
    const seen: string[] = [];
    const tokens = {
      token: async (_repo: string, auth: { tokenEnv: string }) => {
        seen.push(auth.tokenEnv);
        return 't';
      },
    };
    return { access: new GitHubAccess(true, tokens as never), seen };
  }

  async function send(
    octokit: ReturnType<InstanceType<typeof import('../src/github/github').GitHubAccess>['client']>,
    route: string,
  ) {
    return octokit.request(route).then(
      () => 'sent',
      (err: Error) => err.message,
    );
  }

  it('R4: signs with the auth of the current configuration', async () => {
    const { access, seen } = await setup();
    await send(access.client({ repo: 'a/b', auth: tokenAuth('OLD') }), 'GET /repos/a/b');
    await send(access.client({ repo: 'a/b', auth: tokenAuth('NEW') }), 'GET /repos/a/b');
    expect(seen).toEqual(['OLD', 'NEW']);
  });

  it('R6: two withWrite(true) views share one client', async () => {
    const { access } = await setup();
    const r = { repo: 'a/b', auth: tokenAuth('X') };
    expect(access.withWrite(true).client(r)).toBe(access.withWrite(true).client(r));
    expect(access.withWrite(true).client(r)).not.toBe(access.withWrite(false).client(r));
  });

  it('R5: a client of withWrite(false) refuses a write when a client of withWrite(true) exists', async () => {
    const { access } = await setup();
    const r = { repo: 'a/b', auth: tokenAuth('X') };
    const on = await send(access.withWrite(true).client(r), 'POST /repos/{owner}/{repo}/pulls');
    expect(on).toBe('sent');
    const off = await send(access.withWrite(false).client(r), 'POST /repos/{owner}/{repo}/pulls');
    expect(off).toMatch(/writes are off/);
  });
});

describe('GitHubTracker.issueFieldValue', () => {
  const repo = { repo: 'org/project', auth: { kind: 'token', tokenEnv: 'TOK' }, label: 'factory' } as never;

  async function tracker(request: (route: string) => Promise<unknown>) {
    const { GitHubAccess } = await import('../src/github/github');
    const { GitHubTracker } = await import('../src/github/tracker');
    const { GitHubTokens } = await import('../src/github/auth');
    const access = new GitHubAccess(true, new GitHubTokens({}));
    (access as unknown as { client: () => unknown }).client = () => ({ request });
    return new GitHubTracker(access);
  }

  it('resolves a named text field and reads its issue value', async () => {
    const calls: string[] = [];
    const gh = await tracker(async (route) => {
      calls.push(route);
      return {
        data:
          route === 'GET /orgs/{org}/issue-fields'
            ? [{ id: 8, name: 'Release branch', data_type: 'text' }]
            : [{ issue_field_id: 8, data_type: 'text', value: 'release/candidate' }],
      };
    });
    expect(await gh.issueFieldValue(repo, '12', 'Release branch')).toBe('release/candidate');
    expect(calls).toEqual([
      'GET /orgs/{org}/issue-fields',
      'GET /repos/{owner}/{repo}/issues/{issue_number}/issue-field-values',
    ]);
  });

  it('rejects missing, ambiguous, and non-text fields without a default', async () => {
    const fieldValue = async (fields: unknown[]) => {
      const gh = await tracker(async () => ({ data: fields }));
      return gh.issueFieldValue(repo, '12', 'Release branch');
    };
    await expect(fieldValue([])).rejects.toThrow(/missing or inaccessible/);
    await expect(
      fieldValue([
        { id: 8, name: 'Release branch', data_type: 'text' },
        { id: 9, name: 'release branch', data_type: 'text' },
      ]),
    ).rejects.toThrow(/ambiguous/);
    await expect(fieldValue([{ id: 8, name: 'Release branch', data_type: 'date' }])).rejects.toThrow(
      /not a text field/,
    );
  });

  it('uses an empty value as no selection and propagates tracker access errors', async () => {
    const empty = await tracker(async (route) => ({
      data: route === 'GET /orgs/{org}/issue-fields' ? [{ id: 8, name: 'Release branch', data_type: 'text' }] : [],
    }));
    expect(await empty.issueFieldValue(repo, '12', 'Release branch')).toBeNull();
    const inaccessible = await tracker(async () => {
      throw new Error('Forbidden');
    });
    await expect(inaccessible.issueFieldValue(repo, '12', 'Release branch')).rejects.toThrow('Forbidden');
  });
});
