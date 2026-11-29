import { BOOTSTRAP_BRANCH } from '../domain/branches';
import type { CodeHost, GitAuthor } from '../github/code-host';
import type { RepoSettings } from '../github/github';
import { readBootstrapFiles } from './templates';

export const BOOTSTRAP_TITLE = 'Add .ai-factory/ for AI Factory';
const PIPELINE_PATH = '.ai-factory/pipeline.yaml';

export interface BootstrapPr {
  number: number;
  url: string;
}

export type BootstrapResult =
  | { kind: 'ok'; created: boolean; pr: BootstrapPr }
  | { kind: 'write_off' }
  | { kind: 'exists' };

const BODY = `This PR adds a start version of \`.ai-factory/\` for AI Factory. The factory does not merge it.

Before you merge:

- Complete \`.ai-factory/check.sh\`: add the build, the lint, and the tests. The template fails until you do.
- Examine each value of \`.ai-factory/pipeline.yaml\`.
- Add \`prepare\` to \`pipeline.yaml\` if the project needs a preparation of the workspace (for example to install the dependencies).

The repository check of the factory stays red until you merge this PR: a task reads \`.ai-factory/\` only from the default branch.`;

export class RepositoryBootstrap {
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly codeHost: CodeHost) {}

  openPullRequest(r: RepoSettings, author: GitAuthor): Promise<BootstrapResult> {
    return this.serial(r.repo, () => this.open(r, author));
  }

  openPullRequestOf(r: RepoSettings): Promise<BootstrapPr | null> {
    return this.codeHost.findOpenPullRequest(r, BOOTSTRAP_BRANCH);
  }

  private serial<T>(repo: string, job: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(repo) ?? Promise.resolve()).then(job, job);
    const tail = run.catch(() => undefined);
    this.chains.set(repo, tail);
    void tail.then(() => {
      if (this.chains.get(repo) === tail) this.chains.delete(repo);
    });
    return run;
  }

  private async open(r: RepoSettings, author: GitAuthor): Promise<BootstrapResult> {
    if (!this.codeHost.write) return { kind: 'write_off' };
    const open = await this.codeHost.findOpenPullRequest(r, BOOTSTRAP_BRANCH);
    if (open) return { kind: 'ok', created: false, pr: open };
    const base = await this.codeHost.defaultBranchReader(r);
    if ((await base.read(PIPELINE_PATH)) !== null) return { kind: 'exists' };
    const files = await readBootstrapFiles();
    await this.codeHost.resetBranch(r, { branch: BOOTSTRAP_BRANCH, sha: base.sha });
    await this.codeHost.commitFiles(r, {
      branch: BOOTSTRAP_BRANCH,
      message: BOOTSTRAP_TITLE,
      author,
      files,
    });
    const pr = await this.codeHost.upsertPullRequest(r, {
      head: BOOTSTRAP_BRANCH,
      base: base.branch,
      title: BOOTSTRAP_TITLE,
      body: BODY,
      draft: false,
    });
    return { kind: 'ok', created: true, pr: { number: pr.number, url: pr.url } };
  }
}
