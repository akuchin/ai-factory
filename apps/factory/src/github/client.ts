import type { GitHubAuth } from './auth';
import type { IssueSnapshot } from '../domain/issue';
import type { IssueRef } from '../domain/task';
import type { PrReview, PullRequestEnd, RepoSettings, ReviewThread } from './github';

/** The result of a diagnostic call: the data, or the HTTP status and the message of the failure. */
export type Probe<T> = { ok: true; value: T } | { ok: false; status: number | undefined; message: string };

type RepoRef = { repo: string; auth: GitHubAuth };

export interface GitHubClient {
  readonly write: boolean;
  withWrite(write: boolean): GitHubClient;

  listLabeledIssues(r: RepoSettings): Promise<IssueRef[]>;
  labeledAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null>;
  pullRequestEnd(r: RepoSettings, number: number): Promise<PullRequestEnd>;
  listReviews(r: RepoSettings, number: number): Promise<PrReview[]>;
  reviewThreads(r: RepoSettings, number: number): Promise<ReviewThread[]>;
  issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot>;
  defaultBranchReader(r: RepoSettings): Promise<{ sha: string; read: (path: string) => Promise<string | null> }>;

  setStatusLabel(r: RepoSettings, issueNumber: number, label: string): Promise<void>;
  comment(r: RepoSettings, issueNumber: number, body: string): Promise<void>;
  replyToReviewComment(r: RepoSettings, number: number, commentId: number, body: string): Promise<void>;
  requestReviewers(r: RepoSettings, number: number, logins: string[]): Promise<void>;
  upsertPullRequest(
    r: RepoSettings,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<{ number: number; url: string; created: boolean }>;
  mergePullRequest(
    r: RepoSettings,
    number: number,
    o: { method: 'squash' | 'merge'; title: string; message: string },
  ): Promise<{ merged: true; sha: string } | { merged: false; reason: string }>;
  deleteBranch(r: RepoSettings, branch: string): Promise<void>;
  mergeBranch(
    r: RepoSettings,
    o: { base: string; head: string; message: string },
  ): Promise<{ result: 'merged' | 'nothing'; sha: string | null } | { result: 'conflict'; reason: string }>;

  // The calls of the repository diagnostics (repo-checker.ts). They return data, not UI texts.
  missingEnv(auth: GitHubAuth): string | null;
  probeUser(r: RepoRef): Promise<Probe<{ login: string }>>;
  probeApp(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<Probe<{ slug: string }>>;
  probeInstallation(
    repo: string,
    auth: Extract<GitHubAuth, { kind: 'app' }>,
  ): Promise<Probe<{ permissions: Record<string, string> }>>;
  /** `push` is undefined when GitHub gives no permissions of the repository. */
  probeRepository(
    r: RepoRef,
    o?: { readIssues?: boolean },
  ): Promise<Probe<{ fullName: string; isPrivate: boolean; push: boolean | undefined }>>;
  probePullRequestList(r: RepoRef): Promise<Probe<null>>;
  probeLabel(r: RepoSettings): Promise<Probe<null>>;
  probeConfigFolder(
    r: RepoSettings,
  ): Promise<Probe<{ entries: number | null; read: (path: string) => Promise<string | null> }>>;
}
