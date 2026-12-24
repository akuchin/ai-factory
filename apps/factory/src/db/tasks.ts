import type pg from 'pg';
import {
  FINISHED_STATES,
  NEEDS_PERSON_STATES,
  type Pipeline,
  type WithPrDto,
  type TaskState,
  type EpicStory,
  type TaskKind,
  type TrackerKind,
  LABEL_TRACKED_STATES,
  type SpecApprovalKind,
} from '@ai-factory/shared';
import type { CommitMessage } from '../domain/commit-message';
import type { GitAuthor, Task } from '../domain/task';
import type { IssueRef } from '../domain/issue';
import { totalCostSql } from './cost';
import { firstRow } from './sql';
import type { Changes } from './changes';

export const TASK_SELECT = `
  select t.*, ${totalCostSql('t')} as total_cost_usd,
    a.id as active_run_id, a.started_at as active_run_started_at, a.waiting_for as active_run_waiting_for, s.state as step_state,
    coalesce(w.prs, '[]'::jsonb) as with_prs
  from tasks t
  left join lateral (
    select x.id, x.started_at, x.waiting_for from runs x
    where x.task_id = t.id and x.state = 'running' and (x.step <> 'baseline' or t.step = 'baseline')
    order by x.started_at desc limit 1
  ) a on true
  left join lateral (
    select l.state from task_state_log l
    where l.task_id = t.id and l.state not in ('failed', 'stopped', 'cancelled') order by l.id desc limit 1
  ) s on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('repo', r.repo, 'number', r.pr_number, 'url', r.pr_url) order by r.repo) as prs
    from task_repos r
    where r.task_id = t.id and r.pr_number is not null
  ) w on true`;

export interface TaskRow {
  id: number;
  kind: TaskKind;
  epic_id: number | null;
  story_key: string;
  story: EpicStory | null;
  story_skipped: boolean;
  base_branch: string | null;
  target_branch: string | null;
  merged_sha: string | null;
  repo: string;
  tracker: TrackerKind;
  issue_key: string;
  issue_number: number | null;
  title: string;
  issue_url: string;
  workflow_id: string;
  state: TaskState;
  step: string | null;
  step_state: TaskState | null;
  round: number;
  note: string | null;
  error: string | null;
  label_present: boolean;
  cost_usd: number;
  total_cost_usd: number;
  run_ms: number;
  input_tokens: number;
  output_tokens: number;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
  branch: string | null;
  head_sha: string | null;
  pr_number: number | null;
  pr_url: string | null;
  pr_repo: string | null;
  status_label: string | null;
  labeled_at: Date | null;
  pr_merged_at: Date | null;
  pr_closed_at: Date | null;
  pr_round: number;
  pr_review_id: number | null;
  pr_conflict_base: string | null;
  pr_checks_failed: string[] | null;
  github_write: boolean | null;
  git_author: GitAuthor | null;
  commit_message: CommitMessage | null;
  branch_prefix: string;
  active_run_id: string | null;
  active_run_started_at: Date | null;
  active_run_waiting_for: string | null;
  with_prs: WithPrDto[] | null;
}

interface EnsuredTaskRow {
  id: number;
  kind: TaskKind;
  workflow_started: boolean;
  created_at: Date;
  labeled_at: Date | null;
}

