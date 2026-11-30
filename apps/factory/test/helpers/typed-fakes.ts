import { type RepositoryDto, type RunDto, type RunnerDto, type SpecVersionDto, ZERO_USAGE } from '@ai-factory/shared';
import type { StoredComment } from '../../src/db/comments';
import type { Store } from '../../src/db/store';
import type { Task } from '../../src/domain/task';
import type { CodeHost } from '../../src/github/code-host';
import type { IssueSnapshot } from '../../src/domain/issue';
import type { RepoSettings } from '../../src/github/github';
import type { Tracker } from '../../src/tracker/tracker';

export const fakeStore = <K extends keyof Store>(methods: Pick<Store, K>): Pick<Store, K> => methods;

export type GitHubClient = Omit<CodeHost, 'withWrite' | 'commentOnPullRequest'> & {
  withWrite(write: boolean): GitHubClient;
  setStatusLabel(r: RepoSettings, issueNumber: number, label: string): Promise<void>;
  comment(r: RepoSettings, issueNumber: number, body: string): Promise<void>;
  issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot>;
};

export const fakeGitHub = <K extends keyof GitHubClient>(methods: Pick<GitHubClient, K>): Pick<GitHubClient, K> =>
  methods;

export const asStore = (fake: Partial<Pick<Store, keyof Store>>): Store => fake as unknown as Store;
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
    prConflictBase: null,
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
    checkedAt: null,
    lastPollAt: null,
    lastPollError: null,
    ...o,
  };
}
