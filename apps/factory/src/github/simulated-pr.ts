import type { NewPrRound } from '../domain/pr';
import type { FollowedPr, Task } from '../domain/task';
import type { Store } from '../db/store';
import type { RepoSettings } from './github';
import { TRUSTED_ASSOCIATIONS } from './github';
import type { PullRequestSource } from './pr-source';
import { parseSimScript, simOutcome } from '../agent/sim-script';

const SIMULATED_REVIEW_ID = 1;

/** A bad script gives `none`: the agent step shows the error. */
function prKind(issueBody: string) {
  const parsed = parseSimScript(issueBody);
  return parsed.ok ? simOutcome(parsed.script, 'pr', 0) : 'none';
}

/**
 * sim:prreview, sim:prspec, sim:prreply: a task with a simulated PR gets one "Request changes" review.
 * The factory then does one PR round, as for a real review.
 */
export function simulatedReviewIds(issueBody: string, prReviewId: number | null): number[] {
  return prKind(issueBody) !== 'none' && prReviewId === null ? [SIMULATED_REVIEW_ID] : [];
}

/** sim:conflict: the simulated PR has a conflict with its base branch. A bad script gives `clean`. */
export function simulatedMergeState(issueBody: string): 'clean' | 'dirty' {
  const parsed = parseSimScript(issueBody);
  return parsed.ok ? simOutcome(parsed.script, 'merge', 0) : 'clean';
}

/**
 * sim:prreview: a rename, a test, and a question. The triage gives the route "code".
 * sim:prspec: a remark about the approach. The triage gives the route "spec".
 * sim:prreply: only a question. The triage gives the route "reply".
 */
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

export class SimulatedPullRequestSource implements PullRequestSource {
  constructor(private readonly store: Pick<Store, 'lastIssueBody'>) {}

  async watch(_repo: RepoSettings, pr: FollowedPr) {
    if (pr.state !== 'pr_ready') return null;
    const body = (await this.store.lastIssueBody(pr.taskId)) ?? '';
    const mergeableState = simulatedMergeState(body);
    return {
      // A simulated PR has no GitHub data. The poller does not read the default branch, so `main` stands for it.
      end: {
        open: true,
        mergedAt: null,
        closedAt: null,
        mergeable: mergeableState === 'clean',
        mergeableState,
        baseRef: pr.baseBranch ?? 'main',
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

  async round(_repo: RepoSettings, task: Task): Promise<NewPrRound> {
    return simulatedPrRound((await this.store.lastIssueBody(task.id)) ?? '');
  }
}
