export interface BranchRecord {
  sha: string;
  bundleSha256: string | null;
}

export interface BranchRecords {
  get(repo: string, branch: string): Promise<BranchRecord | null>;
  set(repo: string, branch: string, record: BranchRecord): Promise<void>;
  headSha(repo: string, branch: string): Promise<string | null>;
}

export class BranchRestoreError extends Error {
  constructor(
    readonly repo: string,
    readonly branch: string,
    readonly sha: string,
    reason: string,
  ) {
    super(`Cannot restore the branch ${branch} of ${repo} at ${sha}: ${reason}.`);
    this.name = 'BranchRestoreError';
  }
}
