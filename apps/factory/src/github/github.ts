import { Octokit } from '@octokit/rest';
import type { RepoCheck } from '@ai-factory/shared';
import type { IssueSnapshot } from '../agent/types';
import type { IssueRef } from '../db/store';
import { errorMessage } from '../util';

export interface RepoSettings {
  repo: string;
  tokenEnv: string;
  label: string;
}

/**
 * Read-only access to GitHub. In stage 1 the factory sends only GET requests:
 * no comments, labels, branches, or PRs.
 */
export class GitHubReader {
  private readonly clients = new Map<string, { token: string; octokit: Octokit }>();

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  private client(r: RepoSettings): Octokit {
    const token = this.env[r.tokenEnv];
    if (!token) throw new Error(`The environment variable ${r.tokenEnv} is not set.`);
    const cached = this.clients.get(r.repo);
    if (cached && cached.token === token) return cached.octokit;
    const octokit = new Octokit({ auth: token, userAgent: 'ai-factory',
      request: { timeout: 20000 },
      // A 404 is a normal answer for the checks. Do not write each request to the log.
      log: { debug: () => {}, info: () => {}, warn: console.warn, error: console.error },
    });
    // Guard: stage 1 is read-only.
    octokit.hook.before('request', (options) => {
      if (options.method !== 'GET' && options.method !== 'HEAD') {
        throw new Error(`Stage 1 is read-only. The factory refused ${options.method} ${options.url}.`);
      }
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
    return items
      .filter((i) => !i.pull_request)
      .map((i) => ({ number: i.number, title: i.title, url: i.html_url }));
  }

  async issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot> {
    const gh = this.client(r);
    const { data: issue } = await gh.issues.get({ ...this.split(r.repo), issue_number: number });
    const comments = await gh.paginate(gh.issues.listComments, { ...this.split(r.repo), issue_number: number, per_page: 100 });
    return {
      repo: r.repo,
      number,
      title: issue.title,
      body: issue.body ?? '',
      url: issue.html_url,
      comments: comments.map((c) => ({ author: c.user?.login ?? 'unknown', body: c.body ?? '', createdAt: c.created_at })),
      readAt: new Date().toISOString(),
    };
  }

  /** The four checks of the "Repositories" page. */
  async check(r: RepoSettings): Promise<RepoCheck[]> {
    const checks: RepoCheck[] = [
      { id: 'token_valid', title: 'The token is valid', status: 'unknown', detail: '' },
      { id: 'token_access', title: 'The token has access to the repository', status: 'unknown', detail: '' },
      { id: 'label_exists', title: `The label "${r.label}" exists`, status: 'unknown', detail: '' },
      { id: 'config_folder', title: 'The .ai-factory/ folder exists', status: 'unknown', detail: '' },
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
    } catch (err) {
      access.status = 'fail';
      access.detail = httpStatus(err) === 404 ? 'The repository is not found or the token has no access.' : errorMessage(err);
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
    } catch (err) {
      if (httpStatus(err) === 404) {
        folder.status = 'note';
        folder.detail = 'Not found. The repository uses the default pipeline.';
      } else {
        folder.status = 'fail';
        folder.detail = errorMessage(err);
      }
    }
    return checks;
  }
}

function httpStatus(err: unknown): number | undefined {
  return typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : undefined;
}
