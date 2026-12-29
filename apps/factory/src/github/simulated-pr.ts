import type { NewPrRound } from '../domain/pr';
import type { FollowedPr, Task } from '../domain/task';
import type { Store } from '../db/store';
import type { PrReview } from '../code-host/code-host';
import type { RepoSettings } from '../config/repo-settings';
import { TRUSTED_ASSOCIATIONS } from '../code-host/trusted-author';
import type { CiSettings, OtherPr, PrChecks, PullRequestSource } from '../code-host/pull-request-source';
import { buildCiFailureContext, type CiCheckRun, summarizeChecks } from '../domain/ci-failures';
import { parseSimScript, simOutcome } from '../agent/sim-script';

const SIMULATED_REVIEW_ID = 1;
const SIMULATED_HEAD_SHA = '0000000000000000000000000000000000000001';

function prKind(issueBody: string) {
  const parsed = parseSimScript(issueBody);
  return parsed.ok ? simOutcome(parsed.script, 'pr', 0) : 'none';
}

export function simulatedReviewIds(issueBody: string, prReviewId: number | null): number[] {
  return prKind(issueBody) !== 'none' && prReviewId === null ? [SIMULATED_REVIEW_ID] : [];
}

export function simulatedMergeState(issueBody: string): 'clean' | 'dirty' {
  const parsed = parseSimScript(issueBody);
  return parsed.ok ? simOutcome(parsed.script, 'merge', 0) : 'clean';
}

export function simulatedPrRound(issueBody: string): NewPrRound {
  const found = prKind(issueBody);
  const kind = found === 'none' ? 'prreview' : found;
  const thread = (id: number, line: number, body: string) => ({
    id,
    reviewId: SIMULATED_REVIEW_ID,
    path: 'src/index.ts',
    line,
    author: 'reviewer',
    body,
    earlier: false,
  });
  const question = thread(102, 30, 'Why is this check necessary?');
  const review = (body: string) => ({
    id: SIMULATED_REVIEW_ID,
    author: 'reviewer',
    body: `Simulated review (sim:${kind}): ${body}`,
    url: null,
    submittedAt: null,
  });
  if (kind === 'prspec') {
    return {
      reviews: [review('the approach is wrong.')],
      comments: [thread(103, 5, 'The approach is wrong: parse the file as a stream, not in memory.'), question],
    };
  }
  if (kind === 'prreply') return { reviews: [review('one question.')], comments: [question] };
  return {
    reviews: [review('rename the helper and add a test for an empty input.')],
    comments: [thread(101, 12, 'Rename `helper` to `parseInput`.'), question],
  };
}

function simulatedCheckRuns(kind: 'pass' | 'fail' | 'pending'): CiCheckRun[] {
  const run = (name: string, status: string, conclusion: string | null, summary: string | null): CiCheckRun => ({
    name,
    status,
    conclusion,
    detailsUrl: null,
    outputTitle: null,
    outputSummary: summary,
    app: null,
    annotations: [],
    jobSteps: null,
    log: null,
  });
  if (kind === 'pending') return [run('build', 'in_progress', null, null)];
  if (kind === 'pass') return [run('build', 'completed', 'success', null)];
  return [
    {
      ...run('build', 'completed', 'failure', 'Build failed: 1 error.'),
      annotations: [
        {
          path: 'src/index.ts',
          startLine: 12,
          level: 'failure',
          title: null,
          message: "Cannot find name 'parseInput'.",
        },
      ],
    },
    run('lint', 'completed', 'success', null),
  ];
}

export class SimulatedPullRequestSource implements PullRequestSource {
  constructor(private readonly store: { tasks: Pick<Store['tasks'], 'lastIssueBody'> }) {}

  async watch(_repo: RepoSettings, pr: FollowedPr) {
    if (pr.state !== 'pr_ready' && pr.state !== 'pr_checks') return null;
    const body = (await this.store.tasks.lastIssueBody(pr.taskId)) ?? '';
    const mergeableState = simulatedMergeState(body);
    return {
      end: {
        open: true,
        mergedAt: null,
        closedAt: null,
        mergeable: mergeableState === 'clean',
        mergeableState,
        baseRef: pr.baseBranch ?? 'main',
        headSha: SIMULATED_HEAD_SHA,
      },
      reviews: async () =>
        simulatedReviewIds(body, pr.prReviewId).map((id) => ({
          id,
          state: 'CHANGES_REQUESTED',
          author: 'reviewer',
          association: TRUSTED_ASSOCIATIONS[0] ?? 'OWNER',
          body: '',
          url: null,
          submittedAt: null,
        })),
    };
  }

  async reviews(): Promise<PrReview[]> {
    return [];
  }

  async round(_repo: RepoSettings, task: Task): Promise<NewPrRound> {
    return simulatedPrRound((await this.store.tasks.lastIssueBody(task.id)) ?? '');
  }

  async checks(_repo: RepoSettings, task: Task): Promise<PrChecks> {
    const parsed = parseSimScript((await this.store.tasks.lastIssueBody(task.id)) ?? '');
    let kind: 'pass' | 'fail' | 'pending' = 'pass';
    if (parsed.ok && (task.prRound === 0 || (parsed.script.ci?.length ?? 0) > 1)) {
      kind = simOutcome(parsed.script, 'ci', task.prRound);
    }
    const summary = summarizeChecks([{ checkRuns: simulatedCheckRuns(kind), statuses: [] }], {
      names: [],
      appId: null,
    });
    return { headSha: `${SIMULATED_HEAD_SHA}-${task.prRound}`, ...summary };
  }

  async ciFailures(_repo: RepoSettings, task: Task, _others: OtherPr[], settings: CiSettings): Promise<string | null> {
    const parsed = parseSimScript((await this.store.tasks.lastIssueBody(task.id)) ?? '');
    const kind = parsed.ok ? simOutcome(parsed.script, 'ci', 0) : 'pass';
    return buildCiFailureContext(
      [{ repo: task.repo, number: 1, checkRuns: simulatedCheckRuns(kind), statuses: [] }],
      settings.limits,
      { names: settings.ignore, appId: null },
    );
  }
}
