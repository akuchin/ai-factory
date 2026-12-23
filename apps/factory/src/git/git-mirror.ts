import type { RepoRef } from '../config/repo-settings';
import type { GitAuthor } from '../domain/task';

export type ShallowResult =
  | { kind: 'shallow'; tar: Uint8Array; root: string; commits: number }
  | { kind: 'full'; bundle: Uint8Array; reason: string };

export type SyncPlan = { base: string; tip: string } & (
  | { result: 'up_to_date' }
  | { result: 'unchecked' }
  | { result: 'merged'; sha: string }
  | { result: 'conflict'; files: string[] }
);

export type RemoteMerges =
  | { result: 'none' | 'moved' | 'merged' | 'foreign' }
  | { result: 'conflict'; files: string[] };

export type MirrorRepo = RepoRef;

interface CommitInput {
  baseRef: string;
  branch: string;
  message: string;
  author: GitAuthor;
}

export type SquashInput = CommitInput & { keepRef?: string };
export type SyncInput = CommitInput & { checkedTip?: string };
export type RemoteMergesInput = CommitInput & { remoteRef: string; pushed: string | null };
export type CommitFileInput = CommitInput & { path: string; content: string };
export type KeptParentInput = { baseRef: string; branch: string; keepRef: string };

export interface GitMirror {
  path(repo: string): string;
  fetch(r: MirrorRepo): Promise<{ defaultBranch: string; baseSha: string }>;
  fetchBranch(r: MirrorRepo, branch: string): Promise<string | null>;
  createBranch(repo: string, branch: string, startRef: string): Promise<string>;
  setBranch(repo: string, branch: string, sha: string): Promise<void>;
  squashCommit(repo: string, c: SquashInput): Promise<{ sha: string } | { conflict: string }>;
  planSync(repo: string, c: SyncInput): Promise<SyncPlan>;
  moveBranch(repo: string, branch: string, sha: string, oldTip: string): Promise<void>;
  takeRemoteMerges(repo: string, c: RemoteMergesInput): Promise<RemoteMerges>;
  keptParent(repo: string, c: KeptParentInput): Promise<string | null>;
  tip(repo: string, branch: string): Promise<string | null>;
  contains(repo: string, ancestorRef: string, branch: string): Promise<boolean>;
  bundle(repo: string, refs: string[]): Promise<Uint8Array>;
  shallowRepository(repo: string, refs: string[], extraCommits?: string[]): Promise<ShallowResult>;
  importBranch(repo: string, bundle: Uint8Array, branch: string): Promise<string>;
  log(repo: string, base: string, branch: string): Promise<{ sha: string; subject: string }[]>;
  commitFile(repo: string, c: CommitFileInput): Promise<string>;
  changedFiles(repo: string, baseRef: string, branch: string): Promise<string[]>;
  push(r: MirrorRepo, branch: string, lease?: string): Promise<string>;
  pushCommit(r: MirrorRepo, branch: string, sha: string, lease: string): Promise<void>;
}
