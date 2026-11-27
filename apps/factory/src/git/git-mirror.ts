import type { MirrorRepo, SyncResult } from './mirror';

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
  syncWithBase(
    repo: string,
    c: {
      baseRef: string;
      branch: string;
      message: string;
      author: { name: string; email: string };
      dryRun?: boolean;
      checkedMerges?: readonly string[];
    },
  ): Promise<SyncResult>;
  keptParent(repo: string, c: { baseRef: string; branch: string; keepRef: string }): Promise<string | null>;
  tip(repo: string, branch: string): Promise<string | null>;
  bundle(repo: string, refs: string[]): Promise<Uint8Array>;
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
}
