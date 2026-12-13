import type pg from 'pg';

export class TaskNotificationRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claimReason(taskId: number, reason: string | null): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `insert into task_notifications (task_id, reason, updated_at) values ($1, $2, now())
       on conflict (task_id) do update set reason = excluded.reason, updated_at = now()
         where task_notifications.reason is distinct from excluded.reason
       returning task_id`,
      [taskId, reason],
    );
    return (rowCount ?? 0) > 0;
  }

  async tasksWithReason(): Promise<number[]> {
    const { rows } = await this.pool.query<{ task_id: string | number }>(
      'select task_id from task_notifications where reason is not null',
    );
    return rows.map((r) => Number(r.task_id));
  }

  async hasRecords(): Promise<boolean> {
    const { rows } = await this.pool.query('select 1 from task_notifications limit 1');
    return rows.length > 0;
  }
}
