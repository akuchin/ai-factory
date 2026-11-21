import { Octokit } from '@octokit/rest';
import type { IssueSnapshot } from '../domain/issue';
import type { IssueRef } from '../domain/task';
import { isFactoryBranch } from '../domain/branches';
import { staleStatusLabels, statusLabelColor } from '../domain/status-labels';
import { errorMessage, httpStatus } from '../util';
import { type GitHubAuth, GitHubTokens } from './auth';
import type { GitHubClient, Probe } from './client';
import { fetchWithTimeout } from './fetch';

type RepoRef = { repo: string; auth: GitHubAuth };

export interface RepoSettings {
  repo: string;
  auth: GitHubAuth;
  label: string;
}

/**
 * The only write requests that the factory can send. The branch push goes through Git, not through this client.
 * The keys are the URL templates of Octokit.
 */
const ALLOWED_WRITES = new Set([
  'POST /repos/{owner}/{repo}/labels',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/labels',
  'DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/comments',
  'POST /repos/{owner}/{repo}/pulls',
  'PATCH /repos/{owner}/{repo}/pulls/{pull_number}',
  'POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies',
  'POST /repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers',
  // Epics: the merge of a story PR into the epic branch, and the merge of the default branch into the epic branch.
  'PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge',
  'POST /repos/{owner}/{repo}/merges',
  // After the merge of the final PR: the epic branch and the story branches. Only branches that start with "factory/".
  'DELETE /repos/{owner}/{repo}/git/refs/{ref}',
]);

/**
 * GraphQL sends each request as a POST, also a read. The factory sends only queries.
 * The REST API has no "resolved" state of a review thread, so the factory reads the threads with GraphQL.
 */
