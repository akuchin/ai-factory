import { afterEach, describe, expect, it } from 'vitest';
import { prRoute, routeOverride } from '@ai-factory/shared';
import { TriageFile } from '../src/agent/contract';
import { prRoundComment } from '../src/github/pr';
import { SimulatedPullRequestSource, simulatedPrRound } from '../src/github/simulated-pr';
import { checkoutPath, prRoundSync, savePrRoundSync, startPrRound } from '../src/temporal/pr-review';
import { prTestCases } from '../src/domain/pr';
import type { Deps } from '../src/temporal/deps';
import { SimulatedAgent } from '../src/agent/simulated';
import { activityEnv, recordingGitHub, ScriptedAgent } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

describe('the route of a PR round', () => {
  it('goes to the spec for one "spec" remark, to replies for only "no_change", and else to the code', () => {
    expect(prRoute(['code', 'spec', 'no_change'], null)).toBe('spec');
    expect(prRoute(['no_change', 'no_change'], null)).toBe('reply');
    expect(prRoute(['code', 'test', 'no_change'], null)).toBe('code');
    expect(prRoute([], null)).toBe('code');
  });

  it('follows the override of the reviewer', () => {
    expect(prRoute(['spec'], 'code')).toBe('code');
    expect(prRoute(['no_change'], 'code')).toBe('code');
    expect(prRoute(['code'], 'spec')).toBe('spec');
  });

  it('reads the override from a line of a review text, and "spec" wins', () => {
    expect(routeOverride(['Please fix.\n\nfactory: spec'])).toBe('spec');
    expect(routeOverride(['  Factory: CODE  \nrename it'])).toBe('code');
    expect(routeOverride(['factory: code', 'factory: spec'])).toBe('spec');
    expect(routeOverride(['The factory: spec is wrong.', ''])).toBeNull();
  });
});

describe('the triage file', () => {
  it('gives "code" to an unknown kind and drops an empty reply', () => {
    const t = TriageFile.parse({ threads: [{ id: 1, kind: 'maybe', reply: '  ' }] });
    expect(t).toEqual({ reviews: [], threads: [{ id: 1, kind: 'code', reason: '', reply: null }] });
  });

  it('refuses a file with no list', () => {
    expect(TriageFile.safeParse({ threads: 'x' }).success).toBe(false);
  });
});

