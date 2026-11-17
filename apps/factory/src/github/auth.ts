import { createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { requireEnv } from '../env';
import { fetchWithTimeout } from './fetch';

export type GitHubAuth =
  | { kind: 'token'; tokenEnv: string }
  | { kind: 'app'; app: string; appIdEnv: string; privateKeyEnv: string };

export function describeAuth(auth: GitHubAuth): string {
  return auth.kind === 'token' ? `token ${auth.tokenEnv}` : `app ${auth.app}`;
}

export function authEnvNames(auth: GitHubAuth): string[] {
  return auth.kind === 'token' ? [auth.tokenEnv] : [auth.appIdEnv, auth.privateKeyEnv];
}

/** Has the same "status" field as the errors of Octokit, so one check reads both. */
export class GitHubAppError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitHubAppError';
  }
}

export interface AppInfo {
  slug: string;
}

export interface InstallationInfo {
  id: number;
  /** For example { contents: 'write', issues: 'write', metadata: 'read' }. */
  permissions: Record<string, string>;
}

/**
 * GitHub gives an installation token for 1 hour. A fetch or a push must not start with a token that expires
 * during the transfer, so the factory gets a new token when less than this time is left.
 */
export const TOKEN_REFRESH_MARGIN_MS = 10 * 60_000;

/**
 * Gives the token of a repository: the value of a variable, or an installation token of a GitHub App.
 * An installation token can see only the repository that it is for, as a fine-grained token of one repository.
 */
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

  /** The first variable that is not set, or null. */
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
      // The person can remove the installation or the repository from it. The next call looks for it again.
      this.installations.delete(`${auth.app} ${repo}`);
      throw err;
    }
  }

  private async request<T>(
    auth: Extract<GitHubAuth, { kind: 'app' }>,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await this.fetchFn(`${this.apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.jwt(auth)}`,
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

  /**
   * GitHub accepts a JWT for at most 10 minutes. "iat" is 60 s in the past because the clock of GitHub
   * can be behind the clock of the factory.
   */
  private jwt(auth: Extract<GitHubAuth, { kind: 'app' }>): string {
    const appId = requireEnv(this.env, auth.appIdEnv);
    const now = Math.floor(this.now() / 1000);
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const data = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: appId })}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), this.privateKey(auth)).toString('base64url')}`;
  }

  /** The variable has the PEM file, or the PEM file in base64 on one line. */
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