export function isGraphqlQuery(query: unknown): boolean {
  return typeof query === 'string' && /^\s*(query\b|\{)/.test(query.replace(/^\s*#.*$/gm, ''));
}

/**
 * The factory gives the text of a review to an agent. In a public repository anybody can write a review,
 * so the factory takes only the reviews of these people (prompt injection).
 */
export const TRUSTED_ASSOCIATIONS: readonly string[] = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export interface PrReview {
  id: number;
  /** For example CHANGES_REQUESTED, APPROVED, COMMENTED. */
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
  comments: { id: number; author: string; association: string; body: string; reviewId: number | null }[];
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          isResolved
          path
          line
          originalLine
          comments(first: 50) {
            nodes { databaseId body authorAssociation author { login } pullRequestReview { databaseId } }
          }
        }
      }
    }
  }
}`;

interface ThreadsAnswer {
  repository: {
    pullRequest: {
      reviewThreads: {
        nodes: {
          isResolved: boolean;
          path: string | null;
          line: number | null;
          originalLine: number | null;
          comments: {
            nodes: {
              databaseId: number;
              body: string;
              authorAssociation: string;
              author: { login: string } | null;
              pullRequestReview: { databaseId: number } | null;
            }[];
          };
        }[];
      };
    } | null;
  } | null;
}

export interface PullRequestEnd {
  open: boolean;
  mergedAt: Date | null;
  closedAt: Date | null;
  /**
   * GitHub calculates `mergeable` in the background: `null` (or the state `unknown`) means "not known yet".
   * The call of `pulls.get` starts the calculation.
   */
  mergeable: boolean | null;
  /** For example `clean`, `dirty` (a conflict), `blocked`, `behind`, `unstable`, `unknown`. */
  mergeableState: string | null;
  baseRef: string;
}

/**
 * With write=false the factory sends only GET requests.
 * With write=true it can also send the requests in ALLOWED_WRITES and no others.
 */
export class OctokitGitHubClient implements GitHubClient {
  private readonly clients = new Map<string, Octokit>();

  private readonly writeSetting: () => boolean;

  constructor(
    write: boolean | (() => boolean),
    private readonly tokens: GitHubTokens = new GitHubTokens(),
  ) {
    this.writeSetting = typeof write === 'function' ? write : () => write;
  }

  /** A view for one task: its own octokit cache, the same tokens, and a write value that does not change. */
  withWrite(write: boolean): GitHubClient {
    return new OctokitGitHubClient(write, this.tokens);
  }

  get write(): boolean {
    return this.writeSetting();
  }

  private client(r: { repo: string; auth: GitHubAuth }): Octokit {
    const cached = this.clients.get(r.repo);
    if (cached) return cached;
    const octokit = new Octokit({
      userAgent: 'ai-factory',
      // @octokit/request 10 uses fetch and ignores "timeout". Without a limit, a lost connection hangs the poller for
      // hours.
      request: { fetch: fetchWithTimeout },
      // A 404 is a normal answer for the checks. Do not write each request to the log.
      log: { debug: () => {}, info: () => {}, warn: console.warn, error: console.error },
    });
    octokit.hook.before('request', (options) => {
      if (options.method === 'GET' || options.method === 'HEAD') return;
      if (options.method === 'POST' && options.url === '/graphql') {
        if (isGraphqlQuery(options.query)) return;
        throw new Error('The factory sends only GraphQL queries, not mutations.');
      }
      const route = `${options.method} ${options.url}`;
      if (!this.write) throw new Error(`GitHub writes are off (github.write: false). The factory refused ${route}.`);
      if (!ALLOWED_WRITES.has(route)) throw new Error(`The factory does not send this request: ${route}.`);
    });
    // An installation token lives 1 hour, so the client asks for the token before each request.
    octokit.hook.before('request', async (options) => {
      options.headers.authorization = `token ${await this.tokens.token(r.repo, r.auth)}`;
    });
    this.clients.set(r.repo, octokit);
    return octokit;
  }

  private split(repo: string) {
    const [owner, name] = repo.split('/') as [string, string];
    return { owner, repo: name };
  }

  async listLabeledIssues(r: RepoSettings): Promise<IssueRef[]> {
    const items = await this.client(r).paginate(this.client(r).issues.listForRepo, {
      ...this.split(r.repo),
      state: 'open',
      labels: r.label,
      per_page: 100,
    });
    return items.filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title, url: i.html_url }));
  }

  async labeledAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null> {
    const gh = this.client(r);
    const events = await gh.paginate(gh.issues.listEvents, {
      ...this.split(r.repo),
      issue_number: number,
      per_page: 100,
    });
    return lastLabeledAt(events, r.label, notAfter);
  }

  /** Both dates are null for an open PR. */
  async pullRequestEnd(r: RepoSettings, number: number): Promise<PullRequestEnd> {
    const { data } = await this.client(r).pulls.get({ ...this.split(r.repo), pull_number: number });
    const open = data.state === 'open';
    return {
      open,
      mergedAt: data.merged_at ? new Date(data.merged_at) : null,
      closedAt: !open && data.closed_at ? new Date(data.closed_at) : null,
      mergeable: data.mergeable ?? null,
      mergeableState: data.mergeable_state ?? null,
      baseRef: data.base.ref,
    };
  }

  async listReviews(r: RepoSettings, number: number): Promise<PrReview[]> {
    const gh = this.client(r);
    const items = await gh.paginate(gh.pulls.listReviews, {
      ...this.split(r.repo),
      pull_number: number,
      per_page: 100,
    });
    return items.map((x) => ({
      id: x.id,
      state: x.state,
      author: x.user?.login ?? 'unknown',
      association: x.author_association,
      body: x.body ?? '',
      url: x.html_url ?? null,
      submittedAt: x.submitted_at ? new Date(x.submitted_at) : null,
    }));
  }

  /** The first 100 threads with the first 50 comments of each. */
  async reviewThreads(r: RepoSettings, number: number): Promise<ReviewThread[]> {
    const { owner, repo } = this.split(r.repo);
    const data = await this.client(r).graphql<ThreadsAnswer>(THREADS_QUERY, { owner, name: repo, number });
    const nodes = data.repository?.pullRequest?.reviewThreads.nodes ?? [];
    return nodes.map((t) => ({
      resolved: t.isResolved,
      path: t.path,
      line: t.line ?? t.originalLine,
      comments: t.comments.nodes.map((c) => ({
        id: c.databaseId,
        author: c.author?.login ?? 'unknown',
        association: c.authorAssociation,
        body: c.body,
        reviewId: c.pullRequestReview?.databaseId ?? null,
      })),
    }));
  }

  async issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot> {
    const gh = this.client(r);
    const { data: issue } = await gh.issues.get({ ...this.split(r.repo), issue_number: number });
    const comments = await gh.paginate(gh.issues.listComments, {
      ...this.split(r.repo),
      issue_number: number,
      per_page: 100,
    });
    return {
      repo: r.repo,
      number,
      title: issue.title,
      body: issue.body ?? '',
      url: issue.html_url,
      comments: comments.map((c) => ({
        author: c.user?.login ?? 'unknown',
        body: c.body ?? '',
        createdAt: c.created_at,
      })),
      readAt: new Date().toISOString(),
    };
  }

  /**
   * All files come from the same commit of the default branch.
   * The reader returns null for a file that does not exist.
   */
  async defaultBranchReader(r: RepoSettings): Promise<{ sha: string; read: (path: string) => Promise<string | null> }> {
    const gh = this.client(r);
    const where = this.split(r.repo);
    const { data: repo } = await gh.repos.get(where);
    const { data: branch } = await gh.repos.getBranch({ ...where, branch: repo.default_branch });
    const sha = branch.commit.sha;
    return {
      sha,
      read: async (path) => {
        try {
          const { data } = await gh.repos.getContent({ ...where, path, ref: sha });
          if (Array.isArray(data) || data.type !== 'file' || !('content' in data)) return null;
          return Buffer.from(data.content, 'base64').toString('utf8');
        } catch (err) {
          if (httpStatus(err) === 404) return null;
          throw err;
        }
      },
    };
  }

  // Writes. Each one needs github.write: true.

  async setStatusLabel(r: RepoSettings, issueNumber: number, label: string): Promise<void> {
    const gh = this.client(r);
    const where = { ...this.split(r.repo), issue_number: issueNumber };
    const { data: current } = await gh.issues.get(where);
    const names = current.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? '')));
    for (const old of staleStatusLabels(names, label)) {
      await gh.issues.removeLabel({ ...where, name: old }).catch((err) => {
        if (httpStatus(err) !== 404) throw err;
      });
    }
    if (names.includes(label)) return;
    try {
      await gh.issues.addLabels({ ...where, labels: [label] });
    } catch (err) {
      if (httpStatus(err) !== 422 && httpStatus(err) !== 404) throw err;
      await this.ensureLabel(r, label);
      await gh.issues.addLabels({ ...where, labels: [label] });
    }
  }

  private async ensureLabel(r: RepoSettings, name: string): Promise<void> {
    const color = statusLabelColor(name);
    await this.client(r)
      .issues.createLabel({ ...this.split(r.repo), name, color, description: 'Status of the AI Factory task' })
      .catch((err) => {
        if (httpStatus(err) !== 422) throw err;
      });
  }

  async comment(r: RepoSettings, issueNumber: number, body: string): Promise<void> {
    await this.client(r).issues.createComment({ ...this.split(r.repo), issue_number: issueNumber, body });
  }

  async replyToReviewComment(r: RepoSettings, number: number, commentId: number, body: string): Promise<void> {
    await this.client(r).pulls.createReplyForReviewComment({
      ...this.split(r.repo),
      pull_number: number,
      comment_id: commentId,
      body,
    });
  }

  /** A request to a person who already reviewed the PR is a "re-request" in GitHub. */
  async requestReviewers(r: RepoSettings, number: number, logins: string[]): Promise<void> {
    if (!logins.length) return;
    await this.client(r).pulls.requestReviewers({ ...this.split(r.repo), pull_number: number, reviewers: logins });
  }

  async upsertPullRequest(
    r: RepoSettings,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<{ number: number; url: string; created: boolean }> {
    const gh = this.client(r);
    const { owner, repo } = this.split(r.repo);
    const { data: open } = await gh.pulls.list({
      owner,
      repo,
      state: 'open',
      head: `${owner}:${pr.head}`,
      per_page: 1,
    });
    const existing = open[0];
    if (existing) {
      await gh.pulls.update({ owner, repo, pull_number: existing.number, title: pr.title, body: pr.body });
      return { number: existing.number, url: existing.html_url, created: false };
    }
    const { data } = await gh.pulls.create({ owner, repo, ...pr });
    return { number: data.number, url: data.html_url, created: true };
  }

  /** 405 and 409 mean that GitHub cannot merge, for example a conflict with the base branch. */
  async mergePullRequest(
    r: RepoSettings,
    number: number,
    o: { method: 'squash' | 'merge'; title: string; message: string },
  ): Promise<{ merged: true; sha: string } | { merged: false; reason: string }> {
    try {
      const { data } = await this.client(r).pulls.merge({
        ...this.split(r.repo),
        pull_number: number,
        merge_method: o.method,
        commit_title: o.title,
        commit_message: o.message,
      });
      return { merged: true, sha: data.sha };
    } catch (err) {
      const status = httpStatus(err);
      if (status === 405 || status === 409) return { merged: false, reason: errorMessage(err) };
      throw err;
    }
  }

  /** A branch that does not exist is not an error. */
  async deleteBranch(r: RepoSettings, branch: string): Promise<void> {
    if (!isFactoryBranch(branch)) throw new Error(`The factory deletes only its own branches, not ${branch}.`);
    try {
      await this.client(r).git.deleteRef({ ...this.split(r.repo), ref: `heads/${branch}` });
    } catch (err) {
      if (httpStatus(err) !== 404 && httpStatus(err) !== 422) throw err;
    }
  }

  /** A merge commit on GitHub. "nothing": the base branch already has the head. */
  async mergeBranch(
    r: RepoSettings,
    o: { base: string; head: string; message: string },
  ): Promise<{ result: 'merged' | 'nothing'; sha: string | null } | { result: 'conflict'; reason: string }> {
    try {
      const res = await this.client(r).repos.merge({
        ...this.split(r.repo),
        base: o.base,
        head: o.head,
        commit_message: o.message,
      });
      // Octokit types only 201. GitHub answers 204 with no body when the base already has the head.
      if ((res.status as number) === 204) return { result: 'nothing', sha: null };
      return { result: 'merged', sha: res.data?.sha ?? null };
    } catch (err) {
      if (httpStatus(err) === 409) return { result: 'conflict', reason: errorMessage(err) };
      throw err;
    }
  }

  missingEnv(auth: GitHubAuth): string | null {
    return this.tokens.missingEnv(auth);
  }

  private async probe<T>(run: () => Promise<T>): Promise<Probe<T>> {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      return { ok: false, status: httpStatus(err), message: errorMessage(err) };
    }
  }

  probeUser(r: RepoRef) {
    return this.probe(async () => ({ login: (await this.client(r).users.getAuthenticated()).data.login }));
  }

  probeApp(auth: Extract<GitHubAuth, { kind: 'app' }>) {
    return this.probe(async () => ({ slug: (await this.tokens.app(auth)).slug }));
  }

  probeInstallation(repo: string, auth: Extract<GitHubAuth, { kind: 'app' }>) {
    return this.probe(async () => ({ permissions: (await this.tokens.installation(repo, auth)).permissions }));
  }

  probeRepository(r: RepoRef, o: { readIssues?: boolean } = {}) {
    return this.probe(async () => {
      const gh = this.client(r);
      const where = this.split(r.repo);
      const { data } = await gh.repos.get(where);
      if (o.readIssues) await gh.issues.listForRepo({ ...where, per_page: 1 });
      return { fullName: data.full_name, isPrivate: data.private, push: data.permissions?.push };
    });
  }

  probePullRequestList(r: RepoRef) {
    return this.probe(async () => {
      await this.client(r).pulls.list({ ...this.split(r.repo), state: 'open', per_page: 1 });
      return null;
    });
  }

  probeLabel(r: RepoSettings) {
    return this.probe(async () => {
      await this.client(r).issues.getLabel({ ...this.split(r.repo), name: r.label });
      return null;
    });
  }

  probeConfigFolder(r: RepoSettings) {
    return this.probe(async () => {
      const { data } = await this.client(r).repos.getContent({ ...this.split(r.repo), path: '.ai-factory' });
      const { read } = await this.defaultBranchReader(r);
      return { entries: Array.isArray(data) ? data.length : null, read };
    });
  }
}

/** Exported for the tests. */
export function lastLabeledAt(
  events: { event?: string | null; created_at?: string | null; label?: { name?: string | null } | null }[],
  label: string,
  notAfter: Date,
): Date | null {
  let last: Date | null = null;
  for (const e of events) {
    if (e.event !== 'labeled' || e.label?.name !== label || !e.created_at) continue;
    const at = new Date(e.created_at);
    if (at <= notAfter && (!last || at > last)) last = at;
  }
  return last;
}