export function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    kind: r.kind,
    epicId: r.epic_id,
    storyKey: r.story_key,
    story: r.story,
    storySkipped: r.story_skipped,
    baseBranch: r.base_branch,
    targetBranch: r.target_branch,
    mergedSha: r.merged_sha,
    repo: r.repo,
    tracker: r.tracker,
    issueKey: r.issue_key,
    issueNumber: r.issue_number,
    title: r.title,
    issueUrl: r.issue_url,
    workflowId: r.workflow_id,
    state: r.state,
    step: r.step,
    stepState: r.step_state,
    round: r.round,
    note: r.note,
    error: r.error,
    labelPresent: r.label_present,
    costUsd: r.cost_usd,
    totalCostUsd: r.total_cost_usd,
    runMs: r.run_ms,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    activeRunId: r.active_run_id,
    activeRunStartedAt: r.active_run_started_at,
    activeRunWaitingFor: r.active_run_waiting_for,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    finishedAt: r.finished_at,
    branch: r.branch,
    headSha: r.head_sha,
    prNumber: r.pr_number,
    prUrl: r.pr_url,
    prRepo: r.pr_repo,
    withPrs: r.with_prs ?? [],
    statusLabel: r.status_label,
    labeledAt: r.labeled_at,
    prMergedAt: r.pr_merged_at,
    prClosedAt: r.pr_closed_at,
    prRound: r.pr_round,
    prReviewId: r.pr_review_id,
    prConflictBase: r.pr_conflict_base,
    prChecksFailed: r.pr_checks_failed,
    githubWrite: r.github_write,
    gitAuthor: r.git_author,
    commitMessage: r.commit_message,
    branchPrefix: r.branch_prefix,
  };
}

export interface FinishedFilter {
  repos: string[];
  repo: string | null;
  text: string | null;
  states: readonly TaskState[];
}

function finishedWhere(f: FinishedFilter): { sql: string; params: unknown[] } {
  const text = f.text?.trim() ?? '';
  const pattern = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
  return {
    sql: `t.epic_id is null and t.state = any($1::text[]) and t.repo = any($2)
      and ($3::text is null or t.repo = $3)
      and ($4::text is null or t.title ilike $4 or (t.repo || '#' || t.issue_key) ilike $4 or t.issue_key ilike $4
        or exists (select 1 from tasks s where s.epic_id = t.id and s.state = any($1::text[]) and s.title ilike $4))`,
    params: [f.states, f.repos, f.repo, pattern],
  };
}

