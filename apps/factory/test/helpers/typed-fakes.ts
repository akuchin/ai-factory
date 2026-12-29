import { type RepositoryDto, type RunDto, type RunnerDto, type SpecVersionDto, ZERO_USAGE } from '@ai-factory/shared';
import type {
  ApiTokenChange,
  ApiTokenRepository,
  ApiTokenRow,
  NewApiToken,
  Owner,
  Regenerated,
} from '../../src/db/api-tokens';
import type { StoredComment } from '../../src/db/comments';
import type { Store } from '../../src/db/store';
import type { Task } from '../../src/domain/task';
import type { CodeHost } from '../../src/code-host/code-host';
import type { IssueSnapshot } from '../../src/domain/issue';
import type { RepoSettings } from '../../src/config/repo-settings';
import type { Tracker } from '../../src/tracker/tracker';

export type StoreFake = { [K in keyof Store]?: Partial<Store[K]> };

export const fakeStore = (fake: StoreFake): StoreFake => fake;

export type GitHubClient = Omit<CodeHost, 'withWrite' | 'commentOnPullRequest'> & {
  withWrite(write: boolean): GitHubClient;
  setStatusLabel(r: RepoSettings, issueNumber: number, label: string): Promise<void>;
  comment(r: RepoSettings, issueNumber: number, body: string): Promise<void>;
  issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot>;
};

export const fakeGitHub = <K extends keyof GitHubClient>(methods: Pick<GitHubClient, K>): Pick<GitHubClient, K> =>
  methods;

export class MemoryApiTokens implements Pick<ApiTokenRepository, keyof ApiTokenRepository> {
  rows: ApiTokenRow[] = [];
  touches = 0;

  async findByHash(secretHash: string) {
    return this.rows.find((r) => r.secret_hash === secretHash) ?? null;
  }

  async touch(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (row && (!row.last_used_at || row.last_used_at.getTime() < Date.now() - 60_000)) {
      row.last_used_at = new Date();
      this.touches++;
    }
  }

  async listByOwner(owner: Owner) {
    return this.rows
      .filter((r) => r.provider_id === owner.providerId && r.sub === owner.sub)
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }

  async countByOwner(owner: Owner) {
    return (await this.listByOwner(owner)).length;
  }

  async create(id: string, t: NewApiToken) {
    const row: ApiTokenRow = {
      id,
      provider_id: t.providerId,
      sub: t.sub,
      user_name: t.userName,
      name: t.name,
      prefix: t.prefix,
      secret_hash: t.secretHash,
      repos: t.repos,
      roles: t.roles,
      created_at: new Date(),
      expires_at: t.days === null ? null : new Date(Date.now() + t.days * 86_400_000),
      last_used_at: null,
    };
    this.rows.push(row);
    return row;
  }

  async regenerate(id: string, owner: Owner, r: Regenerated) {
    const row = this.rows.find((x) => x.id === id && x.provider_id === owner.providerId && x.sub === owner.sub);
    if (!row) return null;
    Object.assign(row, {
      prefix: r.prefix,
      secret_hash: r.secretHash,
      expires_at: r.days === null ? null : new Date(Date.now() + r.days * 86_400_000),
      repos: r.repos,
      last_used_at: null,
      user_name: r.userName,
      roles: r.roles,
    });
    return row;
  }

  async update(id: string, owner: Owner, c: ApiTokenChange) {
    const row = this.rows.find((x) => x.id === id && x.provider_id === owner.providerId && x.sub === owner.sub);
    if (!row) return null;
    Object.assign(row, { name: c.name, repos: c.repos, user_name: c.userName, roles: c.roles });
    return row;
  }

  async get(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }

  async remove(id: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.id !== id);
    return this.rows.length < before;
  }

  async listAll(filter: { user?: string; repo?: string }) {
    return this.rows.filter(
      (r) =>
        (!filter.user || r.user_name.toLowerCase().includes(filter.user.toLowerCase())) &&
        (!filter.repo || r.repos.includes(filter.repo)),
    );
  }

  async updateOwner(owner: Owner, userName: string, roles: string[]) {
    for (const r of this.rows) {
      if (r.provider_id === owner.providerId && r.sub === owner.sub) Object.assign(r, { user_name: userName, roles });
    }
  }
}

const strict = <T extends object>(target: T, path: string): T =>
  new Proxy(target, {
    get(t, prop, receiver) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (!(prop in t)) throw new Error(`The test Store has no fake for ${path}.${prop}. Add it to the fake.`);
      return Reflect.get(t, prop, receiver);
    },
  });

