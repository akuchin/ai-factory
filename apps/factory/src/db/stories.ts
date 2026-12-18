import type pg from 'pg';
import type { EpicStory, StateLogEntryDto, TaskState } from '@ai-factory/shared';
import type { Task } from '../domain/task';
import { TASK_SELECT, type TaskRow, toTask } from './tasks';
import { firstRow, transaction } from './sql';
import type { Changes } from './changes';

export class StoryRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async upsertStories(
    epicId: number,
    stories: EpicStory[],
    o: { baseBranch: string; workflowId: (key: string) => string },
  ): Promise<{ key: string; taskId: number; workflowId: string }[]> {
    const out = await transaction(this.pool, async (client) => {
      const { rows: epicRows } = await client.query<{
        repo: string;
        tracker: string;
        issue_key: string;
        issue_number: number | null;
        issue_url: string;
      }>('select repo, tracker, issue_key, issue_number, issue_url from tasks where id = $1', [epicId]);
      const epic = firstRow(epicRows, 'Read of the epic');
      const result: { key: string; taskId: number; workflowId: string }[] = [];
      for (const s of stories) {
        const { rows } = await client.query<{ id: number; workflow_id: string }>(
          `insert into tasks (repo, tracker, issue_key, issue_number, title, issue_url, workflow_id, state, kind, epic_id, story_key,
             story, base_branch, workflow_started, label_present, github_write, git_author, commit_message, branch_prefix, target_branch)
           select $1::text, $10::text, $11::text, $2::int, $3::text, $4::text, $5::text, 'queued', 'story', $6::int, $7::text, $8::jsonb, $9::text, true, true, e.github_write, e.git_author, e.commit_message, e.branch_prefix, e.target_branch
           from tasks e where e.id = $6
           on conflict (repo, tracker, issue_key, story_key) do update
             set title = excluded.title, story = excluded.story, updated_at = now()
             where tasks.epic_id = excluded.epic_id
               and not exists (select 1 from runs r where r.task_id = tasks.id)
           returning id, workflow_id`,
          [
            epic.repo,
            epic.issue_number,
            s.title,
            epic.issue_url,
            o.workflowId(s.key),
            epicId,
            s.key,
            JSON.stringify(s),
            o.baseBranch,
            epic.tracker,
            epic.issue_key,
          ],
        );
        let row = rows[0];
        if (!row) {
          const found = await client.query<{ id: number; workflow_id: string }>(
            `select id, workflow_id from tasks
             where repo = $1 and tracker = $2 and issue_key = $3 and story_key = $4 and epic_id = $5`,
            [epic.repo, epic.tracker, epic.issue_key, s.key, epicId],
          );
          row = firstRow(found.rows, `Read of the story ${s.key}`);
        }
        result.push({ key: s.key, taskId: row.id, workflowId: row.workflow_id });
      }
      return result;
    });
    await this.changes.notify('tasks');
    return out;
  }

  async listStories(epicId: number): Promise<Task[]> {
    const { rows } = await this.pool.query<TaskRow>(`${TASK_SELECT} where t.epic_id = $1 order by t.id`, [epicId]);
    return rows.map(toTask);
  }

  async stateLog(taskIds: number[]): Promise<Map<number, StateLogEntryDto[]>> {
    const { rows } = await this.pool.query<{ task_id: number; state: TaskState; at: Date }>(
      'select task_id, state, at from task_state_log where task_id = any($1) order by task_id, id',
      [taskIds],
    );
    const log = new Map<number, StateLogEntryDto[]>();
    for (const r of rows)
      log.set(r.task_id, [...(log.get(r.task_id) ?? []), { state: r.state, at: r.at.toISOString() }]);
    return log;
  }

  async setStorySkipped(taskId: number, skipped: boolean): Promise<void> {
    await this.pool.query('update tasks set story_skipped = $2, updated_at = now() where id = $1', [taskId, skipped]);
    await this.changes.notify('tasks');
  }

  async removeStory(taskId: number): Promise<void> {
    await this.pool.query(
      `delete from tasks where id = $1 and kind = 'story' and not exists (select 1 from runs r where r.task_id = $1)`,
      [taskId],
    );
    await this.changes.notify('tasks');
  }

  async setMergedSha(taskId: number, sha: string): Promise<void> {
    await this.pool.query('update tasks set merged_sha = $2, updated_at = now() where id = $1', [taskId, sha]);
    await this.changes.notify('tasks');
  }

  async makeEpic(taskId: number): Promise<void> {
    await this.pool.query(`update tasks set kind = 'epic', updated_at = now() where id = $1 and kind = 'task'`, [
      taskId,
    ]);
    await this.changes.notify('tasks');
  }

  async setBaseBranch(taskId: number, branch: string): Promise<void> {
    await this.pool.query('update tasks set base_branch = $2, updated_at = now() where id = $1', [taskId, branch]);
    await this.changes.notify('tasks');
  }
}
