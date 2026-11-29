import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type GitHubAuth, GitHubTokens, TOKEN_REFRESH_MARGIN_MS } from '../src/github/auth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const APP: GitHubAuth = { kind: 'app', app: 'personal', appIdEnv: 'APP_ID', privateKeyEnv: 'APP_KEY' };
const HOUR = 3600_000;

function setup(opts: { key?: string; tokenFails?: number[] } = {}) {
  let now = Date.parse('2026-11-17T10:00:00Z');
  let minted = 0;
  const calls: { method: string; path: string; body: unknown; jwt: string }[] = [];
  const fetchFn = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace('https://api.test', '');
    const jwt = String((init.headers as Record<string, string>).authorization).replace('Bearer ', '');
    calls.push({
      method: init.method ?? 'GET',
      path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      jwt,
    });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (path === '/app') return json(200, { slug: 'ak-ai-factory' });
    if (path === '/repos/o/r/installation') return json(200, { id: 7, permissions: { contents: 'write' } });
    if (path === '/repos/o/none/installation') return json(404, { message: 'Not Found' });
    if (path === '/app/installations/7/access_tokens') {
      minted++;
      if (opts.tokenFails?.includes(minted)) return json(404, { message: 'Not Found' });
      return json(201, { token: `ghs_${minted}`, expires_at: new Date(now + HOUR).toISOString() });
    }
    return json(500, { message: `unexpected ${path}` });
  }) as typeof fetch;
  const env = { APP_ID: '5796736', APP_KEY: opts.key ?? Buffer.from(PEM).toString('base64'), PAT: 'github_pat_x' };
  const tokens = new GitHubTokens(env, fetchFn, () => now, 'https://api.test');
  return { tokens, calls, advance: (ms: number) => (now += ms), minted: () => minted };
}

describe('GitHubTokens', () => {
  it('gives the value of the variable for a token', async () => {
    const { tokens, calls } = setup();
    expect(await tokens.token('o/r', { kind: 'token', tokenEnv: 'PAT' })).toBe('github_pat_x');
    expect(calls).toEqual([]);
    expect(tokens.missingEnv({ kind: 'token', tokenEnv: 'NOT_SET' })).toBe('NOT_SET');
    expect(tokens.missingEnv(APP)).toBeNull();
  });

  it('signs a JWT that GitHub accepts: RS256, the App ID, at most 10 minutes', async () => {
    const { tokens, calls } = setup();
    await tokens.app(APP as Extract<GitHubAuth, { kind: 'app' }>);
    const [header, payload, sig] = (calls[0]?.jwt ?? '').split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims.iss).toBe('5796736');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(sig, 'base64url'))).toBe(
      true,
    );
  });

  it('gets a token for one repository and keeps it until 10 minutes before the end', async () => {
    const { tokens, calls, advance } = setup();
    expect(await tokens.token('o/r', APP)).toBe('ghs_1');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /repos/o/r/installation',
      'POST /app/installations/7/access_tokens',
    ]);
    expect(calls[1]?.body).toEqual({ repositories: ['r'] });
    advance(HOUR - TOKEN_REFRESH_MARGIN_MS - 1000);
    expect(await tokens.token('o/r', APP)).toBe('ghs_1');
    advance(2000);
    expect(await tokens.token('o/r', APP)).toBe('ghs_2');
    expect(calls.filter((c) => c.path.endsWith('/installation'))).toHaveLength(1);
  });

  it('gets one token for callers at the same time', async () => {
    const { tokens, minted } = setup();
    const all = await Promise.all([tokens.token('o/r', APP), tokens.token('o/r', APP), tokens.token('o/r', APP)]);
    expect(all).toEqual(['ghs_1', 'ghs_1', 'ghs_1']);
    expect(minted()).toBe(1);
  });

  it('looks for the installation again after a failed token, and tries again on the next call', async () => {
    const { tokens, calls } = setup({ tokenFails: [1] });
    await expect(tokens.token('o/r', APP)).rejects.toMatchObject({ status: 404 });
    expect(await tokens.token('o/r', APP)).toBe('ghs_2');
    expect(calls.filter((c) => c.path.endsWith('/installation'))).toHaveLength(2);
  });

  it('gives the status of GitHub when the App is not installed', async () => {
    const { tokens } = setup();
    await expect(tokens.token('o/none', APP)).rejects.toMatchObject({
      status: 404,
      message: expect.stringContaining('GET /repos/o/none/installation returned 404: Not Found'),
    });
  });

  it('reads the key as PEM text and refuses a value that is not a key', async () => {
    expect(await setup({ key: PEM }).tokens.token('o/r', APP)).toBe('ghs_1');
    await expect(setup({ key: 'bm90IGEga2V5' }).tokens.token('o/r', APP)).rejects.toThrow(
      'APP_KEY does not contain a private key in PEM format or in base64.',
    );
  });

  it('T11: lists the repositories of all installations, all pages, and keeps no token', async () => {
    const page = (n: number, size: number, prefix: string) =>
      Array.from({ length: size }, (_, i) => ({ full_name: `${prefix}/r${n}-${i}`, private: i % 2 === 0 }));
    const requests: string[] = [];
    const fetchFn = (async (url: string | URL | Request, init: RequestInit = {}) => {
      const path = String(url).replace('https://api.test', '');
      const auth = String((init.headers as Record<string, string>).authorization);
      requests.push(`${init.method ?? 'GET'} ${path} ${auth.includes('ghs_') ? 'installation' : 'jwt'}`);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const inst = (id: number) => ({
        id,
        html_url: `https://github.com/settings/installations/${id}`,
        account: { login: `o${id}` },
      });
      if (path === '/app/installations?per_page=100&page=1')
        return json(Array.from({ length: 100 }, (_, i) => inst(i === 0 ? 1 : 1000 + i)));
      if (path === '/app/installations?per_page=100&page=2') return json([inst(2)]);
      if (path.endsWith('/access_tokens'))
        return json({ token: `ghs_${path}`, expires_at: '2030-01-01T00:00:00Z' }, 201);
      if (auth.includes('/app/installations/1/')) {
        if (path.endsWith('page=1')) return json({ repositories: page(1, 100, 'o1') });
        return json({ repositories: page(2, 1, 'o1') });
      }
      if (path.startsWith('/installation/repositories')) return json({ repositories: [] });
      return json({ message: `unexpected ${path}` }, 500);
    }) as typeof fetch;
    const tokens = new GitHubTokens(
      { APP_ID: '5796736', APP_KEY: Buffer.from(PEM).toString('base64') },
      fetchFn,
      Date.now,
      'https://api.test',
    );
    const list = await tokens.installationRepositories(APP as Extract<GitHubAuth, { kind: 'app' }>);
    expect(list).toHaveLength(101);
    expect(list[0]).toMatchObject({ id: 1, account: 'o1', settingsUrl: 'https://github.com/settings/installations/1' });
    expect(list[0]?.repositories).toHaveLength(101);
    expect(list[0]?.repositories[0]).toEqual({ repo: 'o1/r1-0', private: true });
    expect(list.at(-1)).toMatchObject({ id: 2 });
    expect(JSON.stringify(list)).not.toContain('ghs_');
    expect(
      requests.filter((r) => r.includes('/installation/repositories')).every((r) => r.endsWith('installation')),
    ).toBe(true);
  });
});