export const asStore = (fake: StoreFake): Store => {
  const all = { apiTokens: new MemoryApiTokens(), profiles: { updateOwner: async () => undefined }, ...fake };
  const repositories = Object.entries(all).map(([name, r]) => [name, strict(r as object, `Store.${name}`)]);
  return strict(Object.fromEntries(repositories), 'Store') as unknown as Store;
};
export const asGitHub = (fake: Partial<Pick<GitHubClient, keyof GitHubClient>>): GitHubClient =>
  fake as unknown as GitHubClient;

export function splitGitHub(github: GitHubClient): { tracker: Tracker; codeHost: CodeHost } {
  const tracker = {
    write: github.write,
    withWrite: (write: boolean) => splitGitHub(github.withWrite(write)).tracker,
    issueSnapshot: (r: RepoSettings, n: number) => github.issueSnapshot(r, n),
    setStatus: (r: RepoSettings, n: number, status: string) => github.setStatusLabel(r, n, `factory-${status}`),
    comment: (r: RepoSettings, n: number, body: string) => github.comment(r, n, body),
  } as unknown as Tracker;
  const codeHost = {
    ...github,
    withWrite: (write: boolean) => splitGitHub(github.withWrite(write)).codeHost,
    commentOnPullRequest: (r: RepoSettings, n: number, body: string) => github.comment(r, n, body),
    repositoryUrl: (repo: string) => `https://code.test/${repo}`,
    commitUrl: (repo: string, sha: string) => `https://code.test/${repo}/commit/${sha}`,
    fileUrl: (repo: string, branch: string, path: string) => `https://code.test/${repo}/blob/${branch}/${path}`,
  } as unknown as CodeHost;
  return { tracker, codeHost };
}

export function taskRow(o: Partial<Task> = {}): Task {
  return {
    id: 1,
    kind: 'task',
    tracker: 'github',
    issueKey: '1',
    epicId: null,
    storyKey: '',
    story: null,
    storySkipped: false,
    baseBranch: null,
    targetBranch: null,
    mergedSha: null,
    repo: 'test/demo',
    issueNumber: 1,
    title: 'Test task',
    issueUrl: 'https://github.com/test/demo/issues/1',
    workflowId: 'task-1',
    state: 'queued',
    step: null,
    stepState: null,
    round: 0,
    note: null,
    error: null,
    labelPresent: true,
    costUsd: 0,
    totalCostUsd: 0,
    runMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    activeRunId: null,
    activeRunStartedAt: null,
    activeRunWaitingFor: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    finishedAt: null,
    branch: null,
    headSha: null,
    prNumber: null,
    prUrl: null,
    prRepo: null,
    withPrs: [],
    statusLabel: null,
    labeledAt: null,
    prMergedAt: null,
    prClosedAt: null,
    prRound: 0,
    prReviewId: null,
    githubWrite: null,
    gitAuthor: null,
    commitMessage: null,
    branchPrefix: 'factory',
    prConflictBase: null,
    prChecksFailed: null,
    ...o,
  };
}

export function specVersionRow(o: Partial<SpecVersionDto> & { version: number }): SpecVersionDto {
  return {
    content: '',
    baseSha: null,
    runId: 'run-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    mermaidErrors: [],
    questions: [],
    answers: [],
    plan: null,
    repos: null,
    ...o,
  };
}

export function commentRow(o: Partial<StoredComment> = {}): StoredComment {
  return {
    id: 1,
    version: 1,
    blockId: '',
    blockText: '',
    body: '',
    bodyOriginal: null,
    lang: null,
    translated: true,
    author: 'you',
    state: 'open',
    reply: null,
    replyVersion: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    mine: false,
    identity: null,
    ...o,
  };
}

export function runRow(o: Partial<RunDto> = {}): RunDto {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    taskId: 1,
    step: 'code',
    role: 'code',
    kind: 'agent',
    round: 0,
    prRound: 0,
    attempt: 1,
    agent: 'simulated',
    modelTier: null,
    model: null,
    runner: null,
    waitingFor: null,
    state: 'running',
    summary: null,
    error: null,
    findings: [],
    evidence: null,
    neededRepos: null,
    usage: ZERO_USAGE,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null,
    ...o,
  };
}

export function runnerRow(o: Partial<RunnerDto> = {}): RunnerDto {
  return {
    name: 'runner-1',
    type: 'simulated',
    host: 'local',
    slots: 1,
    labels: [],
    busy: 0,
    state: 'online',
    lastSeenAt: null,
    activeRuns: [],
    power: null,
    disk: null,
    ...o,
  };
}

type RepositoryRow = Omit<RepositoryDto, 'authPresent'>;

export function repositoryRow(o: Partial<RepositoryRow> = {}): RepositoryRow {
  return {
    repo: 'a/b',
    label: 'factory',
    runsOn: [],
    runners: [],
    auth: 'token TOKEN',
    checks: [],
    environmentCheck: null,
    onboarding: null,
    checkedAt: null,
    lastPollAt: null,
    lastPollError: null,
    ...o,
  };
}
