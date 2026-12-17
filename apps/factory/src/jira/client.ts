import { fetchWithTimeout } from '../github/fetch';
import type { AdfDoc } from './adf';
import type { JiraSite } from './settings';

export type JiraFetch = (url: string, init: RequestInit) => Promise<Response>;

export class JiraError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'JiraError';
  }
}

export interface JiraUser {
  accountId: string;
  displayName: string;
}

export interface JiraChangeItem {
  field: string;
  fromString?: string | null;
  toString?: string | null;
}

export interface JiraHistory {
  id: string;
  created: string;
  author?: JiraUser;
  items: JiraChangeItem[];
}

export interface JiraComment {
  id: string;
  created: string;
  author?: JiraUser;
  body?: unknown;
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    labels?: string[];
    status?: { name: string };
  };
}

export interface JiraField {
  id: string;
  name: string;
  schema?: { type?: string };
}

export interface JiraTransition {
  id: string;
  name: string;
  to?: { name: string };
  fields?: Record<string, { required?: boolean; name?: string }>;
}

const PAGE = 100;

export class JiraClient {
  constructor(
    readonly write: boolean,
    private readonly fetchFn: JiraFetch = fetchWithTimeout,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  withWrite(write: boolean): JiraClient {
    return new JiraClient(write, this.fetchFn, this.env);
  }

  private envValue(name: string): string {
    const value = this.env[name];
    if (!value) throw new Error(`The environment variable ${name} is not set.`);
    return value;
  }

  private async request<T>(site: JiraSite, method: string, path: string, body?: unknown): Promise<T> {
    const isRead = method === 'GET' || (method === 'POST' && path === '/rest/api/3/search/jql');
    if (!isRead && !this.write) throw new Error(`Jira write is off: ${method} ${path}`);
    const credentials = `${this.envValue(site.emailEnv)}:${this.envValue(site.tokenEnv)}`;
    const res = await this.fetchFn(`${site.url.replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok)
      throw new JiraError(res.status, `Jira answered ${res.status} to ${method} ${path}: ${errorTexts(text)}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  async search(site: JiraSite, jql: string, fields: string[], limit?: number): Promise<JiraIssue[]> {
    const out: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    do {
      const page: { issues: JiraIssue[]; nextPageToken?: string } = await this.request(
        site,
        'POST',
        '/rest/api/3/search/jql',
        { jql, fields, maxResults: limit ?? PAGE, ...(nextPageToken ? { nextPageToken } : {}) },
      );
      out.push(...page.issues);
      nextPageToken = limit === undefined ? page.nextPageToken : undefined;
    } while (nextPageToken);
    return out;
  }

  private async pages<T>(site: JiraSite, path: string, key: 'values' | 'comments'): Promise<T[]> {
    const out: T[] = [];
    for (let startAt = 0; ; ) {
      const page: Record<string, unknown> & { total?: number; isLast?: boolean } = await this.request(
        site,
        'GET',
        `${path}?startAt=${startAt}&maxResults=${PAGE}`,
      );
      const items = (page[key] as T[] | undefined) ?? [];
      out.push(...items);
      startAt += items.length;
      if (items.length === 0 || page.isLast === true || (page.total !== undefined && startAt >= page.total)) return out;
    }
  }

  changelog(site: JiraSite, key: string): Promise<JiraHistory[]> {
    return this.pages(site, `/rest/api/3/issue/${encodeURIComponent(key)}/changelog`, 'values');
  }

  comments(site: JiraSite, key: string): Promise<JiraComment[]> {
    return this.pages(site, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, 'comments');
  }

  issue(site: JiraSite, key: string): Promise<JiraIssue> {
    return this.request(
      site,
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,description,labels,status`,
    );
  }

  fields(site: JiraSite): Promise<JiraField[]> {
    return this.request(site, 'GET', '/rest/api/3/field');
  }

  async issueField(site: JiraSite, key: string, fieldId: string): Promise<Record<string, unknown>> {
    const fields = encodeURIComponent(fieldId);
    const issue = await this.request<{ fields?: Record<string, unknown> }>(
      site,
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`,
    );
    return issue.fields ?? {};
  }

  async transitions(site: JiraSite, key: string, o: { fields?: boolean } = {}): Promise<JiraTransition[]> {
    const res = await this.request<{ transitions: JiraTransition[] }>(
      site,
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}/transitions${o.fields ? '?expand=transitions.fields' : ''}`,
    );
    return res.transitions;
  }

  async transition(site: JiraSite, key: string, transitionId: string): Promise<void> {
    await this.request(site, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
      transition: { id: transitionId },
    });
  }

  async updateLabels(site: JiraSite, key: string, change: { add: string[]; remove: string[] }): Promise<void> {
    const labels = [...change.add.map((add) => ({ add })), ...change.remove.map((remove) => ({ remove }))];
    await this.request(site, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, { update: { labels } });
  }

  async addComment(site: JiraSite, key: string, body: AdfDoc): Promise<void> {
    await this.request(site, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body });
  }

  async addRemoteLink(
    site: JiraSite,
    key: string,
    link: { globalId: string; url: string; title: string },
  ): Promise<void> {
    await this.request(site, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`, {
      globalId: link.globalId,
      object: { url: link.url, title: link.title },
    });
  }

  myself(site: JiraSite): Promise<JiraUser> {
    return this.request(site, 'GET', '/rest/api/3/myself');
  }

  project(site: JiraSite, key: string): Promise<{ key: string; name: string }> {
    return this.request(site, 'GET', `/rest/api/3/project/${encodeURIComponent(key)}`);
  }

  async projectStatuses(site: JiraSite, key: string): Promise<string[]> {
    const types = await this.request<{ statuses: { name: string }[] }[]>(
      site,
      'GET',
      `/rest/api/3/project/${encodeURIComponent(key)}/statuses`,
    );
    return [...new Set(types.flatMap((t) => t.statuses.map((s) => s.name)))];
  }
}

function errorTexts(text: string): string {
  try {
    const body = JSON.parse(text) as { errorMessages?: string[]; errors?: Record<string, string> };
    const messages = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})];
    if (messages.length > 0) return messages.join('; ');
  } catch {
    return text.slice(0, 300);
  }
  return text.slice(0, 300);
}
