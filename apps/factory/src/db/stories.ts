import type pg from 'pg';
import type { EpicStory } from '@ai-factory/shared';
import type { Task } from '../domain/task';
import { TASK_SELECT, type TaskRow, toTask } from './tasks';
import { firstRow, transaction } from './sql';
import type { Changes } from './changes';

export class StoryRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  /**
   * It creates the missing stories and updates the stories that did not start. A story that started keeps its text:
   * its spec is from that text. The workflow of a new story starts from the epic, not from the poller.
   */
  async upsertStories(
    epicId: number,
    stories: EpicStory[],
    o: { baseBranch: string; workflowId: (key: string) => string },
  ): Promise<{ key: string; taskId: number; workflowId: string }[]> {
    const out = await transaction(this.pool, async (client) => {
      const { rows: epicRows } = await client.query<{ repo: string; issue_number: number; issue_url: string }>(
        'select repo, issue_number, issue_url from tasks where id = $1',
        [epicId],
      );
      const epic = firstRow(epicRows, 'Read of the epic');
      const result: { key: string; taskId: number; workflowId: string }[] = [];
      for (const s of stories) {
        const { rows } = await client.query<{ id: number; workflow_id: string }>(
          `insert into tasks (repo, issue_number, title, issue_url, workflow_id, state, kind, epic_id, story_key,
             story, base_branch, workflow_started, label_present, github_write, git_author)
           select $1::text, $2::int, $3::text, $4::text, $5::text, 'queued', 'story', $6::int, $7::text, $8::jsonb, $9::text, true, true, e.github_write, e.git_author
           from tasks e where e.id = $6
           on conflict (repo, issue_number, story_key) do update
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
          ],
        );
        let row = rows[0];
        if (!row) {
          const found = await client.query<{ id: number; workflow_id: string }>(
            `select id, workflow_id from tasks
             where repo = $1 and issue_number = $2 and story_key = $3 and epic_id = $4`,
            [epic.repo, epic.issue_number, s.key, epicId],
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

  async setStorySkipped(taskId: number, skipped: boolean): Promise<void> {
    await this.pool.query('update tasks set story_skipped = $2, updated_at = now() where id = $1', [taskId, skipped]);
    await this.changes.notify('tasks');
  }

  /** A story that a new plan version removed. It did not start, so it has no runs. */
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

  /** epic.autoSplit: the plan step of a task found more than one story. */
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
