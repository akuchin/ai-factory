import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepoSettings } from '../src/config/repo-settings';
import { GitHubTokens } from '../src/github/auth';
import { GitHubAccess, GitHubCodeHost } from '../src/github/github';

const repo = { repo: 'org/a', auth: { kind: 'token', tokenEnv: 'TOK' } } as RepoSettings;
const FILE = `${'a'.repeat(64)}.png`;
const signal = () => AbortSignal.timeout(5000);

type Reply = (method: string, path: string, body: Record<string, unknown>) => [number, unknown];

function codeHost(reply: Reply) {
  const calls: { route: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ route: `${method} ${url.host}${url.pathname}`, body });
    const [status, data] = reply(method, url.pathname, body);
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  });
  const host = new GitHubCodeHost(new GitHubAccess(true, new GitHubTokens({ TOK: 'x' })));
  return { host, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe('the attachment upload', () => {
  const upload = (url: string) => {
    const t = codeHost((method) => (method === 'GET' ? [200, { id: 7 }] : [201, { url }]));
    const bytes = new Uint8Array([1]);
    return {
      ...t,
      done: t.host.uploadAttachment(repo, { name: 'a.png', contentType: 'image/png', bytes, signal: signal() }),
    };
  };

  it('posts to the upload host and returns the address', async () => {
    const t = upload('https://github.com/user-attachments/assets/1b2c');
    expect(await t.done).toBe('https://github.com/user-attachments/assets/1b2c');
    expect(t.calls.at(-1)?.route).toBe('POST uploads.github.com/user-attachments/assets');
  });

  it('refuses an address on another host', async () => {
    await expect(upload('https://evil.example/user-attachments/assets/1').done).rejects.toThrow(
      'no correct attachment address',
    );
  });
});

describe('the assets branch', () => {
  function branch(o: { head?: string; files?: string[]; moves?: number } = {}) {
    let moves = o.moves ?? 0;
    return codeHost((method, path) => {
      if (path.includes('/git/ref/')) return o.head ? [200, { object: { sha: o.head } }] : [404, {}];
      if (method === 'GET' && path.includes('/git/commits/')) return [200, { tree: { sha: 'tree0' } }];
      if (method === 'GET' && path.includes('/git/trees/'))
        return [200, { truncated: false, tree: (o.files ?? []).map((p) => ({ path: p })) }];
      if (method === 'PATCH') return moves-- > 0 ? [422, {}] : [200, {}];
      return [201, { sha: path.endsWith('/commits') ? 'commit1' : 'sha1' }];
    });
  }
  const commit = (host: GitHubCodeHost, name = 'factory/assets') =>
    host.commitAsset(repo, { branch: name, path: FILE, bytes: new Uint8Array([1]), signal: signal() });

  it('starts with a commit with no parent', async () => {
    const t = branch();
    expect(await commit(t.host)).toBe(`https://github.com/org/a/blob/commit1/${FILE}?raw=true`);
    expect(t.calls.find((c) => c.route.endsWith('/git/commits'))?.body.parents).toEqual([]);
    expect(t.calls.at(-1)?.body.ref).toBe('refs/heads/factory/assets');
  });

  it('reads the head again after another write and never forces', async () => {
    const t = branch({ head: 'h', moves: 1 });
    await commit(t.host);
    const updates = t.calls.filter((c) => c.route.startsWith('PATCH'));
    expect(updates.map((c) => c.body.force)).toEqual([false, false]);
  });

  it('refuses a branch with a foreign file', async () => {
    const t = branch({ head: 'h', files: ['README.md'] });
    await expect(commit(t.host)).rejects.toThrow('not screenshots of the factory');
    expect(t.calls.filter((c) => !c.route.startsWith('GET'))).toEqual([]);
  });

  it('refuses another branch', async () => {
    const t = branch();
    await expect(commit(t.host, 'main')).rejects.toThrow('only screenshots to its assets branch');
    expect(t.calls).toEqual([]);
  });
});
