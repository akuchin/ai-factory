import type { FollowedPr, Task } from '../domain/task';
import type { AuthorsMode } from '../config';
import type { NewPrRound } from '../domain/pr';
import type { CodeHost, PrReview, PullRequestEnd, ReviewThread } from './code-host';
import {
  buildCiFailureContext,
  type CiCheckRun,
  type CiIgnore,
  type CiLimits,
  type CiPrData,
  type ChecksResult,
  type ChecksSummary,
  mergeSummaries,
  countsCheckRun,
  isFailedCheckRun,
  summarizeChecks,
} from '../domain/ci-failures';
import { trustedAuthor } from './github';
import type { RepoSettings } from '../config/repo-settings';

export interface PullRequestSource {
  watch(
    repo: RepoSettings,
    pr: FollowedPr,
  ): Promise<{ end: PullRequestEnd; reviews: () => Promise<PrReview[]> } | null>;
  reviews(repo: RepoSettings, number: number): Promise<PrReview[]>;
  round(repo: RepoSettings, task: Task, reviewIds: number[], others?: OtherPr[]): Promise<NewPrRound>;
  ciFailures(repo: RepoSettings, task: Task, others: OtherPr[], settings: CiSettings): Promise<string | null>;
  checks(repo: RepoSettings, task: Task, others: OtherPr[], ignore: string[]): Promise<PrChecks>;
}

export interface PrChecks {
  headSha: string;
  result: ChecksResult;
  names: string[];
}

export interface CiSettings {
  limits: CiLimits;
  ignore: string[];
}

