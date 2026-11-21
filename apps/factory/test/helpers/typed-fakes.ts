import { type RepositoryDto, type RunDto, type RunnerDto, type SpecVersionDto, ZERO_USAGE } from '@ai-factory/shared';
import type { StoredComment } from '../../src/db/comments';
import type { Store } from '../../src/db/store';
import type { Task } from '../../src/domain/task';
import type { GitHubClient } from '../../src/github/client';

/** The compiler checks each method of a fake against `Store`: a renamed or changed method stops the type check. */
export const fakeStore = <K extends keyof Store>(methods: Pick<Store, K>): Pick<Store, K> => methods;

export const fakeGitHub = <K extends keyof GitHubClient>(methods: Pick<GitHubClient, K>): Pick<GitHubClient, K> =>
  methods;

/** The one cast from a partial fake to the class. `Store` and `GitHubClient` have private members, so `Pick` is not enough. */
export const asStore = (fake: Partial<Pick<Store, keyof Store>>): Store => fake as unknown as Store;
export const asGitHub = (fake: Partial<Pick<GitHubClient, keyof GitHubClient>>): GitHubClient =>
  fake as unknown as GitHubClient;

export function taskRow(o: Partial<Task> = {}): Task {
  return {
    id: 1,
    kind: 'task',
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
    withPrs: [],
    statusLabel: null,
    labeledAt: null,
    prMergedAt: null,
    prClosedAt: null,
    prRound: 0,
    prReviewId: null,
    githubWrite: null,
    gitAuthor: null,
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
