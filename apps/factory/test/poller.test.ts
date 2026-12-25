import { WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from '@temporalio/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { type FollowedPr, githubIssueRef } from '../src/domain/task';
import type { PrReview, PullRequestEnd } from '../src/github/code-host';
import { ISSUE_BRANCH_REFUSAL, ISSUE_REFUSAL, ISSUE_TITLE_REFUSAL } from '../src/poller/issue-intake';
import { Poller } from '../src/poller/poller';
import { nextConflictBase } from '../src/poller/pr-follower';
import { GitHubPullRequestSource, selectPullRequestSource } from '../src/github/pr-source';
import { SimulatedPullRequestSource } from '../src/github/simulated-pr';
import { trackerStatusOf } from '../src/tracker/tracker';
import { cancelSignal, prEventSignal, resolveConflictSignal } from '../src/temporal/signals';
import { taskWorkflow } from '../src/temporal/workflows';
import { defaultPipeline } from './helpers/defaults';

const ref = (number: number) => githubIssueRef(number, 't', 'u');

const config = {
  pollIntervalSeconds: 30,
  temporal: { taskQueue: 'q' },
  github: { write: true, branchLabelPrefix: 'base:' },
  repositories: [
    { repo: 'o/a', label: 'factory', branches: [], branchPrefix: 'factory', commitMessage: {}, with: [] },
    { repo: 'o/b', label: 'factory', branches: [], branchPrefix: 'factory', commitMessage: {} },
  ],
} as unknown as Config;

function setup(
  opts: {
    setRepoPoll?: () => Promise<void>;
    followed?: FollowedPr[];
    end?: Partial<PullRequestEnd>;
    setPrConflict?: () => Promise<void>;
    reviews?: Partial<PrReview>[];
    otherReviews?: Partial<PrReview>[];
    issueBody?: string;
    signal?: () => Promise<void>;
    authors?: 'trusted' | 'any';
    jira?: boolean;
    noPr?: { id: number; key: string; workflowId: string; since: Date }[];
    movedOut?: boolean;
    branchPrefix?: string;
    branches?: string[];
    existing?: string[];
    started?: boolean;
    checkRuns?: Record<string, unknown>[];
    statuses?: Record<string, unknown>[];
    checksError?: boolean;
    ignore?: string[];
    app?: boolean;
  } = {},
) {
  const store = {
    repositories: {
      setRepoPoll: vi.fn((_repo: string, _err: string | null) =>
        opts.setRepoPoll ? opts.setRepoPoll() : Promise.resolve(),
      ),
    },
    tasks: {
      syncLabelPresence: vi.fn(async () => {}),
      ensureTask: vi.fn(),
      markWorkflowStarted: vi.fn(),
      setTargetBranch: vi.fn(async () => {}),
      startedTaskExists: vi.fn(async () => opts.started ?? false),
      saveTaskSettings: vi.fn(async () => {}),
      setLabeledAt: vi.fn(),
      tasksWithoutPr: vi.fn(async () => opts.noPr ?? []),
      lastIssueBody: vi.fn(async () => opts.issueBody ?? null),
      getTaskExtra: vi.fn(async () => ({
        pipeline: { ...defaultPipeline('simulated'), prChecksIgnore: opts.ignore ?? [] },
      })),
      getTask: vi.fn(async () => ({
        id: 5,
        prNumber: opts.followed?.[0] ? opts.followed[0].prNumber : 9,
        prRound: 0,
        round: 2,
        kind: 'task',
        repo: 'o/a',
        issueNumber: 7,
        issueKey: '7',
        statusLabel: null,
        githubWrite: null,
        gitAuthor: null,
      })),
      setTaskState: vi.fn(async () => {}),
      setStatusLabel: vi.fn(async () => {}),
    },
    prs: {
      listFollowedPrs: vi.fn(async (repo: string) => (repo === 'o/a' ? (opts.followed ?? []) : [])),
      setPrEnd: vi.fn(async () => {}),
      setPrConflict: vi.fn(async (_taskId: number, _base: string | null) =>
        opts.setPrConflict ? opts.setPrConflict() : undefined,
      ),
    },
  };
  const github = {
    write: true,
    setStatus: vi.fn(async () => {}),
    comment: vi.fn(async () => {}),
    issueSnapshot: vi.fn(async () => ({ comments: [] as { body: string }[] })),
    triggeredIssues: vi.fn(async (_repo: { label: string; repo: string }): Promise<unknown[]> => []),
    triggeredAt: vi.fn(),
    linkTask: vi.fn(async () => {}),
    movedOutByPerson: vi.fn(async () => opts.movedOut ?? false),
    withWrite() {
      return this;
    },
    pullRequestEnd: vi.fn(
      async (): Promise<PullRequestEnd> => ({
        open: true,
        mergedAt: null,
        closedAt: null,
        mergeable: true,
        mergeableState: 'clean',
        baseRef: 'main',
        headSha: 'sha-head',
        ...opts.end,
      }),
    ),
    listCheckRuns: vi.fn(async () => {
      if (opts.checksError) throw new Error('Checks are not readable');
      return (opts.checkRuns ?? []).map((r) => ({
        id: 1,
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        detailsUrl: null,
        outputTitle: null,
        outputSummary: null,
        app: null,
        ...r,
      }));
    }),
    combinedStatus: vi.fn(async () =>
      (opts.statuses ?? []).map((s) => ({ context: 'ci', state: 'success', description: null, targetUrl: null, ...s })),
    ),
    listReviews: vi.fn(async (_repo: { repo: string }, number: number) =>
      ((number === 9 ? opts.reviews : opts.otherReviews) ?? []).map((r) => ({
        id: 1,
        state: 'CHANGES_REQUESTED',
        author: 'alice',
        association: 'MEMBER',
        body: '',
        url: null,
        submittedAt: null,
        ...r,
      })),
    ),
  };
  const codeHost = {
    defaultBranchReader: vi.fn(async () => ({ branch: 'master', sha: 's', read: async () => null })),
    branchExists: vi.fn(async (_r: unknown, b: string) => (opts.existing ?? ['de-master', 'uk-master']).includes(b)),
  };
  const signals: { workflowId: string; signal: string; event: unknown }[] = [];
  const start = vi.fn(async (_workflow: unknown, _options: { workflowId: string }): Promise<void> => {});
  const temporal = {
    workflow: {
      start,
      getHandle: (workflowId: string) => ({
        signal: async (def: { name: string }, event: unknown) => {
          if (opts.signal) await opts.signal();
          signals.push({ workflowId, signal: def.name, event });
        },
      }),
    },
  };
  const holder = new ConfigHolder({
    ...config,
    publicUrl: 'http://factory',
    repositories: config.repositories.map((r) => ({
      ...r,
      ...(opts.app || opts.followed?.some((f) => f.state === 'pr_checks')
        ? { auth: opts.app ? { kind: 'app', appIdEnv: 'TEST_APP_ID' } : { kind: 'token', tokenEnv: 'TEST_TOKEN' } }
        : {}),
      ...(opts.authors ? { authors: opts.authors } : {}),
      ...(opts.branchPrefix ? { branchPrefix: opts.branchPrefix } : {}),
      ...(opts.branches ? { branches: opts.branches } : {}),
      ...(opts.jira && r.repo === 'o/a' ? { jira: { project: 'PROJ' } } : {}),
    })),
  } as unknown as Config);
  const poller = new Poller(
    holder,
    store as never,
    github as never,
    selectPullRequestSource(
      new SimulatedPullRequestSource(store as never),
      new GitHubPullRequestSource(github as never),
    ),
    temporal as never,
    codeHost as never,
  );
  return { poller, store, github, signals, holder, start };
}

const followed = (o: Partial<FollowedPr> = {}): FollowedPr => ({
  taskId: 5,
  prNumber: 9,
  prRepo: null,
  state: 'pr_ready',
  workflowId: 'task:o/a#5',
  prReviewId: null,
  prRound: 0,
  prConflictBase: null,
  baseBranch: null,
  otherPrs: [],
  ...o,
});

const logged = (spy: { mock: { calls: unknown[][] } }, text: string) =>
  spy.mock.calls.some((c) => String(c[0]).includes('[poller]') && String(c[0]).includes(text));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const jiraIssue = (key: string, trusted = true) => ({
  tracker: 'jira' as const,
  key,
  number: null,
  title: 'J',
  url: `u/${key}`,
  author: 'p',
  trusted,
  branchValues: [] as string[],
});

describe('Poller with Jira', () => {
  const ensure = (store: ReturnType<typeof setup>['store'], started = false) =>
    store.tasks.ensureTask.mockResolvedValue({
      id: 5,
      createdAt: new Date(),
      labeledAt: new Date(),
      workflowStarted: started,
    });

  it('starts one workflow with the Jira ID, adds the link, and syncs by key', async () => {
    const { poller, store, github, start } = setup({ jira: true });
    github.triggeredIssues.mockImplementation(async (r) =>
      (r as { jira?: unknown }).jira ? [jiraIssue('PROJ-1')] : [],
    );
    ensure(store);
    await poller.pollAll();
    expect(start.mock.calls[0]?.[1]).toMatchObject({ workflowId: 'task:jira:PROJ-1' });
    expect(store.tasks.syncLabelPresence).toHaveBeenCalledWith('o/a', 'jira', ['PROJ-1']);
    expect(github.linkTask).toHaveBeenCalledTimes(1);
    expect(github.linkTask.mock.calls[0]).toMatchObject([
      expect.anything(),
      'PROJ-1',
      'http://factory/tasks/5',
      expect.any(String),
    ]);
  });

  it('starts nothing again for a task with a started workflow', async () => {
    const { poller, store, github, start } = setup({ jira: true });
    github.triggeredIssues.mockImplementation(async (r) =>
      (r as { jira?: unknown }).jira ? [jiraIssue('PROJ-1')] : [],
    );
    ensure(store, true);
    await poller.pollAll();
    await poller.pollAll();
    expect(github.linkTask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('sends one cancel signal when a person moved the issue out before the PR', async () => {
    const noPr = [{ id: 8, key: 'PROJ-3', workflowId: 'task:jira:PROJ-3', since: new Date(0) }];
    const { poller, signals } = setup({ jira: true, noPr, movedOut: true });
    await poller.pollAll();
    await poller.pollAll();
    expect(signals).toEqual([{ workflowId: 'task:jira:PROJ-3', signal: cancelSignal.name, event: undefined }]);
  });

  it('sends no cancel signal for the factory account', async () => {
    const noPr = [{ id: 8, key: 'PROJ-3', workflowId: 'task:jira:PROJ-3', since: new Date(0) }];
    const { poller, signals } = setup({ jira: true, noPr, movedOut: false });
    await poller.pollAll();
    expect(signals).toEqual([]);
  });
});

describe('Poller', () => {
  it('T1: continues when setRepoPoll fails', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, github, store } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    await expect(poller.pollAll()).resolves.toBeUndefined();
    expect(github.triggeredIssues).toHaveBeenCalledTimes(2);
    expect(store.prs.listFollowedPrs).toHaveBeenCalledTimes(2);
    expect(logged(spy, 'db down')).toBe(true);
  });

  it('polls again on the next tick after a failed poll', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, github } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(github.triggeredIssues).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(github.triggeredIssues).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it('two polls at the same time start one workflow, and the next poll works', async () => {
    const { poller, github, store, start } = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    github.triggeredIssues.mockImplementation(async (r) => {
      await gate;
      return r.repo === 'o/a' ? [{ ...ref(5), trusted: true, branchValues: [] }] : [];
    });
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    const polls = [poller.pollAll(), poller.pollAll()];
    release();
    await Promise.all(polls);
    expect(start).toHaveBeenCalledTimes(1);
    await poller.pollAll();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'a workflow that runs already is not an error',
      new WorkflowExecutionAlreadyStartedError('started', 'task:o/a#5', 'taskWorkflow'),
      [[1]],
      null,
    ],
    ['another start error leaves the task for the next poll', new Error('temporal down'), [], 'temporal down'],
  ])('%s', async (_name, error, marked, pollError) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, github, store, start } = setup();
    github.triggeredIssues.mockImplementation(async (r) =>
      r.repo === 'o/a' ? [{ ...ref(5), trusted: true, branchValues: [] }] : [],
    );
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    start.mockRejectedValue(error);
    await poller.pollAll();
    expect(store.tasks.markWorkflowStarted.mock.calls).toEqual(marked);
    expect(store.repositories.setRepoPoll).toHaveBeenCalledWith('o/a', pollError);
  });

  it('gives the new task the branch prefix of the repository', async () => {
    const { poller, github, store } = setup({ branchPrefix: 'factory/ng' });
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }] as never);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    await poller.pollAll();
    expect(store.tasks.ensureTask).toHaveBeenCalledWith('o/a', ref(5), 'task:o/a#5', 'task', 'factory/ng');
  });

  it('starts a task for an issue with the label of the repository', async () => {
    const { poller, github, store, start } = setup();
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }]);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    await poller.pollAll();
    for (const c of github.triggeredIssues.mock.calls) expect(c[0]).toMatchObject({ label: 'factory' });
    expect(store.tasks.ensureTask).toHaveBeenCalledWith('o/a', ref(5), 'task:o/a#5', 'task', 'factory');
    expect(start).toHaveBeenCalledWith(taskWorkflow, expect.objectContaining({ workflowId: 'task:o/a#5' }));
  });

  const createdAt = new Date('2026-11-02T00:00:00Z');
  const labeledAt = new Date('2026-11-01T00:00:00Z');

  it.each([
    ['the time of the label', labeledAt, labeledAt],
    ['the creation time of a task when the tracker has no label time', null, createdAt],
  ])('saves %s', async (_name, found, saved) => {
    const { poller, github, store } = setup();
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }]);
    github.triggeredAt.mockResolvedValue(found);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'epic', createdAt, workflowStarted: true });
    await poller.pollAll();
    expect(store.tasks.setLabeledAt).toHaveBeenCalledWith(1, saved);
  });

  it('R3: saves github.write and the author from the current configuration before the workflow start', async () => {
    const { poller, store, github, holder, start } = setup();
    const order: string[] = [];
    store.tasks.ensureTask.mockResolvedValue({ id: 5, kind: 'task', workflowStarted: false, labeledAt: new Date() });
    store.tasks.saveTaskSettings.mockImplementation(async () => void order.push('save'));
    start.mockImplementation(async () => void order.push('start'));
    github.triggeredIssues.mockImplementation(
      async () => [{ ...ref(7), author: 'owner', trusted: true, branchValues: [] }] as never,
    );
    const author = { name: 'N', email: 'n@example.com' };
    await holder.replace({
      ...config,
      github: { write: false },
      gitAuthor: author,
      repositories: [{ repo: 'o/a', label: 'factory', commitMessage: {} }],
    } as unknown as Config);
    await poller.pollAll();
    expect(store.tasks.saveTaskSettings).toHaveBeenCalledWith(5, {
      githubWrite: false,
      gitAuthor: author,
      commitMessage: null,
    });
    expect(order.slice(0, 2)).toEqual(['save', 'start']);
  });

  it('takes no issue of a person with no access and writes the refusal one time', async () => {
    const { poller, github, store } = setup();
    github.triggeredIssues.mockResolvedValue([
      { ...ref(8), author: 'stranger', trusted: false, branchValues: [] },
    ] as never);
    await poller.pollAll();
    await poller.pollAll();
    expect(store.tasks.ensureTask).not.toHaveBeenCalled();
    expect(github.comment.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      expect.objectContaining({ repo: 'o/a' }),
      expect.objectContaining({ repo: 'o/b' }),
    ]);
    expect(github.comment).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'o/a' }),
      '8',
      expect.stringMatching(/^AI Factory: the factory does not take this issue\. The author `stranger`/),
    );
  });

  it('starts no task for a title with no task prefix, asks once, and starts it after the title is fixed', async () => {
    const { poller, github, store, holder, start } = setup();
    const pattern = '^\\s*(?i)(TECH|CI|[A-Z]+-\\d+)\\b.*';
    await holder.replace({
      ...config,
      repositories: [{ repo: 'o/a', label: 'factory', commitMessage: { pattern } }],
    } as unknown as Config);
    github.triggeredIssues.mockResolvedValue([
      { ...githubIssueRef(9, 'Fix the login', 'u'), author: 'owner', trusted: true, branchValues: [] },
    ] as never);
    await poller.pollAll();
    await poller.pollAll();
    expect(store.tasks.ensureTask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(github.comment).toHaveBeenCalledTimes(1);
    expect(github.comment).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'o/a' }),
      '9',
      expect.stringContaining(ISSUE_TITLE_REFUSAL),
    );
    expect((github.comment.mock.calls[0] as unknown[])[2]).toContain('Change the title');
    github.triggeredIssues.mockResolvedValue([
      { ...githubIssueRef(9, 'TECH Fix the login', 'u'), author: 'owner', trusted: true, branchValues: [] },
    ] as never);
    store.tasks.ensureTask.mockResolvedValue({ id: 5, kind: 'task', workflowStarted: false, labeledAt: new Date() });
    await poller.pollAll();
    expect(start).toHaveBeenCalledTimes(1);
    expect(store.tasks.saveTaskSettings).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ commitMessage: { pattern, prefix: 'TECH' } }),
    );
  });

  it.each([
    ['the author', ISSUE_REFUSAL, { trusted: false }, {}],
    ['the title', ISSUE_TITLE_REFUSAL, {}, { commitMessage: { pattern: '^TECH ' } }],
    ['the target branch', ISSUE_BRANCH_REFUSAL, { branchValues: ['de-master'] }, {}],
  ])(
    'writes the refusal of %s, but not again after a restart and not with github.write off',
    async (_name, marker, issue, repo) => {
      const comments = async (existing: string[], write: boolean) => {
        const { poller, github, store, holder } = setup();
        await holder.replace({ ...config, repositories: [{ ...config.repositories[0]!, ...repo }] } as Config);
        github.write = write;
        github.issueSnapshot.mockResolvedValue({ comments: existing.map((body) => ({ body })) });
        github.triggeredIssues.mockResolvedValue([
          { ...ref(8), author: 'p', trusted: true, branchValues: [], ...issue },
        ]);
        await poller.pollAll();
        expect(store.tasks.ensureTask).not.toHaveBeenCalled();
        return github.comment.mock.calls.map((c) => String((c as unknown[])[2]).startsWith(marker));
      };
      expect(await comments([], true)).toEqual([true]);
      expect(await comments([`${marker} More text.`], true)).toEqual([]);
      expect(await comments([], false)).toEqual([]);
    },
  );

  describe('the target branch', () => {
    const issueWith = (number: number, branchValues: string[]) =>
      ({ ...githubIssueRef(number, 't', 'u'), author: 'owner', trusted: true, branchValues }) as never;
    const started = (store: ReturnType<typeof setup>['store']) =>
      store.tasks.ensureTask.mockResolvedValue({ id: 5, kind: 'task', workflowStarted: false, labeledAt: new Date() });
    const onlyA = (github: ReturnType<typeof setup>['github'], issues: unknown[]) =>
      github.triggeredIssues.mockImplementation(async (r) => (r.repo === 'o/a' ? issues : []) as never);

    it('R7: saves a permitted branch before it starts the workflow', async () => {
      const { poller, github, store, start } = setup({ branches: ['master', '*-master'] });
      started(store);
      onlyA(github, [issueWith(1, ['de-master'])]);
      await poller.pollAll();
      expect(store.tasks.setTargetBranch).toHaveBeenCalledWith(5, 'de-master');
      const order = [store.tasks.setTargetBranch, start].map((m) => m.mock.invocationCallOrder[0]);
      expect(order[0]).toBeLessThan(order[1] ?? 0);
    });

    it('saves no target branch for an issue with no value and for the default branch', async () => {
      const { poller, github, store } = setup();
      started(store);
      onlyA(github, [issueWith(1, []), issueWith(2, ['master'])]);
      await poller.pollAll();
      expect(store.tasks.setTargetBranch.mock.calls.map((c) => (c as unknown[])[1])).toEqual([null, null]);
      expect(github.comment).not.toHaveBeenCalled();
    });

    it.each([
      ['two labels', ['de-master', 'uk-master'], ['master', '*-master'], 'has 2 branch labels'],
      ['no pattern', ['dev'], ['master', '*-master'], 'is not permitted'],
      ['empty list', ['de-master'], [], 'is not permitted'],
      ['a missing branch', ['xx-master'], ['*-master'], 'does not exist'],
    ])('R8: %s: one comment, no task, no start', async (_name, values, branches, text) => {
      const { poller, github, store } = setup({ branches });
      onlyA(github, [issueWith(1, values)]);
      await poller.pollAll();
      await poller.pollAll();
      expect(store.tasks.ensureTask).not.toHaveBeenCalled();
      expect(github.comment).toHaveBeenCalledTimes(1);
      const body = (github.comment.mock.calls[0] as unknown[])[2] as string;
      expect(body).toContain(ISSUE_BRANCH_REFUSAL);
      expect(body).toContain(text);
    });

    it('R8: starts the task after the correction', async () => {
      const { poller, github, store, start } = setup({ branches: ['*-master'] });
      started(store);
      onlyA(github, [issueWith(1, ['dev'])]);
      await poller.pollAll();
      expect(start).not.toHaveBeenCalled();
      onlyA(github, [issueWith(1, ['de-master'])]);
      await poller.pollAll();
      expect(store.tasks.setTargetBranch).toHaveBeenCalledWith(5, 'de-master');
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('R9: does not read or save the branch of a started task', async () => {
      const { poller, github, store } = setup({ started: true, branches: [] });
      started(store);
      onlyA(github, [issueWith(1, ['dev'])]);
      await poller.pollAll();
      expect(store.tasks.setTargetBranch).not.toHaveBeenCalled();
      expect(github.comment).not.toHaveBeenCalled();
    });
  });

  it('saves the result of the poll of each repository', async () => {
    const { poller, store } = setup();
    await poller.pollAll();
    expect(store.repositories.setRepoPoll.mock.calls).toEqual([
      ['o/a', null],
      ['o/b', null],
    ]);
  });

  describe('the PR checks', () => {
    const waiting = () => followed({ state: 'pr_checks' });
    const eventsOf = (t: { signals: { event: unknown }[] }) => t.signals.map((s) => s.event);

    it.each([
      ['passed', [{ name: 'build' }], []],
      ['failed', [{ name: 'build', conclusion: 'failure' }, { name: 'lint' }], ['build']],
      ['pending', [{ name: 'build', status: 'in_progress', conclusion: null }], ['build']],
      ['none', [], []],
    ])('sends the result %s with the names of the checks', async (result, checkRuns, names) => {
      const t = setup({ followed: [waiting()], checkRuns });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([{ kind: 'checks', headSha: 'sha-head', result, names }]);
    });

    it('a failure wins over a pending check, and a commit status counts', async () => {
      const t = setup({
        followed: [waiting()],
        checkRuns: [{ name: 'build', status: 'queued', conclusion: null }],
        statuses: [{ context: 'ci/ext', state: 'failure' }],
      });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([{ kind: 'checks', headSha: 'sha-head', result: 'failed', names: ['ci/ext'] }]);
    });

    it('does not count an ignored check', async () => {
      const t = setup({
        followed: [waiting()],
        ignore: ['deploy'],
        checkRuns: [{ name: 'deploy', conclusion: 'failure' }],
        statuses: [{ context: 'deploy', state: 'failure' }],
      });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([{ kind: 'checks', headSha: 'sha-head', result: 'none', names: [] }]);
    });

    it('does not count a check of the factory App', async () => {
      vi.stubEnv('TEST_APP_ID', '77');
      try {
        const t = setup({
          followed: [waiting()],
          app: true,
          checkRuns: [{ name: 'factory', conclusion: 'failure', app: { id: 77, slug: 'ai-factory' } }],
        });
        await t.poller.pollAll();
        expect(eventsOf(t)).toEqual([{ kind: 'checks', headSha: 'sha-head', result: 'none', names: [] }]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('sends the same result only once', async () => {
      const t = setup({ followed: [waiting()], checkRuns: [{ name: 'build', conclusion: 'failure' }] });
      await t.poller.pollAll();
      await t.poller.pollAll();
      expect(eventsOf(t)).toHaveLength(1);
    });

    it('sends the same result again after a close and a reopen', async () => {
      const prs = [waiting()];
      const t = setup({ followed: prs, checkRuns: [{ name: 'build', conclusion: 'failure' }] });
      await t.poller.pollAll();
      prs[0] = followed({ state: 'pr_closed' });
      await t.poller.pollAll();
      prs[0] = waiting();
      await t.poller.pollAll();
      expect(eventsOf(t).filter((e) => (e as { kind: string }).kind === 'checks')).toHaveLength(2);
    });

    it('sends the result again after a failed signal', async () => {
      let fail = true;
      const t = setup({
        followed: [waiting()],
        checkRuns: [{ name: 'build', conclusion: 'failure' }],
        signal: async () => {
          if (fail) {
            fail = false;
            throw new Error('Temporal is not available');
          }
        },
      });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([]);
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([{ kind: 'checks', headSha: 'sha-head', result: 'failed', names: ['build'] }]);
    });

    it('sends a close and a review in pr_checks, not the checks', async () => {
      const closed = setup({
        followed: [waiting()],
        end: { open: false, mergedAt: null, closedAt: new Date() },
      });
      await closed.poller.pollAll();
      expect(eventsOf(closed)).toEqual([{ kind: 'closed' }]);
      const review = setup({ followed: [waiting()], reviews: [{ id: 3 }], checkRuns: [] });
      await review.poller.pollAll();
      expect(eventsOf(review)).toEqual([{ kind: 'review', reviewIds: [3] }]);
    });

    it('a read error sends nothing', async () => {
      const t = setup({ followed: [waiting()], checksError: true });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([]);
    });

    it('sends the simulated result of a simulated PR', async () => {
      const t = setup({ followed: [followed({ state: 'pr_checks', prNumber: null })], issueBody: 'sim:cifail' });
      await t.poller.pollAll();
      expect(eventsOf(t)).toEqual([expect.objectContaining({ kind: 'checks', result: 'failed', names: ['build'] })]);
    });
  });

  describe('the PR follow-up', () => {
    const noWorkflow = () => Promise.reject(new WorkflowNotFoundError('gone', 'task:o/a#5', undefined));

    it('P1: sends the merge and saves the end of the lead time', async () => {
      const mergedAt = new Date('2026-11-17T10:00:00Z');
      const { poller, store, signals } = setup({
        followed: [followed()],
        end: { open: false, mergedAt, closedAt: mergedAt },
      });
      await poller.pollAll();
      expect(store.prs.setPrEnd).toHaveBeenCalledWith(5, { mergedAt, closedAt: mergedAt });
      expect(signals).toEqual([{ workflowId: 'task:o/a#5', signal: prEventSignal.name, event: { kind: 'merged' } }]);
    });

    it('follows the lead PR in a with repository with its settings', async () => {
      const mergedAt = new Date('2026-11-17T10:00:00Z');
      const merged = setup({
        followed: [followed({ prRepo: 'o/x' })],
        end: { open: false, mergedAt, closedAt: mergedAt },
      });
      await merged.poller.pollAll();
      expect((merged.github.pullRequestEnd.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
        repo: 'o/x',
        label: 'factory',
      });
      expect(merged.signals.map((s) => s.event)).toEqual([{ kind: 'merged' }]);
      const closed = setup({
        followed: [followed({ prRepo: 'o/x' })],
        end: { open: false, mergedAt: null, closedAt: mergedAt },
      });
      await closed.poller.pollAll();
      expect(closed.signals.map((s) => s.event)).toEqual([{ kind: 'closed' }]);
    });

    it('follows a PR with no prRepo in the main repository', async () => {
      const t = setup({ followed: [followed()] });
      await t.poller.pollAll();
      expect((t.github.pullRequestEnd.mock.calls as unknown[][])[0]?.[0]).toMatchObject({ repo: 'o/a' });
    });

    it('P2: sends a close for pr_ready and a reopen for pr_closed', async () => {
      const closedAt = new Date();
      const closed = setup({ followed: [followed()], end: { open: false, mergedAt: null, closedAt } });
      await closed.poller.pollAll();
      expect(closed.signals.map((s) => s.event)).toEqual([{ kind: 'closed' }]);

      const reopened = setup({ followed: [followed({ state: 'pr_closed' })] });
      await reopened.poller.pollAll();
      expect(reopened.store.prs.setPrEnd).toHaveBeenCalledWith(5, { mergedAt: null, closedAt: null });
      expect(reopened.signals.map((s) => s.event)).toEqual([{ kind: 'reopened' }]);
    });

    it('P3: sends only new "Request changes" reviews of trusted people', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const { poller, signals } = setup({
        followed: [followed({ prReviewId: 10 })],
        reviews: [
          { id: 9 },
          { id: 11, state: 'APPROVED' },
          { id: 12, state: 'COMMENTED' },
          { id: 13 },
          { id: 14, association: 'NONE', author: 'stranger' },
          { id: 15, association: 'OWNER' },
        ],
      });
      await poller.pollAll();
      expect(signals.map((s) => s.event)).toEqual([{ kind: 'review', reviewIds: [13, 15] }]);
    });

    it('sends a "Request changes" review of a PR in a with repository', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const { poller, signals } = setup({
        followed: [followed({ prReviewId: 10, otherPrs: [{ repo: 'o/x', number: 4 }] })],
        reviews: [{ id: 11, state: 'APPROVED' }],
        otherReviews: [{ id: 9 }, { id: 12 }, { id: 13, association: 'NONE', author: 'stranger' }],
      });
      await poller.pollAll();
      expect(signals.map((s) => s.event)).toEqual([{ kind: 'review', reviewIds: [12] }]);
    });

    it('P4: sends nothing for an open PR with no new review', async () => {
      const { poller, signals } = setup({ followed: [followed({ prReviewId: 3 })], reviews: [{ id: 3 }] });
      await poller.pollAll();
      expect(signals).toEqual([]);
    });

    it('P5: a simulated PR gets one review with sim:prreview', async () => {
      const first = setup({ followed: [followed({ prNumber: null })], issueBody: 'Do it. sim:prreview' });
      await first.poller.pollAll();
      expect(first.signals.map((s) => s.event)).toEqual([{ kind: 'review', reviewIds: [1] }]);
      expect(first.github.pullRequestEnd).not.toHaveBeenCalled();

      const after = setup({ followed: [followed({ prNumber: null, prReviewId: 1 })], issueBody: 'sim:prreview' });
      await after.poller.pollAll();
      expect(after.signals).toEqual([]);
    });

    it('ignores the review of a NONE author with trusted and takes it with any', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const trusted = setup({ followed: [followed()], reviews: [{ id: 2, association: 'NONE' }] });
      await trusted.poller.pollAll();
      expect(trusted.signals).toEqual([]);
      expect(spy.mock.calls.filter((c) => String(c[0]).includes('ignores the review'))).toHaveLength(1);
      spy.mockClear();
      const any = setup({ followed: [followed()], reviews: [{ id: 2, association: 'NONE' }], authors: 'any' });
      await any.poller.pollAll();
      expect(any.signals.map((s) => s.event)).toContainEqual({ kind: 'review', reviewIds: [2] });
      expect(spy.mock.calls.filter((c) => String(c[0]).includes('ignores the review'))).toHaveLength(0);
    });

    it('a review for a task with no workflow changes no state and is logged only at the first poll', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { poller, store } = setup({ followed: [followed()], reviews: [{ id: 2 }], signal: noWorkflow });
      await poller.pollAll();
      expect(spy).toHaveBeenCalled();
      spy.mockClear();
      await poller.pollAll();
      expect(spy).not.toHaveBeenCalled();
      expect(store.tasks.setTaskState).not.toHaveBeenCalled();
    });

    const endedAt = new Date('2026-11-18T14:47:17Z');

    it.each([
      ['merged', 'pr_ready', { open: false, mergedAt: endedAt, closedAt: endedAt }, true],
      ['pr_closed', 'pr_ready', { open: false, mergedAt: null, closedAt: endedAt }, true],
      ['pr_ready', 'pr_closed', { open: true, mergedAt: null, closedAt: null }, false],
    ] as const)('sets the state %s of a task with no workflow and publishes it', async (state, before, end, final) => {
      const { poller, store, github } = setup({
        followed: [followed({ state: before })],
        end,
        signal: noWorkflow,
      });
      await poller.pollAll();
      expect(store.tasks.setTaskState).toHaveBeenCalledWith(5, expect.objectContaining({ state, final, round: 2 }));
      expect(store.prs.setPrEnd).toHaveBeenCalledWith(5, { mergedAt: end.mergedAt, closedAt: end.closedAt });
      expect(github.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({ repo: 'o/a' }),
        '7',
        trackerStatusOf(state),
      );
    });

    it('a failed signal does not save the PR end, and the next poll sends the merge again', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      let down = true;
      const { poller, store, signals } = setup({
        followed: [followed()],
        end: { open: false, mergedAt: endedAt, closedAt: endedAt },
        signal: async () => {
          if (down) throw new Error('temporal down');
        },
      });
      await poller.pollAll();
      expect(store.prs.setPrEnd).not.toHaveBeenCalled();
      expect(store.tasks.setTaskState).not.toHaveBeenCalled();
      down = false;
      await poller.pollAll();
      expect(signals.map((s) => s.event)).toEqual([{ kind: 'merged' }]);
      expect(store.prs.setPrEnd).toHaveBeenCalledWith(5, { mergedAt: endedAt, closedAt: endedAt });
    });
  });

  describe('the conflict mark', () => {
    const dirty = { mergeable: false, mergeableState: 'dirty', baseRef: 'main' };

    const conflict = {
      workflowId: 'task:o/a#5',
      signal: resolveConflictSignal.name,
      event: { source: 'poller' },
    };

    it('R11: marks a PR in pr_ready with a conflict and sends one conflict signal', async () => {
      const pr = followed();
      const t = setup({ followed: [pr], end: dirty });
      await t.poller.pollAll();
      expect(t.store.prs.setPrConflict).toHaveBeenCalledWith(5, 'main');
      expect(t.signals).toEqual([conflict]);
      pr.prConflictBase = 'main';
      await t.poller.pollAll();
      expect(t.signals).toHaveLength(1);
    });

    it('R11: a new poller sends the signal again for a saved mark', async () => {
      const t = setup({ followed: [followed({ prConflictBase: 'main' })], end: dirty });
      await t.poller.pollAll();
      expect(t.store.prs.setPrConflict).not.toHaveBeenCalled();
      expect(t.signals).toEqual([conflict]);
    });

    it('R11: a cleared mark and a new mark send a new signal', async () => {
      const pr = followed();
      const end: Partial<PullRequestEnd> = { ...dirty };
      const t = setup({ followed: [pr], end });
      await t.poller.pollAll();
      pr.prConflictBase = 'main';
      Object.assign(end, { mergeable: true, mergeableState: 'clean' });
      await t.poller.pollAll();
      pr.prConflictBase = null;
      Object.assign(end, dirty);
      await t.poller.pollAll();
      expect(t.signals).toEqual([conflict, conflict]);
    });

    it('R11: a missing workflow is not an error, and a failed signal does not stop the review check', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const gone = setup({
        followed: [followed()],
        end: dirty,
        signal: () => Promise.reject(new WorkflowNotFoundError('gone', 'task:o/a#5', undefined)),
      });
      await gone.poller.pollAll();
      expect(logged(spy, 'cannot send the conflict signal')).toBe(false);

      let calls = 0;
      const down = setup({
        followed: [followed()],
        end: dirty,
        reviews: [{ id: 4 }],
        signal: async () => {
          if (calls++ === 0) throw new Error('temporal down');
        },
      });
      await down.poller.pollAll();
      expect(logged(spy, 'cannot send the conflict signal')).toBe(true);
      expect(down.signals.map((s) => s.event)).toEqual([{ kind: 'review', reviewIds: [4] }]);
    });

    it('removes the mark when the PR is clean', async () => {
      const { poller, store } = setup({ followed: [followed({ prConflictBase: 'main' })] });
      await poller.pollAll();
      expect(store.prs.setPrConflict).toHaveBeenCalledWith(5, null);
    });

    it('keeps the mark while GitHub calculates', async () => {
      const { poller, store } = setup({
        followed: [followed({ prConflictBase: 'main' })],
        end: { mergeable: null, mergeableState: 'unknown' },
      });
      await poller.pollAll();
      expect(store.prs.setPrConflict).not.toHaveBeenCalled();
    });

    it('does not write when the mark does not change', async () => {
      const marked = setup({ followed: [followed({ prConflictBase: 'main' })], end: dirty });
      await marked.poller.pollAll();
      expect(marked.store.prs.setPrConflict).not.toHaveBeenCalled();
      const clean = setup({ followed: [followed()] });
      await clean.poller.pollAll();
      expect(clean.store.prs.setPrConflict).not.toHaveBeenCalled();
    });

    it('does not mark a PR in pr_closed or a merged PR, and a merge still goes to the workflow', async () => {
      const closed = setup({ followed: [followed({ state: 'pr_closed' })], end: dirty });
      await closed.poller.pollAll();
      expect(closed.store.prs.setPrConflict).not.toHaveBeenCalled();
      const mergedAt = new Date();
      const merged = setup({ followed: [followed()], end: { ...dirty, open: false, mergedAt, closedAt: mergedAt } });
      await merged.poller.pollAll();
      expect(merged.store.prs.setPrConflict).not.toHaveBeenCalled();
      expect(merged.signals.map((s) => s.event)).toEqual([{ kind: 'merged' }]);
    });

    it('a failed write of the mark still sends a new review of the same PR', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { poller, signals } = setup({
        followed: [followed()],
        end: dirty,
        reviews: [{ id: 4 }],
        setPrConflict: () => Promise.reject(new Error('db down')),
      });
      await poller.pollAll();
      expect(signals.map((s) => s.event)).toEqual([{ source: 'poller' }, { kind: 'review', reviewIds: [4] }]);
      expect(logged(spy, 'cannot save the conflict mark')).toBe(true);
    });

    it.each([
      ['sim:conflict marks its base branch', {}, 'sim:conflict', [[5, 'main']]],
      ['sim:conflict marks the epic branch', { baseBranch: 'factory/epic-1' }, 'sim:conflict', [[5, 'factory/epic-1']]],
      ['no marker removes the mark', { prConflictBase: 'main' }, 'Do it.', [[5, null]]],
      ['sim:conflict does not mark a closed PR', { state: 'pr_closed' as const }, 'sim:conflict', []],
    ])('a simulated PR: %s', async (_name, pr, issueBody, marks) => {
      const { poller, store, github } = setup({ followed: [followed({ prNumber: null, ...pr })], issueBody });
      await poller.pollAll();
      expect(store.prs.setPrConflict.mock.calls).toEqual(marks);
      expect(github.pullRequestEnd).not.toHaveBeenCalled();
    });

    it('nextConflictBase: dirty gives the base, unknown keeps the mark, another state removes it', () => {
      const at = (mergeable: boolean | null, mergeableState: string | null) => ({
        mergeable,
        mergeableState,
        baseRef: 'dev',
      });
      expect(nextConflictBase(null, at(false, 'dirty'))).toBe('dev');
      expect(nextConflictBase('main', at(false, 'dirty'))).toBe('dev');
      expect(nextConflictBase('dev', at(true, 'clean'))).toBeNull();
      expect(nextConflictBase('dev', at(true, 'behind'))).toBeNull();
      expect(nextConflictBase('dev', at(true, 'unknown'))).toBe('dev');
      expect(nextConflictBase('dev', at(null, 'unknown'))).toBe('dev');
      expect(nextConflictBase(null, at(null, 'clean'))).toBeNull();
      expect(nextConflictBase('dev', at(null, 'blocked'))).toBe('dev');
    });
  });

  it('polls at the new interval after a reload, and not after stop', async () => {
    vi.useFakeTimers();
    const { poller, github, holder } = setup();
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await holder.replace({ ...config, pollIntervalSeconds: 100 });
    github.triggeredIssues.mockClear();
    await vi.advanceTimersByTimeAsync(99_000);
    expect(github.triggeredIssues).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(github.triggeredIssues).toHaveBeenCalled();
    poller.stop();
    github.triggeredIssues.mockClear();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(github.triggeredIssues).not.toHaveBeenCalled();
  });

  it('R5: the next pollAll reads the new repository', async () => {
    const { poller, github, holder } = setup();
    await holder.replace({ ...config, repositories: [{ repo: 'o/c' }] } as unknown as Config);
    await poller.pollAll();
    expect((github.triggeredIssues.mock.calls as unknown as { repo: string }[][]).map((c) => c[0]?.repo)).toEqual([
      'o/c',
    ]);
  });
});
