import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { createActivities } from '../src/temporal/activities';
import { publishStatus } from '../src/tracker/publish-status';
import { SimulatedTracker } from '../src/tracker/simulated';

const configWith = (...repos: string[]) =>
  ({ repositories: repos.map((repo) => ({ repo, label: 'factory' })), publicUrl: 'http://x' }) as unknown as Config;

const task = { id: 1, kind: 'task', repo: 'o/new', issueKey: '3', tracker: 'github', githubWrite: null };
const store = { tasks: { getTask: async () => task, setStatusLabel: async () => {} } } as never;

describe('activities and a reload of factory.yaml', () => {
  it('loadPipeline sees a repository that a reload adds after the start of the worker', async () => {
    let current = configWith('o/old');
    const codeHost = {
      defaultBranchReader: async () => {
        throw new Error('the pipeline is read');
      },
    };
    const activities = createActivities({
      get config() {
        return current;
      },
      store,
      tracker: new SimulatedTracker([], false),
      codeHost,
    } as never);

    await expect(activities.loadPipeline({ taskId: 1 })).resolves.toEqual({
      ok: false,
      error: 'The repository o/new is not in factory.yaml.',
    });

    current = configWith('o/old', 'o/new');
    await expect(activities.loadPipeline({ taskId: 1 })).rejects.toThrow('the pipeline is read');
  });
});

describe('publishStatus for a repository that is not in factory.yaml', () => {
  it('does not fail and publishes nothing', async () => {
    const tracker = new SimulatedTracker([], true);
    await expect(publishStatus({ config: configWith('o/old'), store, tracker }, 1, 'queued')).resolves.toBeUndefined();
    expect(tracker.statuses).toEqual([]);
    expect(tracker.comments).toEqual([]);
  });
});
