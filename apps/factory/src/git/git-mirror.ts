import type { MirrorRepo, RemoteMerges, ShallowResult, SyncPlan } from './mirror';

export interface GitMirror {
  path(repo: string): string;
  fetch(r: MirrorRepo): Promise<{ defaultBranch: string; baseSha: string }>;
  fetchBranch(r: MirrorRepo, branch: string): Promise<string | null>;
  createBranch(repo: string, branch: string, startRef: string): Promise<string>;
  setBranch(repo: string, branch: string, sha: string): Promise<void>;
  squashCommit(
    repo: string,
    c: {
      baseRef: string;
      branch: string;
      message: string;
      author: { name: string; email: string };
      keepRef?: string;
    },
  ): Promise<{ sha: string } | { conflict: string }>;
  planSync(
    repo: string,
    c: {
      baseRef: string;
      branch: string;
      message: string;
      author: { name: string; email: string };
      checkedTip?: string;
    },
  ): Promise<SyncPlan>;
  moveBranch(repo: string, branch: string, sha: string, oldTip: string): Promise<void>;
  takeRemoteMerges(
    repo: string,
    c: {
      branch: string;
      remoteRef: string;
      pushed: string | null;
      baseRef: string;
      message: string;
      author: { name: string; email: string };
    },
  ): Promise<RemoteMerges>;
  keptParent(repo: string, c: { baseRef: string; branch: string; keepRef: string }): Promise<string | null>;
  tip(repo: string, branch: string): Promise<string | null>;
  contains(repo: string, ancestorRef: string, branch: string): Promise<boolean>;
  bundle(repo: string, refs: string[]): Promise<Uint8Array>;
  shallowRepository(repo: string, refs: string[], extraCommits?: string[]): Promise<ShallowResult>;
  importBranch(repo: string, bundle: Uint8Array, branch: string): Promise<string>;
  log(repo: string, base: string, branch: string): Promise<{ sha: string; subject: string }[]>;
  commitFile(
    repo: string,
    c: {
      branch: string;
      baseRef: string;
      path: string;
      content: string;
      message: string;
      author: { name: string; email: string };
    },
  ): Promise<string>;
  changedFiles(repo: string, baseRef: string, branch: string): Promise<string[]>;
  remoteSha(r: MirrorRepo, branch: string): Promise<string | null>;
  push(r: MirrorRepo, branch: string, lease?: string): Promise<string>;
  pushCommit(r: MirrorRepo, branch: string, sha: string, lease: string): Promise<void>;
}
