import { Octokit, type RestEndpointMethodTypes } from '@octokit/rest';
import type { AuthorsMode } from '../config';
import { ASSETS_SUFFIX, BOOTSTRAP_BRANCH, isTaskBranch } from '../domain/branches';
import { SCREENSHOT_FILE } from '../files/screenshot-files';
import { errorMessage, httpStatus } from '../util';
import { type GitHubAuth, GitHubTokens, type InstallationRepositories } from './auth';
import type { RepoRef, RepoSettings } from '../config/repo-settings';
import type { GitAuthor } from '../domain/task';
import type { Probe } from '../net/probe';
import type {
  CheckRunInfo,
  CiPermission,
  AssetCommit,
  AttachmentUpload,
  CodeHost,
  CommitFile,
  PrReview,
  PullRequestEnd,
  ReviewThread,
} from './code-host';
import { fetchWithTimeout } from '../net/fetch';
import type { CiAnnotation, CiJobStep, CiStatus } from '../domain/ci-failures';

type CombinedStatus = RestEndpointMethodTypes['repos']['getCombinedStatusForRef']['response']['data'];

const refuseOtherBranch = (branch: string) => {
  if (branch !== BOOTSTRAP_BRANCH) {
    throw new Error(`The factory writes only its own branches, not ${branch}.`);
  }
};

const ATTACHMENT_UPLOAD = 'https://uploads.github.com/user-attachments/assets{?name,content_type,repository_id}';
const ATTACHMENT_URL = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/;

const ALLOWED_WRITES = new Set([
  'POST /repos/{owner}/{repo}/labels',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/labels',
  'DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/comments',
  'POST /repos/{owner}/{repo}/pulls',
  'PATCH /repos/{owner}/{repo}/pulls/{pull_number}',
  'POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies',
  'POST /repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers',
  'PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge',
  'DELETE /repos/{owner}/{repo}/git/refs/{ref}',
  'POST /repos/{owner}/{repo}/git/refs',
  'PATCH /repos/{owner}/{repo}/git/refs/{ref}',
  'POST /repos/{owner}/{repo}/git/blobs',
  'POST /repos/{owner}/{repo}/git/trees',
  'POST /repos/{owner}/{repo}/git/commits',
  `POST ${ATTACHMENT_UPLOAD}`,
]);

export function isGraphqlQuery(query: unknown): boolean {
  return typeof query === 'string' && /^\s*(query\b|\{)/.test(query.replace(/^\s*#.*$/gm, ''));
}

export const TRUSTED_ASSOCIATIONS: readonly string[] = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export function trustedAuthor(authors: AuthorsMode, association: string, userType: string | undefined): boolean {
  if (authors === 'any') return true;
  // why: a GitHub App writes as a Bot only on a repository where an admin installed it, so a Bot is not a stranger.
  return TRUSTED_ASSOCIATIONS.includes(association) || userType === 'Bot';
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
            nodes { databaseId body authorAssociation author { __typename login } pullRequestReview { databaseId } }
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
              author: { __typename: string; login: string } | null;
              pullRequestReview: { databaseId: number } | null;
            }[];
          };
        }[];
      };
    } | null;
  } | null;
}

const ASSET_ATTEMPTS = 3;

type WriteMode = 'base' | 'on' | 'off';

function authKey(auth: GitHubAuth): string {
  return auth.kind === 'app' ? `app:${auth.app}:${auth.appIdEnv}:${auth.privateKeyEnv}` : `token:${auth.tokenEnv}`;
}

export class GitHubAccess {
  private readonly writeSetting: () => boolean;

  constructor(
    write: boolean | (() => boolean),
    readonly tokens: GitHubTokens = new GitHubTokens(),
    private readonly clients = new Map<string, Octokit>(),
    private readonly mode: WriteMode = 'base',
    readonly descriptions = new Map<string, { value: string | null; at: number }>(),
  ) {
    this.writeSetting = typeof write === 'function' ? write : () => write;
  }

