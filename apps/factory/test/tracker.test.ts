import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { TASK_STATES } from '@ai-factory/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { GitHubAccess } from '../src/github/github';
import { GitHubTracker } from '../src/github/tracker';
import { GitHubTokens } from '../src/github/auth';
import { RepoTracker } from '../src/tracker/by-repo';
import { SimulatedTracker } from '../src/tracker/simulated';
import { trackerStatusOf } from '../src/tracker/tracker';
import { publishStatus } from '../src/tracker/publish-status';

const repo = { repo: 'o/a', label: 'factory', authors: 'trusted', auth: { kind: 'token', tokenEnv: 'T' } } as never;

describe('trackerStatusOf', () => {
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
    store: { tasks: { getTask: async () => taskRow, setStatusLabel: async () => {} } } as never,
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

describe('issue requests of Octokit', () => {
  it('are in no file out of github/tracker.ts and github/github.ts', () => {
    const src = resolve(__dirname, '../src');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.isDirectory()) return files(join(dir, e.name));
        return e.name.endsWith('.ts') ? [join(dir, e.name)] : [];
      });
    const found = files(src)
      .filter((f) => /\.issues\.(get|list\w*|create\w*|addLabels|removeLabel|getLabel)\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(src, f))
      .filter((f) => !['github/github.ts', 'github/tracker.ts'].includes(f));
    expect(found).toEqual([]);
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
      { config, tracker, store: { tasks: { getTask: async () => task, setStatusLabel: async () => {} } } as never },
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
