import { WorkflowNotFoundError } from '@temporalio/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ISSUE_BRANCH_REFUSAL, ISSUE_REFUSAL, ISSUE_TITLE_REFUSAL, IssueIntake } from '../src/commands/issue-intake';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { githubIssueRef } from '../src/domain/task';
import { cancelSignal } from '../src/temporal/signals';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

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
    signal?: () => Promise<void>;
    jira?: boolean;
    noPr?: { id: number; key: string; workflowId: string; since: Date }[];
    movedOut?: boolean;
    branchPrefix?: string;
    branches?: string[];
    existing?: string[];
    started?: boolean;
  } = {},
) {
  const store = {
    tasks: {
      syncLabelPresence: vi.fn(async () => {}),
      ensureTask: vi.fn(),
      markWorkflowStarted: vi.fn(async () => {}),
      setTargetBranch: vi.fn(async () => {}),
      startedTaskExists: vi.fn(async () => opts.started ?? false),
      saveTaskSettings: vi.fn(async () => {}),
      setLabeledAt: vi.fn(),
      tasksWithoutPr: vi.fn(async () => opts.noPr ?? []),
    },
  };
  const github = {
    write: true,
    comment: vi.fn(async () => {}),
    issueSnapshot: vi.fn(async () => ({ comments: [] as { body: string }[] })),
    triggeredIssues: vi.fn(async (_repo: { label: string; repo: string }): Promise<unknown[]> => []),
    triggeredAt: vi.fn(),
    linkTask: vi.fn(async () => {}),
    movedOutByPerson: vi.fn(async () => opts.movedOut ?? false),
    withWrite() {
      return this;
    },
  };
  const codeHost = {
    defaultBranchReader: vi.fn(async () => ({ branch: 'master', sha: 's', read: async () => null })),
    branchExists: vi.fn(async (_r: unknown, b: string) => (opts.existing ?? ['de-master', 'uk-master']).includes(b)),
  };
  const signals: { workflowId: string; signal: string }[] = [];
  const temporal = {
    workflow: {
      getHandle: (workflowId: string) => ({
        signal: async (def: { name: string }) => {
          if (opts.signal) await opts.signal();
          signals.push({ workflowId, signal: def.name });
        },
      }),
    },
  };
  const workflows = fakeWorkflowStarter();
  const holder = new ConfigHolder({
    ...config,
    publicUrl: 'http://factory',
    repositories: config.repositories.map((r) => ({
      ...r,
      ...(opts.branchPrefix ? { branchPrefix: opts.branchPrefix } : {}),
      ...(opts.branches ? { branches: opts.branches } : {}),
      ...(opts.jira && r.repo === 'o/a' ? { jira: { project: 'PROJ' } } : {}),
    })),
  } as unknown as Config);
  const intake = new IssueIntake({
    store,
    tracker: github as never,
    codeHost: codeHost as never,
    workflows,
    temporal,
  });
  const pollAll = async () => {
    const current = holder.current();
    for (const repo of current.repositories) await intake.poll(repo, current);
  };
  return { pollAll, store, github, signals, holder, start: workflows.start };
}

const logged = (spy: { mock: { calls: unknown[][] } }, text: string) =>
  spy.mock.calls.some((c) => String(c[0]).includes('[poller]') && String(c[0]).includes(text));

