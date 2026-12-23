import { createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { requireEnv } from '../env';
import { fetchWithTimeout } from '../net/fetch';

export type GitHubAuth =
  | { kind: 'token'; tokenEnv: string }
  | { kind: 'app'; app: string; appIdEnv: string; privateKeyEnv: string };

export function describeAuth(auth: GitHubAuth): string {
  return auth.kind === 'token' ? `token ${auth.tokenEnv}` : `app ${auth.app}`;
}

export function authEnvNames(auth: GitHubAuth): string[] {
  return auth.kind === 'token' ? [auth.tokenEnv] : [auth.appIdEnv, auth.privateKeyEnv];
}

class GitHubAppError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitHubAppError';
  }
}

interface AppInfo {
  slug: string;
}

interface InstallationInfo {
  id: number;
  permissions: Record<string, string>;
}

export interface InstallationRepositories {
  id: number;
  account: string;
  settingsUrl: string;
  repositories: { repo: string; private: boolean }[];
}

const PAGE_SIZE = 100;

export const TOKEN_REFRESH_MARGIN_MS = 10 * 60_000;

export class GitHubTokens {
  private readonly installations = new Map<string, InstallationInfo>();
  private readonly tokens = new Map<string, Promise<{ token: string; expiresAt: number }>>();
  private readonly keys = new Map<string, { source: string; key: KeyObject }>();

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchFn: typeof fetch = fetchWithTimeout,
    private readonly now: () => number = Date.now,
    private readonly apiUrl = 'https://api.github.com',
  ) {}

  missingEnv(auth: GitHubAuth): string | null {
    return authEnvNames(auth).find((name) => !this.env[name]) ?? null;
  }

  async token(repo: string, auth: GitHubAuth): Promise<string> {
    if (auth.kind === 'token') return requireEnv(this.env, auth.tokenEnv);
    const key = `${auth.app} ${repo}`;
    const cached = this.tokens.get(key);
    if (cached) {
      const t = await cached.catch(() => null);
      if (t && t.expiresAt - this.now() > TOKEN_REFRESH_MARGIN_MS) return t.token;
      if (this.tokens.get(key) !== cached) return this.token(repo, auth);
    }
    const next = this.createToken(repo, auth);
    this.tokens.set(key, next);
    next.catch(() => {
      if (this.tokens.get(key) === next) this.tokens.delete(key);
    });
    return (await next).token;
  }

  async app(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<AppInfo> {
    const data = await this.request<{ slug: string }>(auth, 'GET', '/app');
    return { slug: data.slug };
  }

  async installation(repo: string, auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<InstallationInfo> {
    const key = `${auth.app} ${repo}`;
    const cached = this.installations.get(key);
    if (cached) return cached;
    const data = await this.request<{ id: number; permissions: Record<string, string> }>(
      auth,
      'GET',
      `/repos/${repo}/installation`,
    );
    const info = { id: data.id, permissions: data.permissions ?? {} };
    this.installations.set(key, info);
    return info;
  }

  async installationRepositories(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<InstallationRepositories[]> {
    const installations = await this.pages<{ id: number; html_url: string; account: { login: string } | null }>(
      '/app/installations',
      (path) => this.request(auth, 'GET', path),
    );
    const result: InstallationRepositories[] = [];
    for (const inst of installations) {
      const { token } = await this.request<{ token: string }>(
        auth,
        'POST',
        `/app/installations/${inst.id}/access_tokens`,
        {},
      );
      const repositories = await this.pages<{ full_name: string; private: boolean }>(
        '/installation/repositories',
        (path) =>
          this.request<{ repositories: { full_name: string; private: boolean }[] }>(
            auth,
            'GET',
            path,
            undefined,
            token,
          ).then((r) => r.repositories),
      );
      result.push({
        id: inst.id,
        account: inst.account?.login ?? '',
        settingsUrl: inst.html_url,
        repositories: repositories.map((r) => ({ repo: r.full_name, private: r.private })),
      });
    }
    return result;
  }

  private async pages<T>(path: string, get: (path: string) => Promise<T[]>): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const items = await get(`${path}?per_page=${PAGE_SIZE}&page=${page}`);
      all.push(...items);
      if (items.length < PAGE_SIZE) return all;
    }
  }

  private async createToken(repo: string, auth: Extract<GitHubAuth, { kind: 'app' }>) {
    const inst = await this.installation(repo, auth);
    try {
      const data = await this.request<{ token: string; expires_at: string }>(
        auth,
        'POST',
        `/app/installations/${inst.id}/access_tokens`,
        { repositories: [repo.split('/')[1]] },
      );
      return { token: data.token, expiresAt: Date.parse(data.expires_at) };
    } catch (err) {
      this.installations.delete(`${auth.app} ${repo}`);
      throw err;
    }
  }

  private async request<T>(
    auth: Extract<GitHubAuth, { kind: 'app' }>,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    bearer?: string,
  ): Promise<T> {
    const res = await this.fetchFn(`${this.apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${bearer ?? this.jwt(auth)}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'ai-factory',
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {}
      throw new GitHubAppError(
        `GitHub App ${auth.app}: ${method} ${path} returned ${res.status}: ${message}`,
        res.status,
      );
    }
    return JSON.parse(text) as T;
  }

  private jwt(auth: Extract<GitHubAuth, { kind: 'app' }>): string {
    const appId = requireEnv(this.env, auth.appIdEnv);
    const now = Math.floor(this.now() / 1000);
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const data = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: appId })}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), this.privateKey(auth)).toString('base64url')}`;
  }

  private privateKey(auth: Extract<GitHubAuth, { kind: 'app' }>): KeyObject {
    const source = requireEnv(this.env, auth.privateKeyEnv);
    const cached = this.keys.get(auth.privateKeyEnv);
    if (cached && cached.source === source) return cached.key;
    const pem = source.includes('-----BEGIN') ? source : Buffer.from(source, 'base64').toString('utf8');
    let key: KeyObject;
    try {
      key = createPrivateKey(pem);
    } catch {
      throw new Error(`${auth.privateKeyEnv} does not contain a private key in PEM format or in base64.`);
    }
    this.keys.set(auth.privateKeyEnv, { source, key });
    return key;
  }
}