  withWrite(write: boolean): GitHubAccess {
    return new GitHubAccess(write, this.tokens, this.clients, write ? 'on' : 'off', this.descriptions);
  }

  get write(): boolean {
    return this.writeSetting();
  }

  client(r: { repo: string; auth: GitHubAuth }): Octokit {
    const key = `${this.mode}\n${r.repo}\n${authKey(r.auth)}`;
    const cached = this.clients.get(key);
    if (cached) return cached;
    const octokit = new Octokit({
      userAgent: 'ai-factory',
      request: { fetch: fetchWithTimeout },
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
    octokit.hook.before('request', async (options) => {
      options.headers.authorization = `token ${await this.tokens.token(r.repo, r.auth)}`;
    });
    this.clients.set(key, octokit);
    return octokit;
  }

  split(repo: string) {
    const [owner, name] = repo.split('/') as [string, string];
    return { owner, repo: name };
  }

  async probe<T>(run: () => Promise<T>): Promise<Probe<T>> {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      return { ok: false, status: httpStatus(err), message: errorMessage(err) };
    }
  }
}

const DESCRIPTION_TTL_MS = 10 * 60 * 1000;

export class GitHubCodeHost implements CodeHost {
  constructor(private readonly access: GitHubAccess) {}

  async repositoryDescription(r: RepoSettings): Promise<string | null> {
    const hit = this.access.descriptions.get(r.repo);
    if (hit && Date.now() - hit.at < DESCRIPTION_TTL_MS) return hit.value;
    const { data } = await this.client(r).repos.get(this.split(r.repo));
    const value = data.description?.trim() || null;
    this.access.descriptions.set(r.repo, { value, at: Date.now() });
    return value;
  }

  withWrite(write: boolean): CodeHost {
    return new GitHubCodeHost(this.access.withWrite(write));
  }

  get write(): boolean {
    return this.access.write;
  }

  private client(r: { repo: string; auth: GitHubAuth }): Octokit {
    return this.access.client(r);
  }

  private split(repo: string) {
    return this.access.split(repo);
  }

  private probe<T>(run: () => Promise<T>): Promise<Probe<T>> {
    return this.access.probe(run);
  }