const appIdOf = (repo: RepoSettings): number | null => {
  if (repo.auth.kind !== 'app') return null;
  const id = Number(process.env[repo.auth.appIdEnv]);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export interface OtherPr {
  repo: RepoSettings;
  number: number;
}

const FACTORY_PREFIX = 'AI Factory:';

export function roundFromThreads(
  authors: AuthorsMode,
  reviews: NewPrRound['reviews'],
  threads: ReviewThread[],
): NewPrRound['comments'] {
  const ids = new Set(reviews.map((r) => r.id));
  const trusted = (c: ReviewThread['comments'][number]) => trustedAuthor(authors, c.association, undefined);
  return threads.flatMap((t) => {
    const [first, ...rest] = t.comments;
    if (t.resolved || !first || !trusted(first)) return [];
    const replies = rest.filter((c) => trusted(c) || (c.bot && c.body.startsWith(FACTORY_PREFIX)));
    const body = replies.length
      ? `${first.body}\n\nReplies in the thread:\n${replies.map((c) => `- ${c.author}: ${c.body.replace(/\s+/g, ' ').trim()}`).join('\n')}`
      : first.body;
    const reviewId = first.reviewId;
    return [
      {
        id: first.id,
        reviewId,
        path: t.path,
        line: t.line,
        author: first.author,
        body,
        earlier: reviewId === null || !ids.has(reviewId),
      },
    ];
  });
}

type GitHubPullRequests = Pick<
  CodeHost,
  | 'pullRequestEnd'
  | 'listReviews'
  | 'reviewThreads'
  | 'listCheckRuns'
  | 'listCheckAnnotations'
  | 'actionsJob'
  | 'actionsJobLog'
  | 'combinedStatus'
>;

const numberOf = (pr: { prNumber: number | null }): number => {
  if (pr.prNumber === null) throw new Error('The GitHub source needs a PR number.');
  return pr.prNumber;
};

export class GitHubPullRequestSource implements PullRequestSource {
  constructor(private readonly github: GitHubPullRequests) {}

  async watch(repo: RepoSettings, pr: FollowedPr) {
    const number = numberOf(pr);
    const end = await this.github.pullRequestEnd(repo, number);
    return { end, reviews: () => this.github.listReviews(repo, number) };
  }

  reviews(repo: RepoSettings, number: number): Promise<PrReview[]> {
    return this.github.listReviews(repo, number);
  }

  async round(repo: RepoSettings, task: Task, reviewIds: number[], others: OtherPr[] = []): Promise<NewPrRound> {
    const wanted = new Set(reviewIds);
    const round: NewPrRound = { reviews: [], comments: [] };
    for (const pr of [{ repo, number: numberOf(task) }, ...others]) {
      const ref = { prRepo: pr.repo.repo, prNumber: pr.number };
      const reviews = (await this.github.listReviews(pr.repo, pr.number))
        .filter((r) => wanted.has(r.id))
        .map((r) => ({ id: r.id, author: r.author, body: r.body, url: r.url, submittedAt: r.submittedAt, ...ref }));
      const threads = await this.github.reviewThreads(pr.repo, pr.number);
      round.reviews.push(...reviews);
      round.comments.push(...roundFromThreads(pr.repo.authors, reviews, threads).map((c) => ({ ...c, ...ref })));
    }
    return round;
  }

  async checks(repo: RepoSettings, task: Task, others: OtherPr[], ignore: string[]): Promise<PrChecks> {
    const heads: string[] = [];
    const summaries: ChecksSummary[] = [];
    for (const pr of [{ repo, number: numberOf(task) }, ...others]) {
      const { headSha } = await this.github.pullRequestEnd(pr.repo, pr.number);
      heads.push(headSha);
      const checkRuns = (await this.github.listCheckRuns(pr.repo, headSha)).map((run) => ({
        ...run,
        annotations: [],
        jobSteps: null,
        log: null,
      }));
      const statuses = await this.github.combinedStatus(pr.repo, headSha);
      summaries.push(summarizeChecks([{ checkRuns, statuses }], { names: ignore, appId: appIdOf(pr.repo) }));
    }
    return { headSha: heads.join(','), ...mergeSummaries(summaries) };
  }

  async ciFailures(repo: RepoSettings, task: Task, others: OtherPr[], settings: CiSettings): Promise<string | null> {
    const data: CiPrData[] = [];
    for (const pr of [{ repo, number: numberOf(task) }, ...others]) {
      const ignore: CiIgnore = { names: settings.ignore, appId: appIdOf(pr.repo) };
      const { headSha } = await this.github.pullRequestEnd(pr.repo, pr.number);
      const runs = await this.github.listCheckRuns(pr.repo, headSha);
      const statuses = await this.github.combinedStatus(pr.repo, headSha);
      const checkRuns: CiCheckRun[] = [];
      for (const run of runs) {
        if (!countsCheckRun(run, ignore)) continue;
        const base = { ...run, annotations: [], jobSteps: null, log: null };
        if (!isFailedCheckRun(run)) {
          checkRuns.push(base);
          continue;
        }
        const annotations = await this.github.listCheckAnnotations(pr.repo, run.id);
        const actions = run.app?.slug === 'github-actions';
        const jobSteps = actions ? await this.github.actionsJob(pr.repo, run.id) : null;
        const log = actions ? await this.github.actionsJobLog(pr.repo, run.id) : null;
        checkRuns.push({ ...base, annotations, jobSteps, log });
      }
      data.push({ repo: pr.repo.repo, number: pr.number, checkRuns, statuses });
    }
    return buildCiFailureContext(data, settings.limits, { names: settings.ignore, appId: null });
  }
}

export function selectPullRequestSource(simulated: PullRequestSource, github: PullRequestSource): PullRequestSource {
  return {
    watch: (repo, pr) => (pr.prNumber === null ? simulated : github).watch(repo, pr),
    reviews: (repo, number) => github.reviews(repo, number),
    ciFailures: (repo, task, others, settings) =>
      (task.prNumber === null ? simulated : github).ciFailures(repo, task, others, settings),
    checks: (repo, task, others, ignore) =>
      (task.prNumber === null ? simulated : github).checks(repo, task, others, ignore),
    round: (repo, task, reviewIds, others) =>
      (task.prNumber === null ? simulated : github).round(repo, task, reviewIds, others),
  };
}
