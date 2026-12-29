import { WorkflowNotFoundError } from '@temporalio/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { FollowedPr } from '../src/domain/task';
import type { PrReview, PullRequestEnd } from '../src/github/code-host';
import { Poller } from '../src/poller/poller';
import { nextConflictBase } from '../src/poller/pr-follower';
import { GitHubPullRequestSource, selectPullRequestSource } from '../src/github/pr-source';
import { SimulatedPullRequestSource } from '../src/github/simulated-pr';
import { trackerStatusOf } from '../src/tracker/tracker';
import { prEventSignal, resolveConflictSignal } from '../src/temporal/signals';
import { defaultPipeline } from './helpers/defaults';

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
    checkRuns?: Record<string, unknown>[];
    statuses?: Record<string, unknown>[];
    checksError?: boolean;
    ignore?: string[];
    app?: boolean;
    authors?: 'trusted' | 'any';
  } = {},
) {
  const store = {
    repositories: {
      setRepoPoll: vi.fn((_repo: string, _err: string | null) =>
        opts.setRepoPoll ? opts.setRepoPoll() : Promise.resolve(),
      ),
    },
    tasks: {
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
  const signals: { workflowId: string; signal: string; event: unknown }[] = [];
  const temporal = {
    workflow: {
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
      ...(opts.authors ? { authors: opts.authors } : {}),
      ...(opts.app || opts.followed?.some((f) => f.state === 'pr_checks')
        ? { auth: opts.app ? { kind: 'app', appIdEnv: 'TEST_APP_ID' } : { kind: 'token', tokenEnv: 'TEST_TOKEN' } }
        : {}),
    })),
  } as unknown as Config);
  const intake = { poll: vi.fn(async () => {}) };
  const poller = new Poller(
    holder,
    store as never,
    github as never,
    selectPullRequestSource(
      new SimulatedPullRequestSource(store as never),
      new GitHubPullRequestSource(github as never),
    ),
    temporal as never,
    intake,
  );
  return { poller, intake, store, github, signals, holder };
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

describe('Poller', () => {
  it('continues when setRepoPoll fails', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake, store } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    await expect(poller.pollAll()).resolves.toBeUndefined();
    expect(intake.poll).toHaveBeenCalledTimes(2);
    expect(store.prs.listFollowedPrs).toHaveBeenCalledTimes(2);
    expect(logged(spy, 'db down')).toBe(true);
  });

  it('polls again on the next tick after a failed poll', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(intake.poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(intake.poll).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it('runs one poll for two polls at the same time, and the next poll works', async () => {
    const { poller, intake } = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    intake.poll.mockImplementation(() => gate);
    const polls = [poller.pollAll(), poller.pollAll()];
    release();
    await Promise.all(polls);
    expect(intake.poll).toHaveBeenCalledTimes(2);
    await poller.pollAll();
    expect(intake.poll).toHaveBeenCalledTimes(4);
  });

  it('saves the error of the intake as the poll result, and polls the next repository', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake, store } = setup();
    intake.poll.mockRejectedValueOnce(new Error('temporal down'));
    await poller.pollAll();
    expect(store.repositories.setRepoPoll.mock.calls).toEqual([
      ['o/a', 'temporal down'],
      ['o/b', null],
    ]);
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
    const { poller, intake, holder } = setup();
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await holder.replace({ ...config, pollIntervalSeconds: 100 });
    intake.poll.mockClear();
    await vi.advanceTimersByTimeAsync(99_000);
    expect(intake.poll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(intake.poll).toHaveBeenCalled();
    poller.stop();
    intake.poll.mockClear();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(intake.poll).not.toHaveBeenCalled();
  });

  it('the next pollAll reads the new repository', async () => {
    const { poller, intake, holder } = setup();
    await holder.replace({ ...config, repositories: [{ repo: 'o/c' }] } as unknown as Config);
    await poller.pollAll();
    expect((intake.poll.mock.calls as unknown as { repo: string }[][]).map((c) => c[0]?.repo)).toEqual(['o/c']);
  });
});