export class TaskRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async ensureTask(
    repo: string,
    issue: IssueRef,
    workflowId: string,
    kind: Exclude<TaskKind, 'story'>,
    branchPrefix: string,
  ): Promise<{ id: number; kind: TaskKind; workflowStarted: boolean; createdAt: Date; labeledAt: Date | null }> {
    const answer = (r: EnsuredTaskRow) => ({
      id: r.id,
      kind: r.kind,
      workflowStarted: r.workflow_started,
      createdAt: r.created_at,
      labeledAt: r.labeled_at,
    });
    const existing = await this.pool.query<EnsuredTaskRow & { title_changed: boolean }>(
      `update tasks t set title = $3
       from (select id, title from tasks where repo = $1 and tracker = $2 and issue_key = $4 and story_key = '') old
       where t.id = old.id
       returning t.id, t.kind, t.workflow_started, t.created_at, t.labeled_at, old.title is distinct from $3 as title_changed`,
      [repo, issue.tracker, issue.title, issue.key],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].title_changed) await this.changes.notify('tasks');
      return answer(existing.rows[0]);
    }
    const { rows } = await this.pool.query<EnsuredTaskRow>(
      `insert into tasks (repo, tracker, issue_key, issue_number, title, issue_url, workflow_id, state, kind, branch_prefix)
       values ($1, $2, $3, $4, $5, $6, $7, 'queued', $8, $9)
       on conflict (repo, tracker, issue_key, story_key) do update set title = excluded.title
       returning id, kind, workflow_started, created_at, labeled_at`,
      [repo, issue.tracker, issue.key, issue.number, issue.title, issue.url, workflowId, kind, branchPrefix],
    );
    await this.changes.notify('tasks');
    return answer(firstRow(rows, 'Insert of a task'));
  }

  async setLabeledAt(taskId: number, at: Date): Promise<void> {
    const { rowCount } = await this.pool.query('update tasks set labeled_at = $2 where id = $1', [taskId, at]);
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }

  async saveTaskSettings(
    taskId: number,
    s: {
      githubWrite: boolean;
      gitAuthor: GitAuthor;
      commitMessage?: CommitMessage | null;
    },
  ): Promise<void> {
    await this.pool.query(
      `update tasks set github_write = coalesce(github_write, $2), git_author = coalesce(git_author, $3::jsonb),
         commit_message = coalesce(commit_message, $4::jsonb)
       where id = $1`,
      [taskId, s.githubWrite, JSON.stringify(s.gitAuthor), s.commitMessage ? JSON.stringify(s.commitMessage) : null],
    );
  }

  async setTargetBranch(taskId: number, branch: string | null): Promise<void> {
    const { rowCount } = await this.pool.query('update tasks set target_branch = $2 where id = $1', [taskId, branch]);
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }

  async startedTaskExists(repo: string, tracker: TrackerKind, key: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      "select 1 from tasks where repo = $1 and tracker = $2 and issue_key = $3 and story_key = '' and workflow_started",
      [repo, tracker, key],
    );
    return rows.length > 0;
  }

  async markWorkflowStarted(taskId: number): Promise<void> {
    await this.pool.query('update tasks set workflow_started = true where id = $1', [taskId]);
    await this.changes.notify('tasks');
  }

  async syncLabelPresence(repo: string, tracker: TrackerKind, issueKeys: string[]): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set label_present = (issue_key = any($3)), updated_at = now()
       where repo = $1 and tracker = $2 and kind <> 'story' and state = any($4) and label_present <> (issue_key = any($3))`,
      [repo, tracker, issueKeys, LABEL_TRACKED_STATES],
    );
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }

  async tasksWithoutPr(
    repo: string,
    tracker: TrackerKind,
    triggeredKeys: string[],
  ): Promise<{ id: number; key: string; workflowId: string; since: Date }[]> {
    const { rows } = await this.pool.query<{ id: number; issue_key: string; workflow_id: string; since: Date }>(
      `select id, issue_key, workflow_id, coalesce(labeled_at, created_at) as since from tasks
       where repo = $1 and tracker = $2 and kind <> 'story' and state = any($4) and workflow_started
         and pr_number is null and pr_url is null and issue_key <> all($3)`,
      [repo, tracker, triggeredKeys, LABEL_TRACKED_STATES],
    );
    return rows.map((r) => ({ id: r.id, key: r.issue_key, workflowId: r.workflow_id, since: r.since }));
  }

  async setTaskState(
    taskId: number,
    s: {
      state: TaskState;
      step: string | null;
      round: number;
      note?: string | null;
      error?: string | null;
      final: boolean;
    },
  ): Promise<void> {
    await this.pool.query(
      `with u as (
         update tasks set state = $2, step = $3, round = $4, note = $5, error = $6, updated_at = now(),
           pr_checks_failed = case when $2 = 'pr_ready' then pr_checks_failed end,
           finished_at = case when $7 then coalesce(finished_at, now()) else null end
         where id = $1 returning id
       )
       insert into task_state_log (task_id, state, step)
       select u.id, $2, $3 from u
       where not exists (
         select 1 from (select state, step from task_state_log where task_id = $1 order by id desc limit 1) l
         where l.state = $2 and l.step is not distinct from $3
       )`,
      [taskId, s.state, s.step, s.round, s.note ?? null, s.error ?? null, s.final],
    );
    await this.changes.notify('tasks');
  }

  async taskRepos(): Promise<string[]> {
    const { rows } = await this.pool.query<{ repo: string }>('select distinct repo from tasks order by repo');
    return rows.map((r) => r.repo);
  }

  async listLiveTasks(repos: string[]): Promise<Task[]> {
    const { rows } = await this.pool.query<TaskRow>(
      `${TASK_SELECT}
       left join tasks e on e.id = t.epic_id
       where t.repo = any($1)
         and (coalesce(e.state, t.state) <> all($2::text[]) or t.state = any($3::text[]))
       order by t.created_at desc`,
      [repos, FINISHED_STATES, NEEDS_PERSON_STATES],
    );
    return rows.map(toTask);
  }

  async tasksInStates(states: readonly TaskState[]): Promise<Task[]> {
    const { rows } = await this.pool.query<TaskRow>(`${TASK_SELECT} where t.state = any($1::text[]) order by t.id`, [
      states,
    ]);
    return rows.map(toTask);
  }

  async finishedTasks(f: FinishedFilter, page: { offset: number; limit: number }): Promise<Task[]> {
    if (page.limit === 0) return [];
    const w = finishedWhere(f);
    const top = await this.pool.query<{ id: number }>(
      `select t.id from tasks t where ${w.sql}
       order by t.state = 'cancelled', t.updated_at desc, t.id desc
       offset $${w.params.length + 1} limit $${w.params.length + 2}`,
      [...w.params, page.offset, page.limit],
    );
    const ids = top.rows.map((r) => r.id);
    if (!ids.length) return [];
    const { rows } = await this.pool.query<TaskRow>(
      `${TASK_SELECT} where t.id = any($1) or t.epic_id = any($1) order by t.id`,
      [ids],
    );
    const tasks = rows.map(toTask);
    const rank = new Map(ids.map((id, i) => [id, i]));
    return [
      ...tasks.filter((t) => rank.has(t.id)).sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)),
      ...tasks.filter((t) => !rank.has(t.id)),
    ];
  }

  async countFinished(f: FinishedFilter): Promise<number> {
    const w = finishedWhere(f);
    const { rows } = await this.pool.query<{ n: number }>(
      `select count(*)::int as n from tasks t where ${w.sql}`,
      w.params,
    );
    return rows[0]?.n ?? 0;
  }

  async countTasks(repos: string[]): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>('select count(*)::int as n from tasks where repo = any($1)', [
      repos,
    ]);
    return rows[0]?.n ?? 0;
  }

  async getTask(id: number): Promise<Task | null> {
    const { rows } = await this.pool.query<TaskRow>(`${TASK_SELECT} where t.id = $1`, [id]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  async setTaskPipeline(taskId: number, pipeline: Pipeline): Promise<void> {
    await this.pool.query('update tasks set pipeline = $2, updated_at = now() where id = $1', [
      taskId,
      JSON.stringify(pipeline),
    ]);
    await this.changes.notify('tasks');
  }

  async setTaskWithRepos(taskId: number, repos: string[] | null): Promise<void> {
    await this.pool.query('update tasks set with_repos = $2, updated_at = now() where id = $1', [
      taskId,
      repos ? JSON.stringify(repos) : null,
    ]);
    await this.changes.notify('tasks');
  }

  async getTaskExtra(taskId: number): Promise<{
    pipeline: Pipeline | null;
    specChanges: number;
    withRepos: string[] | null;
    approvedSpec: {
      version: number;
      path: string;
      sha: string;
      by: SpecApprovalKind | null;
      userName: string | null;
    } | null;
  }> {
    const { rows } = await this.pool.query<{
      pipeline: Pipeline | null;
      spec_changes: number;
      with_repos: string[] | null;
      approved_spec_version: number | null;
      approved_spec_path: string | null;
      approved_spec_sha: string | null;
      approved_spec_by: SpecApprovalKind | null;
      approved_spec_user_name: string | null;
    }>(
      `select pipeline, spec_changes, with_repos, approved_spec_version, approved_spec_path, approved_spec_sha, approved_spec_by,
         approved_spec_user_name
       from tasks where id = $1`,
      [taskId],
    );
    const r = rows[0];
    return {
      pipeline: r?.pipeline ?? null,
      specChanges: r?.spec_changes ?? 0,
      withRepos: r?.with_repos ?? null,
      approvedSpec:
        r?.approved_spec_version != null && r.approved_spec_path != null && r.approved_spec_sha != null
          ? {
              version: r.approved_spec_version,
              path: r.approved_spec_path,
              sha: r.approved_spec_sha,
              by: r.approved_spec_by,
              userName: r.approved_spec_user_name,
            }
          : null,
    };
  }

  async lastIssueBody(taskId: number): Promise<string | null> {
    const { rows } = await this.pool.query<{ body: string | null }>(
      `select issue_snapshot->>'body' as body from runs
       where task_id = $1 and issue_snapshot is not null order by started_at desc limit 1`,
      [taskId],
    );
    return rows[0]?.body ?? null;
  }

  async setStatusLabel(taskId: number, label: string): Promise<void> {
    const { rowCount } = await this.pool.query('update tasks set status_label = $2 where id = $1', [taskId, label]);
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }
}
