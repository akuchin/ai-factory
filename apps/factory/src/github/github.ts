import { Octokit } from '@octokit/rest';
import { type RepoCheck, TASK_STATE_INFO } from '@ai-factory/shared';
import type { IssueSnapshot } from '../agent/types';
import type { IssueRef } from '../db/store';
import { errorMessage } from '../util';

export interface RepoSettings {
  repo: string;
  tokenEnv: string;
  label: string;
}

/** The status labels of the factory. The label "factory" that starts a task is not in this list. */
export const STATUS_LABELS = [...new Set(Object.values(TASK_STATE_INFO).map((s) => s.label))];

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
]);

/** The time limit of one GitHub API request. */
export const GITHUB_REQUEST_TIMEOUT_MS = 30_000;

/** fetch with a time limit. It keeps the signal of the caller, if there is one. */
export function fetchWithTimeout(
  url: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = GITHUB_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(url, { ...init, signal }).catch((err: unknown) => {
    if (timeout.aborted) throw new Error(`The GitHub request took more than ${timeoutMs} ms: ${String(url)}`);
    throw err;
  });
}

/**
 * Access to GitHub. With write=false the factory sends only GET requests, as in stage 1.
 * With write=true it can also send the requests in ALLOWED_WRITES and no others.
 */
export class GitHubClient {
  private readonly clients = new Map<string, { token: string; octokit: Octokit }>();