afterEach(() => {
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

describe('IssueIntake with Jira', () => {
  const ensure = (store: ReturnType<typeof setup>['store'], started = false) =>
    store.tasks.ensureTask.mockResolvedValue({
      id: 5,
      createdAt: new Date(),
      labeledAt: new Date(),
      workflowStarted: started,
    });

  it('starts one workflow with the Jira ID, adds the link, and syncs by key', async () => {
    const { pollAll, store, github, start } = setup({ jira: true });
    github.triggeredIssues.mockImplementation(async (r) =>
      (r as { jira?: unknown }).jira ? [jiraIssue('PROJ-1')] : [],
    );
    ensure(store);
    await pollAll();
    expect(start).toHaveBeenCalledWith('task:jira:PROJ-1', { taskId: 5 });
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
    const { pollAll, store, github, start } = setup({ jira: true });
    github.triggeredIssues.mockImplementation(async (r) =>
      (r as { jira?: unknown }).jira ? [jiraIssue('PROJ-1')] : [],
    );
    ensure(store, true);
    await pollAll();
    await pollAll();
    expect(github.linkTask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('sends one cancel signal when a person moved the issue out before the PR', async () => {
    const noPr = [{ id: 8, key: 'PROJ-3', workflowId: 'task:jira:PROJ-3', since: new Date(0) }];
    const { pollAll, signals } = setup({ jira: true, noPr, movedOut: true });
    await pollAll();
    await pollAll();
    expect(signals).toEqual([{ workflowId: 'task:jira:PROJ-3', signal: cancelSignal.name, event: undefined }]);
  });

  it('sends no cancel signal for the factory account', async () => {
    const noPr = [{ id: 8, key: 'PROJ-3', workflowId: 'task:jira:PROJ-3', since: new Date(0) }];
    const { pollAll, signals } = setup({ jira: true, noPr, movedOut: false });
    await pollAll();
    expect(signals).toEqual([]);
  });

  it.each([
    [
      'no running workflow',
      new WorkflowNotFoundError('gone', 'task:jira:PROJ-3', undefined),
      'has no running workflow',
    ],
    ['another error', new Error('temporal down'), 'cannot check the move'],
  ])('continues the poll when the cancel signal finds %s', async (_name, error, marker) => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const noPr = [{ id: 8, key: 'PROJ-3', workflowId: 'task:jira:PROJ-3', since: new Date(0) }];
    const { pollAll, github } = setup({ jira: true, noPr, movedOut: true, signal: () => Promise.reject(error) });
    await expect(pollAll()).resolves.toBeUndefined();
    expect(logged(spy, marker)).toBe(true);
    expect(github.triggeredIssues).toHaveBeenCalledTimes(2);
  });
});

describe('IssueIntake', () => {
  const oneIssue = (github: ReturnType<typeof setup>['github']) =>
    github.triggeredIssues.mockImplementation(async (r) =>
      r.repo === 'o/a' ? [{ ...ref(5), trusted: true, branchValues: [] }] : [],
    );
  const newTask = { id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false };

  it('marks the task and adds the link when the workflow runs already', async () => {
    const { pollAll, github, store, start } = setup();
    oneIssue(github);
    store.tasks.ensureTask.mockResolvedValue(newTask);
    start.mockResolvedValue({ started: false, error: 'started' });
    await pollAll();
    expect(store.tasks.markWorkflowStarted).toHaveBeenCalledWith(1);
    expect(github.linkTask).toHaveBeenCalledTimes(1);
  });

  it('leaves the task for the next poll after another start error', async () => {
    const { pollAll, github, store, start } = setup();
    oneIssue(github);
    store.tasks.ensureTask.mockResolvedValue(newTask);
    start.mockRejectedValue(new Error('temporal down'));
    await expect(pollAll()).rejects.toThrow('temporal down');
    expect(store.tasks.markWorkflowStarted).not.toHaveBeenCalled();
  });

  it('gives the new task the branch prefix of the repository', async () => {
    const { pollAll, github, store } = setup({ branchPrefix: 'factory/ng' });
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }] as never);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    await pollAll();
    expect(store.tasks.ensureTask).toHaveBeenCalledWith('o/a', ref(5), 'task:o/a#5', 'task', 'factory/ng');
  });

  it('starts a task for an issue with the label of the repository', async () => {
    const { pollAll, github, store, start } = setup();
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }]);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'task', labeledAt: new Date(), workflowStarted: false });
    await pollAll();
    for (const c of github.triggeredIssues.mock.calls) expect(c[0]).toMatchObject({ label: 'factory' });
    expect(store.tasks.ensureTask).toHaveBeenCalledWith('o/a', ref(5), 'task:o/a#5', 'task', 'factory');
    expect(start).toHaveBeenCalledWith('task:o/a#5', { taskId: 1 });
  });

  const createdAt = new Date('2026-11-02T00:00:00Z');
  const labeledAt = new Date('2026-11-01T00:00:00Z');

  it.each([
    ['the time of the label', labeledAt, labeledAt],
    ['the creation time of a task when the tracker has no label time', null, createdAt],
  ])('saves %s', async (_name, found, saved) => {
    const { pollAll, github, store } = setup();
    github.triggeredIssues.mockResolvedValue([{ ...ref(5), trusted: true, branchValues: [] }]);
    github.triggeredAt.mockResolvedValue(found);
    store.tasks.ensureTask.mockResolvedValue({ id: 1, kind: 'epic', createdAt, workflowStarted: true });
    await pollAll();
    expect(store.tasks.setLabeledAt).toHaveBeenCalledWith(1, saved);
  });

  it('saves the branch and the current settings, starts the workflow, marks the task, and then adds the link', async () => {
    const { pollAll, store, github, holder, start } = setup();
    const order: string[] = [];
    store.tasks.ensureTask.mockResolvedValue({ id: 5, kind: 'task', workflowStarted: false, labeledAt: new Date() });
    store.tasks.saveTaskSettings.mockImplementation(async () => void order.push('save'));
    start.mockImplementation(async () => {
      order.push('start');
      return { started: true };
    });
    store.tasks.setTargetBranch.mockImplementation(async () => void order.push('branch'));
    store.tasks.markWorkflowStarted.mockImplementation(async () => void order.push('mark'));
    github.linkTask.mockImplementation(async () => void order.push('link'));
    github.triggeredIssues.mockImplementation(
      async () => [{ ...ref(7), author: 'owner', trusted: true, branchValues: [] }] as never,
    );
    const author = { name: 'N', email: 'n@example.com' };
    await holder.replace({
      ...config,
      github: { write: true },
      publicUrl: 'http://factory',
      gitAuthor: author,
      repositories: [{ repo: 'o/a', label: 'factory', commitMessage: {} }],
    } as unknown as Config);
    await pollAll();
    expect(store.tasks.saveTaskSettings).toHaveBeenCalledWith(5, {
      githubWrite: true,
      gitAuthor: author,
      commitMessage: null,
    });
    expect(order.slice(0, 5)).toEqual(['branch', 'save', 'start', 'mark', 'link']);
  });

  it('takes no issue of a person with no access and writes the refusal one time', async () => {
    const { pollAll, github, store, start } = setup();
    github.triggeredIssues.mockResolvedValue([
      { ...ref(8), author: 'stranger', trusted: false, branchValues: [] },
    ] as never);
    await pollAll();
    await pollAll();
    expect(store.tasks.ensureTask).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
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
    const { pollAll, github, store, holder, start } = setup();
    const pattern = '^\\s*(?i)(TECH|CI|[A-Z]+-\\d+)\\b.*';
    await holder.replace({
      ...config,
      repositories: [{ repo: 'o/a', label: 'factory', commitMessage: { pattern } }],
    } as unknown as Config);
    github.triggeredIssues.mockResolvedValue([
      { ...githubIssueRef(9, 'Fix the login', 'u'), author: 'owner', trusted: true, branchValues: [] },
    ] as never);
    await pollAll();
    await pollAll();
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
    await pollAll();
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
        const { pollAll, github, store, holder } = setup();
        await holder.replace({ ...config, repositories: [{ ...config.repositories[0]!, ...repo }] } as Config);
        github.write = write;
        github.issueSnapshot.mockResolvedValue({ comments: existing.map((body) => ({ body })) });
        github.triggeredIssues.mockResolvedValue([
          { ...ref(8), author: 'p', trusted: true, branchValues: [], ...issue },
        ]);
        await pollAll();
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

    it('saves a permitted branch', async () => {
      const { pollAll, github, store } = setup({ branches: ['master', '*-master'] });
      started(store);
      onlyA(github, [issueWith(1, ['de-master'])]);
      await pollAll();
      expect(store.tasks.setTargetBranch).toHaveBeenCalledWith(5, 'de-master');
    });

    it('saves no target branch for an issue with no value and for the default branch', async () => {
      const { pollAll, github, store } = setup();
      started(store);
      onlyA(github, [issueWith(1, []), issueWith(2, ['master'])]);
      await pollAll();
      expect(store.tasks.setTargetBranch.mock.calls.map((c) => (c as unknown[])[1])).toEqual([null, null]);
      expect(github.comment).not.toHaveBeenCalled();
    });

    it.each([
      ['two labels', ['de-master', 'uk-master'], ['master', '*-master'], 'has 2 branch labels'],
      ['no pattern', ['dev'], ['master', '*-master'], 'is not permitted'],
      ['empty list', ['de-master'], [], 'is not permitted'],
      ['a missing branch', ['xx-master'], ['*-master'], 'does not exist'],
    ])('%s: one comment, no task, no start', async (_name, values, branches, text) => {
      const { pollAll, github, store } = setup({ branches });
      onlyA(github, [issueWith(1, values)]);
      await pollAll();
      await pollAll();
      expect(store.tasks.ensureTask).not.toHaveBeenCalled();
      expect(github.comment).toHaveBeenCalledTimes(1);
      const body = (github.comment.mock.calls[0] as unknown[])[2] as string;
      expect(body).toContain(ISSUE_BRANCH_REFUSAL);
      expect(body).toContain(text);
    });

    it('starts the task after the correction', async () => {
      const { pollAll, github, store, start } = setup({ branches: ['*-master'] });
      started(store);
      onlyA(github, [issueWith(1, ['dev'])]);
      await pollAll();
      expect(start).not.toHaveBeenCalled();
      onlyA(github, [issueWith(1, ['de-master'])]);
      await pollAll();
      expect(store.tasks.setTargetBranch).toHaveBeenCalledWith(5, 'de-master');
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('does not read or save the branch of a started task', async () => {
      const { pollAll, github, store } = setup({ started: true, branches: [] });
      started(store);
      onlyA(github, [issueWith(1, ['dev'])]);
      await pollAll();
      expect(store.tasks.setTargetBranch).not.toHaveBeenCalled();
      expect(github.comment).not.toHaveBeenCalled();
    });
  });
});
