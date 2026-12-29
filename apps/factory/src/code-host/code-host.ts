import type { GitHubAuth, InstallationRepositories } from '../github/auth';
import type { CiAnnotation, CiJobStep, CiStatus } from '../domain/ci-failures';
import type { RepoRef, RepoSettings } from '../config/repo-settings';
import type { GitAuthor } from '../domain/task';
import type { Probe } from '../net/probe';

export type CommitFile = { path: string; content: string; executable: boolean };

export interface PrReview {
  id: number;
  state: string;
  author: string;
  association: string;
  body: string;
  url: string | null;
  submittedAt: Date | null;
}

export interface ReviewThread {
  resolved: boolean;
  path: string | null;
  line: number | null;
  comments: { id: number; author: string; association: string; bot: boolean; body: string; reviewId: number | null }[];
}

export type CiPermission = 'checks' | 'actions' | 'statuses';

export interface CheckRunInfo {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  outputTitle: string | null;
  outputSummary: string | null;
  detailsUrl: string | null;
  app: { id: number | null; slug: string | null } | null;
}

export interface PullRequestEnd {
  open: boolean;
  mergedAt: Date | null;
  closedAt: Date | null;
  mergeable: boolean | null;
  mergeableState: string | null;
  baseRef: string;
  headSha: string;
}

export interface AttachmentUpload {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  signal: AbortSignal;
}

export interface AssetCommit {
  branch: string;
  path: string;
  bytes: Uint8Array;
  signal: AbortSignal;
}

export interface CodeHost {
  readonly write: boolean;
  withWrite(write: boolean): CodeHost;

  pullRequestEnd(r: RepoSettings, number: number): Promise<PullRequestEnd>;
  listReviews(r: RepoSettings, number: number): Promise<PrReview[]>;
  reviewThreads(r: RepoSettings, number: number): Promise<ReviewThread[]>;
  listCheckRuns(r: RepoSettings, sha: string): Promise<CheckRunInfo[]>;
  listCheckAnnotations(r: RepoSettings, checkRunId: number): Promise<CiAnnotation[]>;
  actionsJob(r: RepoSettings, jobId: number): Promise<CiJobStep[]>;
  actionsJobLog(r: RepoSettings, jobId: number): Promise<string | null>;
  combinedStatus(r: RepoSettings, sha: string): Promise<CiStatus[]>;
  probeCiRead(r: RepoRef): Promise<Probe<{ forbidden: CiPermission[] }>>;
  repositoryDescription(r: RepoSettings): Promise<string | null>;
  defaultBranchReader(
    r: RepoSettings,
  ): Promise<{ branch: string; sha: string; read: (path: string) => Promise<string | null> }>;
  branchReader(
    r: RepoSettings,
    branch: string,
  ): Promise<{ branch: string; sha: string; read: (path: string) => Promise<string | null> }>;
  branchExists(r: RepoSettings, branch: string): Promise<boolean>;
  findOpenPullRequest(r: RepoSettings, head: string): Promise<{ number: number; url: string } | null>;
  resetBranch(r: RepoSettings, o: { branch: string; sha: string }): Promise<void>;
  commitFiles(
    r: RepoSettings,
    o: { branch: string; message: string; author: GitAuthor; files: CommitFile[] },
  ): Promise<string>;

  commentOnPullRequest(r: RepoSettings, number: number, body: string): Promise<void>;
  replyToReviewComment(r: RepoSettings, number: number, commentId: number, body: string): Promise<void>;
  requestReviewers(r: RepoSettings, number: number, logins: string[]): Promise<void>;
  uploadAttachment(r: RepoSettings, file: AttachmentUpload): Promise<string>;
  commitAsset(r: RepoSettings, asset: AssetCommit): Promise<string>;
  upsertPullRequest(
    r: RepoSettings,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<{ number: number; url: string; created: boolean }>;
  mergePullRequest(
    r: RepoSettings,
    number: number,
    o: { method: 'squash' | 'merge'; title: string; message: string },
  ): Promise<{ merged: true; sha: string } | { merged: false; reason: string }>;
  createLabel(r: RepoSettings, name: string): Promise<{ created: boolean }>;
  listInstallationRepositories(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<InstallationRepositories[]>;
  deleteBranch(r: RepoSettings, branch: string, branchPrefix: string): Promise<void>;

  repositoryUrl(repo: string): string;
  commitUrl(repo: string, sha: string): string;
  fileUrl(repo: string, branch: string, path: string): string;

  missingEnv(auth: GitHubAuth): string | null;
  probeUser(r: RepoRef): Promise<Probe<{ login: string }>>;
  probeApp(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<Probe<{ slug: string }>>;
  probeInstallation(
    repo: string,
    auth: Extract<GitHubAuth, { kind: 'app' }>,
  ): Promise<Probe<{ permissions: Record<string, string> }>>;
  probeRepository(
    r: RepoRef,
    o?: { readIssues?: boolean },
  ): Promise<Probe<{ fullName: string; isPrivate: boolean; push: boolean | undefined }>>;
  probePullRequestList(r: RepoRef): Promise<Probe<null>>;
  probeConfigFolder(
    r: RepoSettings,
  ): Promise<Probe<{ entries: number | null; read: (path: string) => Promise<string | null> }>>;
}
