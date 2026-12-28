import type pg from 'pg';

export class ScreenshotRepository {
  constructor(private readonly pool: pg.Pool) {}

  async url(repo: string, sha256: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ url: string }>(
      'select url from screenshot_uploads where repo = $1 and sha256 = $2',
      [repo, sha256],
    );
    return rows[0]?.url ?? null;
  }

  async save(repo: string, sha256: string, url: string): Promise<void> {
    await this.pool.query(
      'insert into screenshot_uploads (repo, sha256, url) values ($1, $2, $3) on conflict do nothing',
      [repo, sha256, url],
    );
  }

  async expiredTasks(taskIds: number[], endedBefore: Date): Promise<number[]> {
    const { rows } = await this.pool.query<{ id: number }>(
      `select t.id from tasks t join tasks root on root.id = coalesce(t.epic_id, t.id)
       where t.id = any($1) and root.finished_at < $2`,
      [taskIds, endedBefore],
    );
    return rows.map((r) => Number(r.id));
  }
}
