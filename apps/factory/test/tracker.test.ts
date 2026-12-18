import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { TASK_STATE_INFO, TASK_STATES } from '@ai-factory/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { GitHubAccess } from '../src/github/github';
import { GitHubTracker } from '../src/github/tracker';
import { GitHubTokens } from '../src/github/auth';
import { githubIssueRef } from '../src/domain/task';
import { ISSUE_REFUSAL, Poller } from '../src/poller';
import { RepoTracker } from '../src/tracker/by-repo';
import { SimulatedTracker } from '../src/tracker/simulated';
import { trackerStatusOf } from '../src/tracker/tracker';
import { publishStatus } from '../src/temporal/status';

const repo = { repo: 'o/a', label: 'factory', authors: 'trusted', auth: { kind: 'token', tokenEnv: 'T' } } as never;

describe('trackerStatusOf', () => {
  it('gives the status of the label for each state', () => {
    for (const state of TASK_STATES) {
      const status = trackerStatusOf(state);
      expect(`factory-${status === 'merged' ? 'done' : status}`).toBe(TASK_STATE_INFO[state].label);
    }
  });

  it('gives merged only for the state merged', () => {
    expect(TASK_STATES.filter((s) => trackerStatusOf(s) === 'merged')).toEqual(['merged']);
    expect(trackerStatusOf('pr_closed')).toBe('done');
    expect(trackerStatusOf('cancelled')).toBe('done');
  });
});

describe('GitHubTracker requests', () => {
  it('comment sends issues.createComment with the number and the body', async () => {
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const createComment = vi.fn(async () => ({}));
    (access as unknown as { client: () => unknown }).client = () => ({ issues: { createComment } });
    await new GitHubTracker(access).comment(repo, '4', 'text');
    expect(createComment).toHaveBeenCalledWith({ owner: 'o', repo: 'a', issue_number: 4, body: 'text' });
  });
});

describe('SimulatedTracker', () => {
  const taskRow = {
    id: 1,
    kind: 'task',
    repo: 'o/a',
    issueNumber: 3,
    issueKey: '3',
    tracker: 'github',
    statusLabel: null,
    githubWrite: null,
  };
  const config = {
    repositories: [{ repo: 'o/a', label: 'factory', commitMessage: {} }],
    publicUrl: 'http://x',
  } as unknown as Config;
  const deps = (tracker: SimulatedTracker) => ({
    config,
    tracker,
    store: { getTask: async () => taskRow, setStatusLabel: async () => {} } as never,
  });

  it('records the status and the comment of publishStatus', async () => {
    const tracker = new SimulatedTracker([], true);
    await publishStatus(deps(tracker), 1, 'failed', 'broken');
    expect(tracker.statuses).toEqual([{ repo: 'o/a', key: '3', status: 'failed' }]);
    expect(tracker.comments).toHaveLength(1);
  });

  it('records nothing with write: false', async () => {
    const tracker = new SimulatedTracker([], false);
    await publishStatus(deps(tracker), 1, 'failed', 'broken');
    expect(tracker.statuses).toEqual([]);
    expect(tracker.comments).toEqual([]);
  });
});