  private get tokens(): GitHubTokens {
    return this.access.tokens;
  }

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
      headSha: data.head.sha,
    };
  }

  async listCheckRuns(r: RepoSettings, sha: string): Promise<CheckRunInfo[]> {
    const gh = this.client(r);
    const items = await gh.paginate(gh.checks.listForRef, {
      ...this.split(r.repo),
      ref: sha,
      filter: 'latest',
      per_page: 100,
    });
    return items.map((x) => ({
      id: x.id,
      name: x.name,
      status: x.status,
      conclusion: x.conclusion ?? null,
      outputTitle: x.output?.title ?? null,
      outputSummary: x.output?.summary ?? null,
      detailsUrl: x.details_url ?? x.html_url ?? null,
      app: x.app ? { id: x.app.id, slug: x.app.slug ?? null } : null,
    }));
  }

  async listCheckAnnotations(r: RepoSettings, checkRunId: number): Promise<CiAnnotation[]> {
    const gh = this.client(r);
    const items = await gh.paginate(gh.checks.listAnnotations, {
      ...this.split(r.repo),
      check_run_id: checkRunId,
      per_page: 100,
    });
    return items.map((x) => ({
      path: x.path,
      startLine: x.start_line,
      level: x.annotation_level ?? 'notice',
      title: x.title ?? null,
      message: x.message ?? '',
    }));
  }

  async actionsJob(r: RepoSettings, jobId: number): Promise<CiJobStep[]> {
    const { data } = await this.client(r).actions.getJobForWorkflowRun({ ...this.split(r.repo), job_id: jobId });
    return (data.steps ?? []).map((s) => ({
      name: s.name,
      conclusion: s.conclusion ?? null,
      startedAt: s.started_at ?? null,
      completedAt: s.completed_at ?? null,
    }));
  }

  async actionsJobLog(r: RepoSettings, jobId: number): Promise<string | null> {
    try {
      const { data } = await this.client(r).actions.downloadJobLogsForWorkflowRun({
        ...this.split(r.repo),
        job_id: jobId,
      });
      return String(data);
    } catch (err) {
      // why: GitHub deletes old logs: it gives 404 or 410 for them.
      if (httpStatus(err) === 404 || httpStatus(err) === 410) return null;
      throw err;
    }
  }

  async combinedStatus(r: RepoSettings, sha: string): Promise<CiStatus[]> {
    const gh = this.client(r);
    // why: Octokit does not unwrap this answer, because it has a `url`, but its types tell that it does.
    // GitHub gives the state "pending" for a commit with no statuses.
    const items = await gh.paginate(
      gh.repos.getCombinedStatusForRef,
      { ...this.split(r.repo), ref: sha, per_page: 100 },
      (page) => (page.data as unknown as CombinedStatus).statuses,
    );
    return items.map((x) => ({
      context: x.context,
      state: x.state,
      description: x.description ?? null,
      targetUrl: x.target_url ?? null,
    }));
  }

  async probeCiRead(r: RepoRef): Promise<Probe<{ forbidden: CiPermission[] }>> {
    const gh = this.client(r);
    const where = this.split(r.repo);
    const reads: [CiPermission, () => Promise<unknown>][] = [
      ['checks', () => gh.checks.listForRef({ ...where, ref: 'HEAD', per_page: 1 })],
      ['statuses', () => gh.repos.getCombinedStatusForRef({ ...where, ref: 'HEAD', per_page: 1 })],
      ['actions', () => gh.actions.listWorkflowRunsForRepo({ ...where, per_page: 1 })],
    ];
    const forbidden: CiPermission[] = [];
    for (const [name, read] of reads) {
      const result = await this.probe(read);
      if (result.ok) continue;
      if (result.status !== 403) return result;
      forbidden.push(name);
    }
    return { ok: true, value: { forbidden } };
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
        bot: c.author?.__typename === 'Bot',
        body: c.body,
        reviewId: c.pullRequestReview?.databaseId ?? null,
      })),
    }));
  }

  async defaultBranchReader(
    r: RepoSettings,
  ): Promise<{ branch: string; sha: string; read: (path: string) => Promise<string | null> }> {
    const { data: repo } = await this.client(r).repos.get(this.split(r.repo));
    return this.branchReader(r, repo.default_branch);
  }

  async branchReader(
    r: RepoSettings,
    name: string,
  ): Promise<{ branch: string; sha: string; read: (path: string) => Promise<string | null> }> {
    const gh = this.client(r);
    const where = this.split(r.repo);
    const { data: branch } = await gh.repos.getBranch({ ...where, branch: name });
    const sha = branch.commit.sha;
    return {
      branch: name,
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

  async commentOnPullRequest(r: RepoSettings, number: number, body: string): Promise<void> {
    await this.client(r).issues.createComment({ ...this.split(r.repo), issue_number: number, body });
  }

  async replyToReviewComment(r: RepoSettings, number: number, commentId: number, body: string): Promise<void> {
    await this.client(r).pulls.createReplyForReviewComment({
      ...this.split(r.repo),
      pull_number: number,
      comment_id: commentId,
      body,
    });
  }

  async requestReviewers(r: RepoSettings, number: number, logins: string[]): Promise<void> {
    if (!logins.length) return;
    await this.client(r).pulls.requestReviewers({ ...this.split(r.repo), pull_number: number, reviewers: logins });
  }

  async uploadAttachment(r: RepoSettings, file: AttachmentUpload): Promise<string> {
    const gh = this.client(r);
    const request = { signal: file.signal };
    const { data: repository } = await gh.repos.get({ ...this.split(r.repo), request });
    const { data } = await gh.request(`POST ${ATTACHMENT_UPLOAD}`, {
      name: file.name,
      content_type: file.contentType,
      repository_id: repository.id,
      data: file.bytes,
      headers: { 'content-type': 'application/octet-stream' },
      request,
    });
    const url = (data as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || !ATTACHMENT_URL.test(url)) {
      throw new Error('GitHub answered the upload with no correct attachment address.');
    }
    return url;
  }

  async commitAsset(r: RepoSettings, asset: AssetCommit): Promise<string> {
    if (!asset.branch.endsWith(ASSETS_SUFFIX) || !SCREENSHOT_FILE.test(asset.path)) {
      throw new Error(`The factory writes only screenshots to its assets branch, not to ${asset.branch}.`);
    }
    const gh = this.client(r);
    const where = { ...this.split(r.repo), request: { signal: asset.signal } };
    const address = (commit: string) => `https://github.com/${r.repo}/blob/${commit}/${asset.path}?raw=true`;
    let blob: string | null = null;
    for (let attempt = 1; ; attempt++) {
      let head: { commit: string; tree: string } | null = null;
      try {
        const { data: ref } = await gh.git.getRef({ ...where, ref: `heads/${asset.branch}` });
        const { data: commit } = await gh.git.getCommit({ ...where, commit_sha: ref.object.sha });
        head = { commit: ref.object.sha, tree: commit.tree.sha };
      } catch (err) {
        if (httpStatus(err) !== 404) throw err;
      }
      if (head) {
        const { data: tree } = await gh.git.getTree({ ...where, tree_sha: head.tree });
        if (tree.truncated || tree.tree.some((f) => !SCREENSHOT_FILE.test(f.path ?? ''))) {
          throw new Error(`The branch ${asset.branch} has files that are not screenshots of the factory.`);
        }
        if (tree.tree.some((f) => f.path === asset.path)) return address(head.commit);
      }
      blob ??= (
        await gh.git.createBlob({ ...where, content: Buffer.from(asset.bytes).toString('base64'), encoding: 'base64' })
      ).data.sha;
      const { data: tree } = await gh.git.createTree({
        ...where,
        ...(head ? { base_tree: head.tree } : {}),
        tree: [{ path: asset.path, mode: '100644', type: 'blob', sha: blob }],
      });
      const { data: commit } = await gh.git.createCommit({
        ...where,
        message: 'AI Factory: add a screenshot',
        tree: tree.sha,
        parents: head ? [head.commit] : [],
      });
      try {
        if (head) await gh.git.updateRef({ ...where, ref: `heads/${asset.branch}`, sha: commit.sha, force: false });
        else await gh.git.createRef({ ...where, ref: `refs/heads/${asset.branch}`, sha: commit.sha });
        return address(commit.sha);
      } catch (err) {
        if (httpStatus(err) !== 422 || attempt >= ASSET_ATTEMPTS) throw err;
      }
    }
  }

  async upsertPullRequest(
    r: RepoSettings,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<{ number: number; url: string; created: boolean }> {
    const gh = this.client(r);
    const { owner, repo } = this.split(r.repo);
    const existing = await this.findOpenPullRequest(r, pr.head);
    if (existing) {
      await gh.pulls.update({ owner, repo, pull_number: existing.number, title: pr.title, body: pr.body });
      return { number: existing.number, url: existing.url, created: false };
    }
    const { data } = await gh.pulls.create({ owner, repo, ...pr });
    return { number: data.number, url: data.html_url, created: true };
  }

  async branchExists(r: RepoSettings, branch: string): Promise<boolean> {
    try {
      await this.client(r).repos.getBranch({ ...this.split(r.repo), branch });
      return true;
    } catch (err) {
      if (httpStatus(err) === 404) return false;
      throw err;
    }
  }

  async findOpenPullRequest(r: RepoSettings, head: string): Promise<{ number: number; url: string } | null> {
    const { owner, repo } = this.split(r.repo);
    const { data } = await this.client(r).pulls.list({
      owner,
      repo,
      state: 'open',
      head: `${owner}:${head}`,
      per_page: 1,
    });
    const pr = data[0];
    return pr ? { number: pr.number, url: pr.html_url } : null;
  }

  async resetBranch(r: RepoSettings, o: { branch: string; sha: string }): Promise<void> {
    refuseOtherBranch(o.branch);
    const gh = this.client(r);
    const where = this.split(r.repo);
    try {
      await gh.git.getRef({ ...where, ref: `heads/${o.branch}` });
    } catch (err) {
      if (httpStatus(err) !== 404) throw err;
      await gh.git.createRef({ ...where, ref: `refs/heads/${o.branch}`, sha: o.sha });
      return;
    }
    await gh.git.updateRef({ ...where, ref: `heads/${o.branch}`, sha: o.sha, force: true });
  }

  async commitFiles(
    r: RepoSettings,
    o: { branch: string; message: string; author: GitAuthor; files: CommitFile[] },
  ): Promise<string> {
    refuseOtherBranch(o.branch);
    const gh = this.client(r);
    const where = this.split(r.repo);
    const { data: ref } = await gh.git.getRef({ ...where, ref: `heads/${o.branch}` });
    const { data: parent } = await gh.git.getCommit({ ...where, commit_sha: ref.object.sha });
    const tree = await Promise.all(
      o.files.map(async (f) => {
        const { data: blob } = await gh.git.createBlob({ ...where, content: f.content, encoding: 'utf-8' });
        return {
          path: f.path,
          mode: f.executable ? ('100755' as const) : ('100644' as const),
          type: 'blob' as const,
          sha: blob.sha,
        };
      }),
    );
    const { data: newTree } = await gh.git.createTree({ ...where, base_tree: parent.tree.sha, tree });
    const { data: commit } = await gh.git.createCommit({
      ...where,
      message: o.message,
      tree: newTree.sha,
      parents: [parent.sha],
      author: o.author,
    });
    await gh.git.updateRef({ ...where, ref: `heads/${o.branch}`, sha: commit.sha });
    return commit.sha;
  }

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

  async createLabel(r: RepoSettings, name: string): Promise<{ created: boolean }> {
    try {
      await this.client(r).issues.createLabel({
        ...this.split(r.repo),
        name,
        color: '0e8a16',
        description: 'AI Factory: start a task',
      });
      return { created: true };
    } catch (err) {
      if (
        httpStatus(err) === 422 &&
        /already_exists/.test(JSON.stringify((err as { response?: { data?: unknown } }).response?.data))
      )
        return { created: false };
      throw err;
    }
  }

  listInstallationRepositories(auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<InstallationRepositories[]> {
    return this.tokens.installationRepositories(auth);
  }

  async deleteBranch(r: RepoSettings, branch: string, branchPrefix: string): Promise<void> {
    if (!isTaskBranch(branch, branchPrefix))
      throw new Error(`The factory deletes only its own branches, not ${branch}.`);
    try {
      await this.client(r).git.deleteRef({ ...this.split(r.repo), ref: `heads/${branch}` });
    } catch (err) {
      if (httpStatus(err) !== 404 && httpStatus(err) !== 422) throw err;
    }
  }

  missingEnv(auth: GitHubAuth): string | null {
    return this.tokens.missingEnv(auth);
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

  probeConfigFolder(r: RepoSettings) {
    return this.probe(async () => {
      const { data } = await this.client(r).repos.getContent({ ...this.split(r.repo), path: '.ai-factory' });
      const { read } = await this.defaultBranchReader(r);
      return { entries: Array.isArray(data) ? data.length : null, read };
    });
  }
}