  constructor(
    readonly write: boolean,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private client(r: RepoSettings): Octokit {
    const token = this.env[r.tokenEnv];
    if (!token) throw new Error(`The environment variable ${r.tokenEnv} is not set.`);
    const cached = this.clients.get(r.repo);
    if (cached && cached.token === token) return cached.octokit;
    const octokit = new Octokit({
      auth: token,
      userAgent: 'ai-factory',
      // @octokit/request 10 uses fetch and ignores "timeout". Without a limit, a lost connection hangs the poller for
      // hours.
      request: { fetch: fetchWithTimeout },
      // A 404 is a normal answer for the checks. Do not write each request to the log.
      log: { debug: () => {}, info: () => {}, warn: console.warn, error: console.error },
    });
    // Guard: only GET, and the allowed write requests when writes are on.
    octokit.hook.before('request', (options) => {
      if (options.method === 'GET' || options.method === 'HEAD') return;
      const route = `${options.method} ${options.url}`;
      if (!this.write) throw new Error(`GitHub writes are off (github.write: false). The factory refused ${route}.`);
      if (!ALLOWED_WRITES.has(route)) throw new Error(`The factory does not send this request: ${route}.`);
    });
    this.clients.set(r.repo, { token, octokit });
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

  /**
   * The time when a person added the label of the repository to the issue.
   * It is the last "labeled" event at or before the given time. null if GitHub has no such event.
   */
  async labeledAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null> {
    const gh = this.client(r);
    const events = await gh.paginate(gh.issues.listEvents, {
      ...this.split(r.repo),
      issue_number: number,
      per_page: 100,
    });
    return lastLabeledAt(events, r.label, notAfter);
  }

  /** The end of a PR: the merge time, or the close time of a PR with no merge. Both are null for an open PR. */
  async pullRequestEnd(r: RepoSettings, number: number): Promise<{ mergedAt: Date | null; closedAt: Date | null }> {
    const { data } = await this.client(r).pulls.get({ ...this.split(r.repo), pull_number: number });
    return {
      mergedAt: data.merged_at ? new Date(data.merged_at) : null,
      closedAt: data.closed_at ? new Date(data.closed_at) : null,
    };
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
   * Gives a reader of files of the default branch at one commit. All files then come from the same commit.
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

  /** Sets one status label on the issue and removes the other status labels of the factory. */
  async setStatusLabel(r: RepoSettings, issueNumber: number, label: string): Promise<void> {
    const gh = this.client(r);
    const where = { ...this.split(r.repo), issue_number: issueNumber };
    const { data: current } = await gh.issues.get(where);
    const names = current.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? '')));
    for (const old of names.filter((n) => n !== label && STATUS_LABELS.includes(n))) {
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
    const color = name === 'factory-failed' ? 'd73a4a' : name === 'factory-pr-ready' ? '0e8a16' : 'c5def5';
    await this.client(r)
      .issues.createLabel({ ...this.split(r.repo), name, color, description: 'Status of the AI Factory task' })
      .catch((err) => {
        if (httpStatus(err) !== 422) throw err;
      });
  }

  async comment(r: RepoSettings, issueNumber: number, body: string): Promise<void> {
    await this.client(r).issues.createComment({ ...this.split(r.repo), issue_number: issueNumber, body });
  }

  /** Opens a PR for the branch, or updates the description of the open PR of the branch. */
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

  /**
   * The four checks of the "Repositories" page.
   * validatePipeline gets the text of pipeline.yaml and the reader, and returns an error text or null.
   */
  async check(
    r: RepoSettings,
    validatePipeline?: (text: string, read: (path: string) => Promise<string | null>) => Promise<string | null>,
    withRepos: { repo: string; tokenEnv: string }[] = [],
  ): Promise<RepoCheck[]> {
    const checks: RepoCheck[] = [
      { id: 'token_valid', title: 'The token is valid', status: 'unknown', detail: '' },
      { id: 'token_access', title: 'The token has access to the repository', status: 'unknown', detail: '' },
      { id: 'label_exists', title: `The label "${r.label}" exists`, status: 'unknown', detail: '' },
      { id: 'config_folder', title: 'The .ai-factory/ folder and pipeline.yaml', status: 'unknown', detail: '' },
    ];
    const [valid, access, label, folder] = checks as [RepoCheck, RepoCheck, RepoCheck, RepoCheck];

    if (!this.env[r.tokenEnv]) {
      valid.status = 'fail';
      valid.detail = `The environment variable ${r.tokenEnv} is not set.`;
      return checks;
    }
    const gh = this.client(r);
    const { owner, repo } = this.split(r.repo);

    try {
      const res = await gh.users.getAuthenticated();
      valid.status = 'ok';
      valid.detail = `Token of ${res.data.login}.`;
    } catch (err) {
      const status = httpStatus(err);
      if (status === 401) {
        valid.status = 'fail';
        valid.detail = 'GitHub refused the token (401).';
        return checks;
      }
      // Some tokens cannot read /user. The next check shows if the token works.
      valid.status = status === 403 ? 'ok' : 'fail';
      valid.detail = status === 403 ? 'The token works, but it cannot read the user.' : errorMessage(err);
    }

    try {
      const { data } = await gh.repos.get({ owner, repo });
      await gh.issues.listForRepo({ owner, repo, per_page: 1 });
      access.status = 'ok';
      access.detail = `Access to ${data.full_name} (${data.private ? 'private' : 'public'}). Issues can be read.`;
      const prs = await this.prAccessProblem(gh, r.repo);
      if (prs) {
        access.status = 'fail';
        access.detail += ` ${prs}`;
      }
    } catch (err) {
      access.status = 'fail';
      access.detail =
        httpStatus(err) === 404 ? 'The repository is not found or the token has no access.' : errorMessage(err);
      return checks;
    }

    try {
      await gh.issues.getLabel({ owner, repo, name: r.label });
      label.status = 'ok';
      label.detail = 'Found.';
    } catch (err) {
      label.status = 'fail';
      label.detail = httpStatus(err) === 404 ? `Create the label "${r.label}" in the repository.` : errorMessage(err);
    }

    try {
      const { data } = await gh.repos.getContent({ owner, repo, path: '.ai-factory' });
      folder.status = 'ok';
      folder.detail = Array.isArray(data) ? `${data.length} entries on the default branch.` : 'Found.';
      const reader = await this.defaultBranchReader(r);
      const text = await reader.read('.ai-factory/pipeline.yaml');
      if (text === null) {
        folder.status = 'note';
        folder.detail += ' No pipeline.yaml: the repository uses the default pipeline.';
      } else if (validatePipeline) {
        const error = await validatePipeline(text, reader.read);
        if (error) {
          folder.status = 'fail';
          folder.detail = error;
        } else {
          folder.detail += ' pipeline.yaml is correct.';
        }
      }
    } catch (err) {
      if (httpStatus(err) === 404) {
        folder.status = 'note';
        folder.detail = 'Not found. The repository uses the default pipeline.';
      } else {
        folder.status = 'fail';
        folder.detail = errorMessage(err);
      }
    }
    if (withRepos.length) checks.push(await this.checkWith(withRepos, r.label));
    return checks;
  }

  /**
   * With GitHub writes on, the PR step needs the permission "Pull requests" of the token.
   * A read of the PR list is the only check without a write. Returns the problem, or null.
   */
  private async prAccessProblem(gh: Octokit, fullName: string): Promise<string | null> {
    if (!this.write) return null;
    try {
      await gh.pulls.list({ ...this.split(fullName), state: 'open', per_page: 1 });
      return null;
    } catch (err) {
      return httpStatus(err) === 403
        ? 'The token cannot read pull requests. Give it the permission "Pull requests: Read and write".'
        : `Cannot read pull requests: ${errorMessage(err)}`;
    }
  }

  /** The tokens of the "with" repositories can read and push each repository, and can open PRs. */
  private async checkWith(withRepos: { repo: string; tokenEnv: string }[], label: string): Promise<RepoCheck> {
    const check: RepoCheck = {
      id: 'with_access',
      title: 'The tokens have access to the "with" repositories',
      status: 'ok',
      detail: '',
    };
    const lines: string[] = [];
    for (const w of withRepos) {
      if (!this.env[w.tokenEnv]) {
        check.status = 'fail';
        lines.push(`${w.repo}: the environment variable ${w.tokenEnv} is not set.`);
        continue;
      }
      try {
        const gh = this.client({ ...w, label });
        const { data } = await gh.repos.get(this.split(w.repo));
        const push = data.permissions?.push;
        if (this.write && push === false) check.status = 'fail';
        const prs = await this.prAccessProblem(gh, w.repo);
        if (prs) check.status = 'fail';
        lines.push(`${w.repo}: ${push === false ? 'read only' : 'access'}.${prs ? ` ${prs}` : ''}`);
      } catch (err) {
        check.status = 'fail';
        lines.push(
          `${w.repo}: ${httpStatus(err) === 404 ? 'not found, or the token has no access' : errorMessage(err)}.`,
        );
      }
    }
    check.detail = lines.join(' ');
    return check;
  }
}

/** The last "labeled" event of the label at or before notAfter. Exported for the tests. */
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

function httpStatus(err: unknown): number | undefined {
  return typeof err === 'object' && err !== null && 'status' in err
    ? Number((err as { status: unknown }).status)
    : undefined;
}
