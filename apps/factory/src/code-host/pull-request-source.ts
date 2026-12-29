import type { RepoSettings } from '../config/repo-settings';
import type { ChecksResult, CiLimits } from '../domain/ci-failures';
import type { NewPrRound } from '../domain/pr';
import type { FollowedPr, Task } from '../domain/task';
import type { PrReview, PullRequestEnd } from './code-host';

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

export interface OtherPr {
  repo: RepoSettings;
  number: number;
}