describe('the triage step', () => {
  type Env = Awaited<ReturnType<typeof activityEnv>>;
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const open = async (marker: string, override: 'spec' | 'code' | null = null) => {
    const e = await activityEnv({ issueBody: `Do it. ${marker}` });
    env = e;
    const round = simulatedPrRound(marker);
    e.prReviews.push(
      ...round.reviews.map((r, i) => ({
        ...r,
        prRound: 1,
        submittedAt: null,
        kind: null,
        kindReason: null,
        reply: null,
        comments:
          i === 0
            ? round.comments.map((c) => ({ ...c, reply: null, repliedAt: null, kind: null, kindReason: null }))
            : [],
      })),
    );
    e.prRounds.push({ prRound: 1, route: override === 'spec' ? 'spec' : null, override, kind: 'review', ciFailed: [] });
    return e;
  };
  const triageStep = () => defaultPipeline('simulated').triage;

  it('classifies each remark and gives the route "code" for a rename, a test, and a question', async () => {
    const e = await open('sim:prreview');
    const r = await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('code');
    const saved = e.triages[0]!;
    expect(saved.triage.reviews.map((x) => [x.kind, x.reply])).toEqual([['test', null]]);
    expect(saved.triage.threads.map((x) => [x.id, x.kind])).toEqual([
      [101, 'code'],
      [102, 'no_change'],
    ]);
    expect(saved.triage.threads[1]!.reply).toContain('No change');
    const events = e.events(e.runs.find((x) => x.step === 'triage')!.id);
    expect(events.some((ev) => String(ev.text ?? '').includes('not in the review'))).toBe(false);
  });

  describe('a conflict remark with the sync before the triage', () => {
    const conflictRound = async () => {
      const e = await open('sim:prreply');
      e.prReviews[0]!.body = 'Please resolve the conflicts with main.';
      e.prReviews[0]!.comments = [];
      return e;
    };
    const sync = (result: 'merged' | 'no_new_commits' | 'conflict') => ({
      result,
      note: 'n',
      check: 'none' as const,
      repos: [],
    });
    const route = async (e: Awaited<ReturnType<typeof conflictRound>>) =>
      (await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] })).prRoute;

    it('R6: "conflict" gives "code"', async () => {
      const e = await conflictRound();
      e.roundSyncs.set(1, sync('conflict'));
      expect(await route(e)).toBe('code');
      expect(e.triages[0]!.triage.reviews.map((x) => x.kind)).toEqual(['code']);
    });

    it('R6: "merged" and "no_new_commits" give "no_change" and the route "reply"', async () => {
      for (const r of ['merged', 'no_new_commits'] as const) {
        const e = await conflictRound();
        e.roundSyncs.set(1, sync(r));
        expect(await route(e)).toBe('reply');
        env?.cleanup();
      }
      env = null;
    });
  });

  it('R5: maps the sync result to the format of pr-review.json and saves it with the round', async () => {
    const saved: unknown[] = [];
    const deps = { store: { setPrRoundSync: async (...a: unknown[]) => void saved.push(a) } } as unknown as Deps;
    await savePrRoundSync(deps, {
      taskId: 1,
      prRound: 2,
      sync: {
        result: 'merged',
        note: 'Merged main with no conflict. The check failed.',
        check: { passed: false, findings: [] },
        repos: [{ repo: 'o/r', baseBranch: 'main', baseSha: 'a'.repeat(40), conflictFiles: [] }],
        tips: {},
      },
    });
    expect(saved).toEqual([
      [
        1,
        2,
        {
          result: 'merged',
          note: 'Merged main with no conflict. The check failed.',
          check: 'failed',
          repos: [{ repo: 'o/r', baseBranch: 'main', files: [] }],
        },
      ],
    ]);
    expect(
      prRoundSync({
        result: 'up_to_date',
        note: 'x',
        check: null,
        repos: [{ repo: 'o/r', baseBranch: 'main', baseSha: 'b', conflictFiles: ['a.ts'] }],
        tips: {},
      }),
    ).toMatchObject({ result: 'no_new_commits', check: 'none', repos: [{ files: ['a.ts'] }] });
  });

  it('gives a thread of a with PR the path of its checkout', () => {
    const main = { repo: 'o/a', with: [{ repo: 'o/x', path: 'x' }] } as never;
    expect(checkoutPath(main, 'o/x', 'src/a.ts')).toBe('x/src/a.ts');
    expect(checkoutPath(main, 'o/a', 'src/a.ts')).toBe('src/a.ts');
    expect(checkoutPath(main, undefined, 'src/a.ts')).toBe('src/a.ts');
    expect(checkoutPath(main, 'o/x', null)).toBeNull();
  });

  it('R3: startPrRound returns the conflict mark of the task', async () => {
    const mark = async (prConflictBase: string | null) => {
      const store = {
        getTask: async () => ({ id: 1, repo: 'o/a', prNumber: null, prRepo: null, prConflictBase, withPrs: [] }),
        lastIssueBody: async () => 'sim:prreply',
        startPrRound: async () => undefined,
        getTaskExtra: async () => ({ pipeline: null }),
      };
      const deps = {
        store,
        config: { repositories: [{ repo: 'o/a', with: [] }] },
        github: {},
        pullRequests: new SimulatedPullRequestSource(store),
      } as unknown as Deps;
      return (await startPrRound(deps, { taskId: 1, prRound: 1, reviewIds: [] })).conflictMark;
    };
    expect(await mark(null)).toBe(false);
    expect(await mark('c'.repeat(40))).toBe(true);
  });

  const WARNING = 'The triage file has IDs that are not in the review: 7, 9. The factory ignores them.';

  it('warns about the IDs that are not in the round and keeps the result', async () => {
    const sim = new SimulatedAgent(0);
    const scripted = {
      id: 'scripted',
      requiredRunnerType: sim.requiredRunnerType,
      usesRepository: sim.usesRepository,
      usesWorkspaceInputs: sim.usesWorkspaceInputs,
      defaultImage: sim.defaultImage,
      modelFor: sim.modelFor.bind(sim),
      async run(...args: Parameters<SimulatedAgent['run']>) {
        const result = await sim.run(...args);
        const triage = result.triage!;
        triage.reviews.push({ id: 7, kind: 'spec', reason: 'x', reply: null });
        triage.threads.push({ id: 9, kind: 'spec', reason: 'x', reply: null });
        return result;
      },
    };
    const e = await activityEnv({ issueBody: 'Do it. sim:prreview', agents: { scripted } });
    env = e;
    const round = simulatedPrRound('sim:prreview');
    e.prReviews.push(
      ...round.reviews.map((r, i) => ({
        ...r,
        prRound: 1,
        submittedAt: null,
        kind: null,
        kindReason: null,
        reply: null,
        comments:
          i === 0
            ? round.comments.map((c) => ({ ...c, reply: null, repliedAt: null, kind: null, kindReason: null }))
            : [],
      })),
    );
    e.prRounds.push({ prRound: 1, route: null, override: null, kind: 'review', ciFailed: [] });
    const step = { ...triageStep(), agent: 'scripted' };
    const r = await e.run({ taskId: 1, step, round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('code');
    const saved = e.triages[0]!;
    expect(saved.triage.reviews.map((x) => x.kind)).toEqual(['test']);
    expect(saved.triage.threads.map((x) => [x.id, x.kind])).toEqual([
      [101, 'code'],
      [102, 'no_change'],
    ]);
    const warns = e.events(e.runs.find((x) => x.step === 'triage')!.id).filter((ev) => ev.level === 'warn');
    expect(warns.map((ev) => ev.text)).toEqual([WARNING]);
  });

  it('gives the prepare script of the project to a code run, but not to a triage run', async () => {
    const seen: Record<string, string | null> = {};
    const scripted = Object.assign(
      new ScriptedAgent((input) => {
        seen[input.step.role] = input.prepare?.script ?? null;
        return {};
      }),
      { usesWorkspaceInputs: true },
    );
    const defaults = defaultPipeline('scripted');
    const pipeline = { ...defaults, prepare: { script: 'npm ci', source: 'command', maxSeconds: 60 } };
    const e = await activityEnv({ agents: { scripted }, pipeline });
    env = e;
    await e.run({ taskId: 1, step: pipeline.code, round: 0, findings: [] });
    await e.run({ taskId: 1, step: pipeline.triage, round: 0, prRound: 1, findings: [] });
    expect(seen).toEqual({ code: 'npm ci', triage: null });
  });

  it('gives the route "spec" for a remark about the approach', async () => {
    const e = await open('sim:prspec');
    const r = await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('spec');
  });

  it('gives the route "reply" and an answer to the review text for only a question', async () => {
    const e = await open('sim:prreply');
    const r = await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('reply');
    expect(e.triages[0]!.triage.reviews[0]!.reply).toContain('No change');
  });

  it('keeps the override "code" of the reviewer for a remark about the approach', async () => {
    const e = await open('sim:prspec', 'code');
    const r = await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('code');
    expect(e.triages[0]!.triage.threads.map((x) => x.kind)).toContain('spec');
  });

  it('gives the tests of the review to the QA step of the PR round', async () => {
    const e = await open('sim:prreview');
    await e.run({ taskId: 1, step: triageStep(), round: 0, prRound: 1, findings: [] });
    const review = e.prReviews[0]!;
    review.kind = 'test';
    review.kindReason = 'A test for an empty input.';
    const qa = defaultPipeline('simulated').checks.find((s) => s.role === 'qa')!;
    await e.run({ taskId: 1, step: qa, round: 0, prRound: 1, findings: [] });
    const qaRun = e.runs.find((x) => x.step === 'qa')!;
    expect(e.events(qaRun.id).some((ev) => String(ev.text ?? '').includes('1 tests of the PR review'))).toBe(true);
  });
});

