import type pg from 'pg';
import type { BranchRecord, BranchRecords } from '../git/branch-records';

export interface StartBranch {
  taskId: number;
  repo: string;
  branch: string;
  headSha: string | null;
}

export class SavedBranchRepository implements BranchRecords {
  constructor(private readonly pool: pg.Pool) {}

  async get(repo: string, branch: string): Promise<BranchRecord | null> {
    const { rows } = await this.pool.query<{ sha: string; bundle_sha256: string | null }>(
      'select sha, bundle_sha256 from saved_branches where repo = $1 and branch = $2',
      [repo, branch],
    );
    return rows[0] ? { sha: rows[0].sha, bundleSha256: rows[0].bundle_sha256 } : null;
  }

  async set(repo: string, branch: string, record: BranchRecord): Promise<void> {
    await this.pool.query(
      `insert into saved_branches (repo, branch, sha, bundle_sha256) values ($1, $2, $3, $4)
       on conflict (repo, branch) do update set sha = $3, bundle_sha256 = $4, updated_at = now()`,
      [repo, branch, record.sha, record.bundleSha256],
    );
  }

  async headSha(repo: string, branch: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ head_sha: string }>(
      `select head_sha from tasks where repo = $1 and branch = $2 and head_sha is not null
       union all
       select head_sha from task_repos where repo = $1 and branch = $2
       limit 1`,
      [repo, branch],
    );
    return rows[0]?.head_sha ?? null;
  }

  async bundles(): Promise<{ repo: string; branch: string; sha: string; bundleSha256: string }[]> {
    const { rows } = await this.pool.query<{ repo: string; branch: string; sha: string; bundle_sha256: string }>(
      'select repo, branch, sha, bundle_sha256 from saved_branches where bundle_sha256 is not null order by repo, branch',
    );
    return rows.map((r) => ({ repo: r.repo, branch: r.branch, sha: r.sha, bundleSha256: r.bundle_sha256 }));
  }

  async unsavedOfOpenTasks(): Promise<StartBranch[]> {
    const { rows } = await this.pool.query<{
      task_id: string | number;
      repo: string;
      branch: string;
      head_sha: string | null;
    }>(
      `with live as (
         select t.id, t.repo, t.branch, t.head_sha from tasks t left join tasks e on e.id = t.epic_id
         where t.state not in ('merged', 'cancelled')
            or (t.state = 'cancelled' and t.kind = 'story' and e.state not in ('merged', 'cancelled'))
       ), branches as (
         select id as task_id, repo, branch, head_sha from live where branch is not null
         union all
         select l.id, r.repo, r.branch, r.head_sha from live l join task_repos r on r.task_id = l.id
       )
       select b.* from branches b
       where not exists (select 1 from saved_branches s where s.repo = b.repo and s.branch = b.branch)
       order by b.task_id, b.repo`,
    );
    return rows.map((r) => ({ taskId: Number(r.task_id), repo: r.repo, branch: r.branch, headSha: r.head_sha }));
  }
}
