import type { CodeHost, CommitFile } from '../../src/code-host/code-host';
import type { GitAuthor } from '../../src/domain/task';
import type { RepoSettings } from '../../src/config/repo-settings';

export interface MemoryCommit {
  sha: string;
  parent: string;
  message: string;
  author: GitAuthor;
  files: CommitFile[];
}

export interface MemoryPr {
  number: number;
  url: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  open: boolean;
}

export class MemoryCodeHost {
  readonly branches = new Map<string, string>();
  readonly commits = new Map<string, MemoryCommit>();
  readonly prs: MemoryPr[] = [];
  readonly defaultBranchFiles = new Map<string, string>();
  writeCalls = 0;
  write: boolean;
  readonly tip = 'a'.repeat(40);

  constructor(write = true) {
    this.write = write;
    this.branches.set('main', this.tip);
  }

  repositoryUrl(repo: string): string {
    return `https://code.test/${repo}`;
  }

  withWrite(write: boolean): CodeHost {
    const view = Object.create(this) as MemoryCodeHost;
    view.write = write;
    return view as unknown as CodeHost;
  }

  async defaultBranchReader(_r: RepoSettings) {
    return {
      branch: 'main',
      sha: this.tip,
      read: async (path: string) => this.defaultBranchFiles.get(path) ?? null,
    };
  }

  async branchReader(_r: RepoSettings, branch: string) {
    const sha = this.branches.get(branch);
    if (!sha) throw new Error(`No branch ${branch}.`);
    const files = this.commits.get(sha)?.files ?? [];
    return {
      branch,
      sha,
      read: async (path: string) =>
        files.find((f) => f.path === path)?.content ?? this.defaultBranchFiles.get(path) ?? null,
    };
  }

  async findOpenPullRequest(_r: RepoSettings, head: string) {
    const pr = this.prs.find((p) => p.open && p.head === head);
    return pr ? { number: pr.number, url: pr.url } : null;
  }

  async resetBranch(_r: RepoSettings, o: { branch: string; sha: string }) {
    this.writeCalls++;
    this.branches.set(o.branch, o.sha);
  }

  async commitFiles(_r: RepoSettings, o: { branch: string; message: string; author: GitAuthor; files: CommitFile[] }) {
    this.writeCalls++;
    await Promise.resolve();
    const parent = this.branches.get(o.branch);
    if (!parent) throw new Error(`No branch ${o.branch}.`);
    const sha = (this.commits.size + 1).toString(16).padStart(40, 'c');
    this.commits.set(sha, { sha, parent, message: o.message, author: o.author, files: o.files });
    this.branches.set(o.branch, sha);
    return sha;
  }

  async upsertPullRequest(
    _r: RepoSettings,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ) {
    this.writeCalls++;
    await Promise.resolve();
    const existing = this.prs.find((p) => p.open && p.head === pr.head);
    if (existing) {
      Object.assign(existing, { title: pr.title, body: pr.body });
      return { number: existing.number, url: existing.url, created: false };
    }
    const number = this.prs.length + 1;
    const url = `https://github.test/org/a/pull/${number}`;
    this.prs.push({ ...pr, number, url, open: true });
    return { number, url, created: true };
  }
}
