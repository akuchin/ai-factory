import { BOOTSTRAP_BRANCH } from '../domain/branches';
import type { CodeHost, CommitFile } from '../code-host/code-host';
import type { GitAuthor } from '../domain/task';
import type { RepoSettings } from '../config/repo-settings';
import { readTemplate } from '../templates';
import { readBootstrapFiles } from './templates';

const BOOTSTRAP_TITLE = 'Add .ai-factory/ for AI Factory';
const PIPELINE_PATH = '.ai-factory/pipeline.yaml';

export interface BootstrapPr {
  number: number;
  url: string;
}

export type BootstrapResult =
  | { kind: 'ok'; created: boolean; pr: BootstrapPr }
  | { kind: 'write_off' }
  | { kind: 'onboarding' }
  | { kind: 'exists' };

const BODY = readTemplate('bootstrap-pr.md').trimEnd();

export async function commitBootstrapFiles(
  codeHost: CodeHost,
  r: RepoSettings,
  o: { sha: string; author: GitAuthor; files: CommitFile[] },
): Promise<string> {
  await codeHost.resetBranch(r, { branch: BOOTSTRAP_BRANCH, sha: o.sha });
  return codeHost.commitFiles(r, {
    branch: BOOTSTRAP_BRANCH,
    message: BOOTSTRAP_TITLE,
    author: o.author,
    files: o.files,
  });
}

export async function openBootstrapPr(
  codeHost: CodeHost,
  r: RepoSettings,
  o: { base: string; body: string; draft: boolean },
): Promise<BootstrapPr> {
  const pr = await codeHost.upsertPullRequest(r, {
    head: BOOTSTRAP_BRANCH,
    base: o.base,
    title: BOOTSTRAP_TITLE,
    body: o.body,
    draft: o.draft,
  });
  return { number: pr.number, url: pr.url };
}

export class RepositoryBootstrap {
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly codeHost: CodeHost) {}

  openPullRequest(
    r: RepoSettings,
    author: GitAuthor,
    onboardingRuns: () => Promise<boolean> = async () => false,
  ): Promise<BootstrapResult> {
    return this.serial(r.repo, async () =>
      (await onboardingRuns()) ? { kind: 'onboarding' as const } : this.open(r, author),
    );
  }

  openPullRequestOf(r: RepoSettings): Promise<BootstrapPr | null> {
    return this.codeHost.findOpenPullRequest(r, BOOTSTRAP_BRANCH);
  }

  serial<T>(repo: string, job: () => Promise<T>): Promise<T> {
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
    await commitBootstrapFiles(this.codeHost, r, { sha: base.sha, author, files });
    const pr = await openBootstrapPr(this.codeHost, r, { base: base.branch, body: BODY, draft: false });
    return { kind: 'ok', created: true, pr };
  }
}