describe('prTestCases', () => {
  it('takes the review texts and the threads of the kind "test"', () => {
    const cases = prTestCases({
      reviews: [{ id: 1, author: 'a', body: 'Add a test.', kind: 'test', reason: 'r' }],
      comments: [
        { id: 2, path: 'a.ts', line: 3, author: 'a', body: 'Rename.', earlier: false, kind: 'code', reason: '' },
        { id: 3, path: 'a.ts', line: 9, author: 'a', body: 'Test it.', earlier: false, kind: 'test', reason: 'x' },
      ],
    });
    expect(cases).toEqual([
      { id: 1, path: null, line: null, remark: 'Add a test.', reason: 'r' },
      { id: 3, path: 'a.ts', line: 9, remark: 'Test it.', reason: 'x' },
    ]);
  });
});

describe('answerPrRound', () => {
  type Env = Awaited<ReturnType<typeof activityEnv>>;
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const ready = async (end: { open: boolean; mergedAt: Date | null; closedAt: Date | null }) => {
    const rec = recordingGitHub({ created: false });
    const e = await activityEnv({
      github: {
        ...rec.github,
        pullRequestEnd: async () => ({
          mergeable: true,
          mergeableState: 'clean',
          baseRef: 'main',
          headSha: 'sha-head',
          ...end,
        }),
      },
    });
    env = e;
    e.task.prNumber = 7;
    e.prReviews.push({
      id: 50,
      prRound: 1,
      author: 'alice',
      body: 'Can the triage use the light model?\nfactory: code',
      url: null,
      submittedAt: null,
      kind: 'no_change',
      kindReason: 'A question.',
      reply: 'It already does: `packages/shared/src/pipeline.ts:130`.',
      comments: [
        {
          id: 102,
          path: 'a.ts',
          line: 3,
          author: 'alice',
          body: 'Why?',
          earlier: false,
          reply: 'Because of the empty file.',
          repliedAt: null,
          kind: 'no_change',
          kindReason: 'A question.',
        },
      ],
    });
    e.prRounds.push({ prRound: 1, route: 'reply', override: null, kind: 'review', ciFailed: [] });
    return { e, calls: rec.calls };
  };

  it('posts the replies of the triage, comments on the PR, requests the review, and does not push', async () => {
    const { e, calls } = await ready({ open: true, mergedAt: null, closedAt: null });
    const r = await e.activities.answerPrRound({ taskId: 1, prRound: 1 });
    expect(r.ended).toBeUndefined();
    expect(calls.upsertPullRequest).toHaveLength(0);
    expect(calls.replyToReviewComment.map((c) => [c[1], c[2], c[3]])).toEqual([
      [7, 102, 'AI Factory: Because of the empty file.'],
    ]);
    const prComment = String(calls.comment.find((c) => c[1] === 7)?.[2]);
    expect(prComment).toContain(
      '### Answers\n\n> Can the triage use the light model?\n\nIt already does: `packages/shared/src/pipeline.ts:130`.',
    );
    expect(prComment).toContain('Triage: no change: 2. Route: only replies');
    expect(calls.requestReviewers).toEqual([[expect.anything(), 7, ['alice']]]);
  });

  it('posts nothing when the PR merged during the triage', async () => {
    const { e, calls } = await ready({ open: false, mergedAt: new Date(), closedAt: new Date() });
    const r = await e.activities.answerPrRound({ taskId: 1, prRound: 1 });
    expect(r.ended).toBe('merged');
    expect(calls.replyToReviewComment).toHaveLength(0);
  });
});

describe('prRoundComment with the triage', () => {
  const base = { prRound: 2, reviewers: ['alice'], summaries: [], replies: 1, draft: false, taskUrl: 'http://t/1' };

  it('tells the counts, the route, the override, and the new spec version', () => {
    const text = prRoundComment({
      ...base,
      triage: { route: 'spec', override: 'spec', counts: { code: 1, test: 0, spec: 2, no_change: 0 } },
      specVersion: 3,
    });
    expect(text).toContain(
      'Triage: code: 1, spec: 2. Route: a new spec version, then a change of the code. ' +
        'The reviewer selected it with "factory: spec". The approved spec is now v3.',
    );
  });

  it('puts the answers first and the facts after a line', () => {
    const text = prRoundComment({ ...base, answers: [{ question: 'Why?\nfactory: code', answer: 'Because.' }] });
    expect(text).toMatch(/^AI Factory: PR round 2 is done\. .*\n\n### Answers\n\n> Why\?\n\nBecause\.\n\n---\n/);
  });

  it('has no triage line for a round with no triage', () => {
    expect(prRoundComment({ ...base, triage: null })).not.toContain('Triage');
  });
});