describe('Poller with SimulatedTracker', () => {
  const issue = (number: number, trusted: boolean) => ({
    ...githubIssueRef(number, `#${number}`, `u${number}`),
    author: 'p',
    trusted,
    branchValues: [] as string[],
  });

  function setup(issues: ReturnType<typeof issue>[]) {
    const store = {
      setRepoPoll: vi.fn(async () => {}),
      notify: vi.fn(),
      syncLabelPresence: vi.fn(async () => {}),
      ensureTask: vi.fn(async () => ({ id: 5, createdAt: new Date(), labeledAt: new Date(), workflowStarted: false })),
      markWorkflowStarted: vi.fn(),
      startedTaskExists: vi.fn(async () => false),
      setTargetBranch: vi.fn(async () => {}),
      saveTaskSettings: vi.fn(async () => {}),
      setLabeledAt: vi.fn(),
      listFollowedPrs: vi.fn(async () => []),
      tasksWithoutPr: vi.fn(async () => []),
    };
    const tracker = new SimulatedTracker(issues, true);
    const start = vi.fn();
    const cfg = {
      pollIntervalSeconds: 30,
      temporal: { taskQueue: 'q' },
      github: { write: true },
      repositories: [{ repo: 'o/a', label: 'factory', authors: 'trusted', commitMessage: {} }],
    } as unknown as Config;
    const poller = new Poller(
      new ConfigHolder(cfg),
      store as never,
      tracker,
      { watch: vi.fn(), round: vi.fn() } as never,
      { workflow: { start } } as never,
      {} as never,
    );
    return { poller, tracker, start };
  }

  it('starts one task for a trusted issue', async () => {
    const { poller, start } = setup([issue(1, true)]);
    await poller.pollAll();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('writes one refusal comment for an untrusted issue', async () => {
    const { poller, tracker, start } = setup([issue(2, false)]);
    await poller.pollAll();
    await poller.pollAll();
    expect(start).not.toHaveBeenCalled();
    expect(tracker.comments).toHaveLength(1);
    expect(tracker.comments[0]?.body.startsWith(ISSUE_REFUSAL)).toBe(true);
  });
});

describe('issue requests of Octokit', () => {
  it('are only in github/tracker.ts and github/github.ts', () => {
    const src = resolve(__dirname, '../src');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.isDirectory()) return files(join(dir, e.name));
        return e.name.endsWith('.ts') ? [join(dir, e.name)] : [];
      });
    const found = files(src)
      .filter((f) => /\.issues\.(get|list\w*|create\w*|addLabels|removeLabel|getLabel)\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(src, f))
      .sort();
    expect(found).toEqual(['github/github.ts', 'github/tracker.ts']);
  });
});

describe('RepoTracker', () => {
  const jiraRepo = { ...(repo as object), jira: { project: 'P' } } as never;
  const make = () => {
    const github = new SimulatedTracker([], true);
    const jira = new SimulatedTracker([], true);
    return { github, jira, tracker: new RepoTracker(github, jira) };
  };

  it('sends each call by the Jira settings of the repository', async () => {
    const { github, jira, tracker } = make();
    await tracker.setStatus(repo, '1', 'working');
    await tracker.setStatus(jiraRepo, 'P-2', 'merged');
    await tracker.comment(jiraRepo, 'P-2', 'x');
    await tracker.linkTask(jiraRepo, 'P-2', 'u', 't');
    expect(github.statuses).toEqual([{ repo: 'o/a', key: '1', status: 'working' }]);
    expect(jira.statuses).toEqual([{ repo: 'o/a', key: 'P-2', status: 'merged' }]);
    expect(jira.comments).toHaveLength(1);
    expect(jira.links).toEqual([{ repo: 'o/a', key: 'P-2', url: 'u', title: 't' }]);
    expect(github.links).toEqual([]);
  });

  it('applies withWrite to both trackers', () => {
    const { tracker } = make();
    const off = tracker.withWrite(false);
    expect(off.write).toBe(false);
    expect(off.withWrite(true).write).toBe(true);
  });
});

describe('publishStatus for merged', () => {
  const config = {
    repositories: [{ repo: 'o/a', label: 'factory', commitMessage: {} }],
    publicUrl: 'http://x',
  } as unknown as Config;
  const run = async (state: 'merged' | 'pr_closed' | 'cancelled', statusLabel: string | null) => {
    const tracker = new SimulatedTracker([], true);
    const task = { id: 1, kind: 'task', repo: 'o/a', issueKey: 'P-1', tracker: 'jira', statusLabel, githubWrite: null };
    await publishStatus(
      { config, tracker, store: { getTask: async () => task, setStatusLabel: async () => {} } as never },
      1,
      state,
    );
    return tracker.statuses.map((s) => s.status);
  };

  it('gives merged only for a merge, also when the stored label is factory-done', async () => {
    expect(await run('merged', null)).toEqual(['merged']);
    expect(await run('merged', 'factory-done')).toEqual(['merged']);
    expect(await run('pr_closed', null)).toEqual(['done']);
    expect(await run('cancelled', null)).toEqual(['done']);
    expect(await run('pr_closed', 'factory-done')).toEqual([]);
  });
});
