import pg from 'pg';
import {
  FINISHED_STATES,
  LEGACY_PIPELINE,
  NEEDS_PERSON_STATES,
  type Finding,
  type Pipeline,
  PR_FOLLOWED_STATES,
  type PrReviewDto,
  type PrRoundDto,
  type PrRoute,
  type PrRouteOverride,
  type TriageKind,
  type ApprovalUser,
  type SpecCommentDto,
  type SpecCommentState,
  type SpecProblemDto,
  type SpecVersionDto,
  type RepoCheck,
  type RepositoryDto,
  type RunDto,
  type RunState,
  type RunnerDto,
  type StepRole,
  type StreamMessage,
  type TaskRepoDto,
  type WithPrDto,
  type TaskState,
  type Usage,
  type EpicPlan,
  type EpicStory,
  type TaskKind,
  LABEL_TRACKED_STATES,
} from '@ai-factory/shared';
import type {
  MermaidError,
  RunnerPowerState,
  SpecAnswer,
  SpecApprovalKind,
  SpecProblemAction,
  SpecQuestion,
} from '@ai-factory/shared';
import type { FollowedPr, GitAuthor, IssueRef, Task } from '../domain/task';
import type { NewPrRound, PrReviewInput, PrRoundSync, TriageResult } from '../domain/pr';
import { iso } from '../util';
import { withClient } from './client';

export const STOPPED_RUN_ERROR = 'The factory stopped during the run.';

export const CHANGES_CHANNEL = 'factory_changes';

/** Postgres returns bigint as text. The values here stay far below 2^53. */
pg.types.setTypeParser(20, (v) => Number(v));

export interface FactTask {
  id: number;
  repo: string;
  issueNumber: number;
  title: string;
  state: TaskState;
  createdAt: Date;
  labeledAt: Date | null;
  prNumber: number | null;
  prUrl: string | null;
  prMergedAt: Date | null;
  prClosedAt: Date | null;
  prRound: number;
  specApprovedBy: SpecApprovalKind | null;
  /** With the runs of the stories of an epic. */
  costUsd: number;
}

export interface StateLogRow {
  taskId: number;
  state: TaskState;
  step: string | null;
  at: Date;
}

export interface NewRun {
  id: string;
  taskId: number;
  step: string;
  role: StepRole;
  round: number;
  prRound: number;
  attempt: number;
  agent: string;
  modelTier: string;
  /** The model name from factory.yaml. null: the default model of the agent. */
  model: string | null;
  issueSnapshot: unknown;
  logPath: string;
}

/** The rest of the code does not use SQL. */
export class Store {
  constructor(readonly pool: pg.Pool) {}

  static connect(url: string): Store {
    return new Store(new pg.Pool({ connectionString: url, max: 10 }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    return withClient(this.pool, async (client) => {
      try {
        await client.query('begin');
        const result = await fn(client);
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      }
    });
  }

  async notify(message: StreamMessage['type']): Promise<void> {
    await this.pool.query('select pg_notify($1, $2)', [CHANGES_CHANNEL, message]);
  }

  async notifyLabelsChanged(): Promise<void> {
    await Promise.all([this.notify('runners'), this.notify('repositories')]);
  }

  async syncRepositories(repos: { repo: string; label: string; auth: string }[]): Promise<void> {
    await this.transaction(async (client) => {
      for (const r of repos) {
        await client.query(
          `insert into repositories (repo, label, auth) values ($1, $2, $3)
           on conflict (repo) do update set label = excluded.label, auth = excluded.auth`,
          [r.repo, r.label, r.auth],
        );
      }
      await client.query('delete from repositories where not (repo = any($1))', [repos.map((r) => r.repo)]);
    });
    await this.notify('repositories');
  }

  async setRepoPoll(repo: string, error: string | null): Promise<void> {
    await this.pool.query('update repositories set last_poll_at = now(), last_poll_error = $2 where repo = $1', [
      repo,
      error,
    ]);
    await this.notify('repositories');
  }

  async setRepoChecks(repo: string, checks: RepoCheck[]): Promise<void> {
    await this.pool.query('update repositories set checks = $2, checked_at = now() where repo = $1', [
      repo,
      JSON.stringify(checks),
    ]);
    await this.notify('repositories');
  }

  async listRepositories(): Promise<Omit<RepositoryDto, 'authPresent' | 'runsOn' | 'runners'>[]> {
    const { rows } = await this.pool.query<RepositoryRow>('select * from repositories order by repo');
    return rows.map((r) => ({
      repo: r.repo,
      label: r.label,
      auth: r.auth,
      checks: r.checks,
      checkedAt: iso(r.checked_at),
      lastPollAt: iso(r.last_poll_at),
      lastPollError: r.last_poll_error,
    }));
  }

  /** The label time is null if the factory did not read it from GitHub yet. */
  async ensureTask(
    repo: string,
    issue: IssueRef,
    workflowId: string,
    kind: Exclude<TaskKind, 'story'> = 'task',
  ): Promise<{ id: number; kind: TaskKind; workflowStarted: boolean; createdAt: Date; labeledAt: Date | null }> {
    const answer = (r: EnsuredTaskRow) => ({
      id: r.id,
      kind: r.kind,
      workflowStarted: r.workflow_started,
      createdAt: r.created_at,
      labeledAt: r.labeled_at,
    });
    // Update the title first. Send the insert only if no row exists:
    // an insert with "on conflict" uses a sequence value on each poll.
    const existing = await this.pool.query<EnsuredTaskRow & { title_changed: boolean }>(
      `update tasks t set title = $3
       from (select id, title from tasks where repo = $1 and issue_number = $2 and story_key = '') old
       where t.id = old.id
       returning t.id, t.kind, t.workflow_started, t.created_at, t.labeled_at, old.title is distinct from $3 as title_changed`,
      [repo, issue.number, issue.title],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].title_changed) await this.notify('tasks');
      return answer(existing.rows[0]);
    }
    const { rows } = await this.pool.query<EnsuredTaskRow>(
      `insert into tasks (repo, issue_number, title, issue_url, workflow_id, state, kind)
       values ($1, $2, $3, $4, $5, 'queued', $6)
       on conflict (repo, issue_number, story_key) do update set title = excluded.title
       returning id, kind, workflow_started, created_at, labeled_at`,
      [repo, issue.number, issue.title, issue.url, workflowId, kind],
    );
    await this.notify('tasks');
    return answer(firstRow(rows, 'Insert of a task'));
  }

  async setLabeledAt(taskId: number, at: Date): Promise<void> {
    const { rowCount } = await this.pool.query('update tasks set labeled_at = $2 where id = $1', [taskId, at]);
    if ((rowCount ?? 0) > 0) await this.notify('tasks');
  }

  /** The first saved value stays: a second start after an error keeps the values of the first one. */
  async saveTaskSettings(taskId: number, s: { githubWrite: boolean; gitAuthor: GitAuthor }): Promise<void> {
    await this.pool.query(
      `update tasks set github_write = coalesce(github_write, $2), git_author = coalesce(git_author, $3::jsonb)
       where id = $1`,
      [taskId, s.githubWrite, JSON.stringify(s.gitAuthor)],
    );
  }

  async markWorkflowStarted(taskId: number): Promise<void> {
    await this.pool.query('update tasks set workflow_started = true where id = $1', [taskId]);
    await this.notify('tasks');
  }

  async syncLabelPresence(repo: string, labeledIssueNumbers: number[]): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set label_present = (issue_number = any($2)), updated_at = now()
       where repo = $1 and kind <> 'story' and state = any($3) and label_present <> (issue_number = any($2))`,
      [repo, labeledIssueNumbers, LABEL_TRACKED_STATES],
    );
    if ((rowCount ?? 0) > 0) await this.notify('tasks');
  }

  /**
   * The state log gets no row if the state and the step are the same as in the last row,
   * for example when Temporal repeats the activity.
   */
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
    await this.notify('tasks');
  }

  async taskRepos(): Promise<string[]> {
    const { rows } = await this.pool.query<{ repo: string }>('select distinct repo from tasks order by repo');
    return rows.map((r) => r.repo);
  }

  /**
   * The tasks whose own state, or the state of their epic, is not finished.
   * A story that waits for a person is here also under a finished epic, because the board shows it as a card.
   */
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

  /** The page of finished top tasks (done before cancelled, the newest first), then all stories of its epics. */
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

  async markInterrupted(taskId: number, step: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ log_path: string }>(
      `update runs set state = 'interrupted', finished_at = now(), error = $3
       where task_id = $1 and step = $2 and state = 'running' returning id, log_path`,
      [taskId, step, STOPPED_RUN_ERROR],
    );
    if (rows.length) await this.notify('tasks');
    return rows.map((r) => r.log_path);
  }

  /** At the start, the process runs no agent. Each "running" run belongs to a stopped process. */
  async markAllInterrupted(): Promise<string[]> {
    const { rows } = await this.pool.query<{ log_path: string }>(
      `update runs set state = 'interrupted', finished_at = now(), error = $1
       where state = 'running' returning log_path`,
      [STOPPED_RUN_ERROR],
    );
    if (rows.length) await this.notify('tasks');
    return rows.map((r) => r.log_path);
  }

  async previousOutcomes(taskId: number, step: string): Promise<RunState[]> {
    const { rows } = await this.pool.query<{ state: RunState }>(
      'select state from runs where task_id = $1 and step = $2 order by started_at',
      [taskId, step],
    );
    return rows.map((r) => r.state);
  }

  async startRun(r: NewRun): Promise<void> {
    await this.pool.query(
      `insert into runs (
         id, task_id, step, role, round, attempt, agent, model_tier, model, state, issue_snapshot, log_path, pr_round
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10, $11, $12)`,
      [
        r.id,
        r.taskId,
        r.step,
        r.role,
        r.round,
        r.attempt,
        r.agent,
        r.modelTier,
        r.model,
        JSON.stringify(r.issueSnapshot),
        r.logPath,
        r.prRound,
      ],
    );
    await this.notify('tasks');
  }

  async setRunRunner(runId: string, runner: string): Promise<void> {
    await this.pool.query('update runs set runner = $2 where id = $1', [runId, runner]);
    await this.notify('tasks');
  }

  async setRunWaitingFor(runId: string, text: string | null): Promise<void> {
    await this.pool.query('update runs set waiting_for = $2 where id = $1', [runId, text]);
    await this.notify('tasks');
  }

  async finishRun(
    runId: string,
    f: {
      state: RunState;
      summary?: string;
      error?: string;
      findings: Finding[];
      usage: Usage;
      durationMs: number;
      evidence?: string;
      /** Empty: the model of the start stays. */
      model?: string;
    },
  ): Promise<void> {
    await this.transaction(async (client) => {
      const { rows } = await client.query<{ task_id: number }>(
        `update runs set state = $2, summary = $3, error = $4, findings = $5, cost_usd = $6, input_tokens = $7,
           output_tokens = $8, cache_read_tokens = $9, evidence = $10, model = coalesce($11, model), finished_at = now()
         where id = $1 and state = 'running' returning task_id`,
        [
          runId,
          f.state,
          f.summary ?? null,
          f.error ?? null,
          JSON.stringify(f.findings),
          f.usage.costUsd,
          f.usage.inputTokens,
          f.usage.outputTokens,
          f.usage.cacheReadTokens,
          f.evidence ?? null,
          f.model ?? null,
        ],
      );
      if (rows[0]) {
        await client.query(
          `update tasks set cost_usd = cost_usd + $2, run_ms = run_ms + $3, input_tokens = input_tokens + $4,
             output_tokens = output_tokens + $5, updated_at = now() where id = $1`,
          [rows[0].task_id, f.usage.costUsd, f.durationMs, f.usage.inputTokens, f.usage.outputTokens],
        );
      }
    });
    await this.notify('tasks');
  }

  async listRuns(taskId: number): Promise<RunDto[]> {
    const { rows } = await this.pool.query<RunRow>('select * from runs where task_id = $1 order by started_at', [
      taskId,
    ]);
    return rows.map(toRun);
  }

  async getRun(runId: string): Promise<(RunDto & { logPath: string }) | null> {
    const { rows } = await this.pool.query<RunRow>('select * from runs where id = $1', [runId]);
    return rows[0] ? { ...toRun(rows[0]), logPath: rows[0].log_path } : null;
  }

  async latestCheckpoint(taskId: number): Promise<{ version: number; content: Uint8Array } | null> {
    const { rows } = await this.pool.query<{ version: number; content: Buffer }>(
      'select version, content from checkpoints where task_id = $1 order by version desc limit 1',
      [taskId],
    );
    return rows[0] ? { version: rows[0].version, content: new Uint8Array(rows[0].content) } : null;
  }

  async saveCheckpoint(taskId: number, runId: string, content: Uint8Array): Promise<number> {
    const { rows } = await this.pool.query<{ version: number }>(
      `insert into checkpoints (task_id, version, run_id, content)
       select $1, coalesce(max(version), 0) + 1, $2, $3 from checkpoints where task_id = $1
       returning version`,
      [taskId, runId, Buffer.from(content)],
    );
    await this.notify('tasks');
    return firstRow(rows, 'Insert of a checkpoint').version;
  }

  async checkpointVersion(taskId: number): Promise<number> {
    const { rows } = await this.pool.query<{ v: number }>(
      'select coalesce(max(version), 0) v from checkpoints where task_id = $1',
      [taskId],
    );
    return firstRow(rows, 'Max checkpoint version').v;
  }

  async latestSpec(taskId: number): Promise<{ version: number; content: string } | null> {
    const { rows } = await this.pool.query<{ version: number; content: string }>(
      'select version, content from spec_versions where task_id = $1 order by version desc limit 1',
      [taskId],
    );
    return rows[0] ? { version: rows[0].version, content: rows[0].content } : null;
  }

  async saveSpec(
    taskId: number,
    runId: string,
    content: string,
    extra: {
      baseSha?: string | null;
      mermaidErrors?: MermaidError[];
      questions?: SpecQuestion[] | null;
      plan?: EpicPlan | null;
    } = {},
  ): Promise<number> {
    const { rows } = await this.pool.query<{ version: number }>(
      `insert into spec_versions (task_id, version, run_id, content, base_sha, mermaid_errors, questions, plan)
       select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5, $6, $7 from spec_versions where task_id = $1
       returning version`,
      [
        taskId,
        runId,
        content,
        extra.baseSha ?? null,
        JSON.stringify(extra.mermaidErrors ?? []),
        extra.questions ? JSON.stringify(extra.questions) : null,
        extra.plan ? JSON.stringify(extra.plan) : null,
      ],
    );
    await this.notify('tasks');
    return firstRow(rows, 'Insert of a spec version').version;
  }

  async listSpecVersions(taskId: number): Promise<SpecVersionDto[]> {
    const { rows } = await this.pool.query<SpecVersionRow>(
      'select * from spec_versions where task_id = $1 order by version',
      [taskId],
    );
    return rows.map(toSpecVersion);
  }

  async getSpecVersion(taskId: number, version: number): Promise<SpecVersionDto | null> {
    const { rows } = await this.pool.query<SpecVersionRow>(
      'select * from spec_versions where task_id = $1 and version = $2',
      [taskId, version],
    );
    return rows[0] ? toSpecVersion(rows[0]) : null;
  }

  /** A new answer to a question replaces the old one. */
  async saveAnswers(taskId: number, version: number, answers: SpecAnswer[]): Promise<void> {
    const spec = await this.getSpecVersion(taskId, version);
    if (!spec) throw new Error(`Spec v${version} of task ${taskId} does not exist.`);
    const ids = new Set(answers.map((a) => a.questionId));
    const merged = [...spec.answers.filter((a) => !ids.has(a.questionId)), ...answers];
    await this.pool.query('update spec_versions set answers = $3 where task_id = $1 and version = $2', [
      taskId,
      version,
      JSON.stringify(merged),
    ]);
    await this.notify('tasks');
  }

  async getTranslations(lang: string, hashes: string[]): Promise<Map<string, string>> {
    if (!hashes.length) return new Map();
    const { rows } = await this.pool.query<{ block_hash: string; text: string }>(
      'select block_hash, text from spec_translations where lang = $1 and block_hash = any($2)',
      [lang, hashes],
    );
    return new Map(rows.map((r) => [r.block_hash, r.text]));
  }

  async saveTranslations(lang: string, model: string, items: { hash: string; text: string }[]): Promise<void> {
    if (!items.length) return;
    await this.pool.query(
      `insert into spec_translations (block_hash, lang, model, text)
       select h, $1, $2, t from unnest($3::text[], $4::text[]) as x(h, t)
       on conflict do nothing`,
      [lang, model, items.map((i) => i.hash), items.map((i) => i.text)],
    );
  }

  async listComments(taskId: number): Promise<StoredComment[]> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      'select * from spec_comments where task_id = $1 order by id',
      [taskId],
    );
    return rows.map(toComment);
  }

  async addComment(c: {
    taskId: number;
    version: number;
    blockId: string;
    blockText: string;
    body: string;
    bodyOriginal?: string | null;
    translated?: boolean;
    author: string;
    authorProvider?: string | null;
    authorSub?: string | null;
  }): Promise<SpecCommentDto> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      `insert into spec_comments
         (task_id, version, block_id, block_text, body, body_original, translated, author, author_provider, author_sub)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [
        c.taskId,
        c.version,
        c.blockId,
        c.blockText,
        c.body,
        c.bodyOriginal ?? null,
        c.translated ?? true,
        c.author,
        c.authorProvider ?? null,
        c.authorSub ?? null,
      ],
    );
    await this.notify('tasks');
    const { identity: _identity, ...dto } = toComment(firstRow(rows, 'Insert of a spec comment'));
    return dto;
  }

  /** The condition makes a repeat of the update harmless: an activity can run again. */
  async setCommentTranslation(taskId: number, id: number, body: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update spec_comments set body = $3, translated = true, updated_at = now()
       where task_id = $1 and id = $2 and translated = false`,
      [taskId, id, body],
    );
    if (rowCount) await this.notify('tasks');
    return !!rowCount;
  }

  /** `undefined`: no such comment. `null`: an old or automatic comment with no identity. */
  async commentAuthor(taskId: number, id: number): Promise<{ providerId: string; sub: string } | null | undefined> {
    const { rows } = await this.pool.query<{ author_provider: string | null; author_sub: string | null }>(
      'select author_provider, author_sub from spec_comments where task_id = $1 and id = $2',
      [taskId, id],
    );
    const r = rows[0];
    if (!r) return undefined;
    return r.author_provider !== null && r.author_sub !== null
      ? { providerId: r.author_provider, sub: r.author_sub }
      : null;
  }

  async removeOpenComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `delete from spec_comments where task_id = $1 and id = $2 and state = 'open' and sent_run_id is null`,
      [taskId, id],
    );
    const changed = (rowCount ?? 0) > 0;
    if (changed) await this.notify('tasks');
    return changed;
  }

  async resolveComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update spec_comments set state = 'resolved', updated_at = now()
       where task_id = $1 and id = $2 and state <> 'resolved'`,
      [taskId, id],
    );
    const changed = (rowCount ?? 0) > 0;
    if (changed) await this.notify('tasks');
    return changed;
  }

  async openComments(taskId: number): Promise<StoredComment[]> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      `select * from spec_comments where task_id = $1 and state = 'open' order by id`,
      [taskId],
    );
    return rows.map(toComment);
  }

  async markCommentsSent(ids: number[], runId: string): Promise<void> {
    if (!ids.length) return;
    await this.pool.query('update spec_comments set sent_run_id = $2 where id = any($1)', [ids, runId]);
    await this.notify('tasks');
  }

  async applyReplies(runId: string, version: number, replies: Map<number, string>): Promise<void> {
    // One statement: PostgreSQL applies it fully or not at all.
    await this.pool.query(
      `update spec_comments c
       set state = 'answered',
         reply = coalesce(
           (select r.reply from unnest($2::bigint[], $3::text[]) as r(id, reply) where r.id = c.id),
           $4),
         reply_version = $5,
         updated_at = now()
       where c.sent_run_id = $1 and c.state = 'open'`,
      [runId, [...replies.keys()], [...replies.values()], 'The agent gave no reply to this comment.', version],
    );
    await this.notify('tasks');
  }

  async addProblem(taskId: number, runId: string, content: string): Promise<number> {
    const { rows } = await this.pool.query<{ id: number }>(
      'insert into spec_problems (task_id, run_id, content) values ($1, $2, $3) returning id',
      [taskId, runId, content],
    );
    await this.notify('tasks');
    return firstRow(rows, 'Insert of a spec problem').id;
  }

  async listProblems(taskId: number): Promise<SpecProblemDto[]> {
    const { rows } = await this.pool.query<SpecProblemRow>(
      'select * from spec_problems where task_id = $1 order by id',
      [taskId],
    );
    return rows.map(toProblem);
  }

  async latestProblem(taskId: number): Promise<SpecProblemDto | null> {
    const { rows } = await this.pool.query<SpecProblemRow>(
      'select * from spec_problems where task_id = $1 order by id desc limit 1',
      [taskId],
    );
    return rows[0] ? toProblem(rows[0]) : null;
  }

  async resolveProblem(taskId: number, action: SpecProblemAction, instruction: string | null): Promise<void> {
    await this.pool.query(
      `update spec_problems set action = $2, instruction = $3, resolved_at = now()
       where id = (select max(id) from spec_problems where task_id = $1) and resolved_at is null`,
      [taskId, action, instruction],
    );
    await this.notify('tasks');
  }

  async setTaskPipeline(taskId: number, pipeline: Pipeline): Promise<void> {
    await this.pool.query('update tasks set pipeline = $2, updated_at = now() where id = $1', [
      taskId,
      JSON.stringify(pipeline),
    ]);
    await this.notify('tasks');
  }

  async getTaskExtra(taskId: number): Promise<{
    pipeline: Pipeline | null;
    specChanges: number;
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
      approved_spec_version: number | null;
      approved_spec_path: string | null;
      approved_spec_sha: string | null;
      approved_spec_by: SpecApprovalKind | null;
      approved_spec_user_name: string | null;
    }>(
      `select pipeline, spec_changes, approved_spec_version, approved_spec_path, approved_spec_sha, approved_spec_by,
         approved_spec_user_name
       from tasks where id = $1`,
      [taskId],
    );
    const r = rows[0];
    return {
      pipeline: r?.pipeline ?? null,
      specChanges: r?.spec_changes ?? 0,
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

  async setSpecChanges(taskId: number, n: number): Promise<void> {
    await this.pool.query('update tasks set spec_changes = $2 where id = $1', [taskId, n]);
    await this.notify('tasks');
  }

  async setApprovedSpec(
    taskId: number,
    version: number,
    path: string,
    sha: string,
    by: SpecApprovalKind | null = null,
    user: ApprovalUser | null = null,
  ): Promise<void> {
    await this.pool.query(
      `update tasks set approved_spec_version = $2, approved_spec_path = $3, approved_spec_sha = $4,
         approved_spec_by = $5, approved_spec_user_provider = $6, approved_spec_user_sub = $7,
         approved_spec_user_name = $8, updated_at = now()
       where id = $1`,
      [taskId, version, path, sha, by, user?.providerId ?? null, user?.sub ?? null, user?.name ?? null],
    );
    await this.notify('tasks');
  }

  async setTaskBranch(taskId: number, branch: string, headSha: string): Promise<void> {
    await this.pool.query('update tasks set branch = $2, head_sha = $3, updated_at = now() where id = $1', [
      taskId,
      branch,
      headSha,
    ]);
    await this.notify('tasks');
  }

  async setTaskRepoBranch(taskId: number, repo: string, branch: string, headSha: string): Promise<void> {
    await this.pool.query(
      `insert into task_repos (task_id, repo, branch, head_sha) values ($1, $2, $3, $4)
       on conflict (task_id, repo) do update set branch = $3, head_sha = $4, updated_at = now()`,
      [taskId, repo, branch, headSha],
    );
    await this.notify('tasks');
  }

  async setTaskRepoPr(taskId: number, repo: string, prNumber: number, prUrl: string): Promise<void> {
    await this.pool.query(
      'update task_repos set pr_number = $3, pr_url = $4, updated_at = now() where task_id = $1 and repo = $2',
      [taskId, repo, prNumber, prUrl],
    );
    await this.notify('tasks');
  }

  async listTaskRepos(taskId: number): Promise<TaskRepoDto[]> {
    const { rows } = await this.pool.query<{
      repo: string;
      branch: string;
      head_sha: string;
      pr_number: number | null;
      pr_url: string | null;
    }>('select repo, branch, head_sha, pr_number, pr_url from task_repos where task_id = $1 order by repo', [taskId]);
    return rows.map((r) => ({
      repo: r.repo,
      branch: r.branch,
      headSha: r.head_sha,
      prNumber: r.pr_number,
      prUrl: r.pr_url,
    }));
  }

  async setTaskPr(taskId: number, prNumber: number, prUrl: string): Promise<void> {
    await this.pool.query('update tasks set pr_number = $2, pr_url = $3, updated_at = now() where id = $1', [
      taskId,
      prNumber,
      prUrl,
    ]);
    await this.notify('tasks');
  }

  /**
   * A task in pr_closed stays in the list for prClosedDays: the poller sees a reopen.
   * After that time the workflow is closed.
   * A task with pr_merged_at stays in the list until its state changes: the merge event did not arrive.
   */
  async listFollowedPrs(repo: string): Promise<FollowedPr[]> {
    const { rows } = await this.pool.query<{
      id: number;
      pr_number: number | null;
      state: TaskState;
      workflow_id: string;
      pr_review_id: number | null;
      pr_conflict_base: string | null;
      base_branch: string | null;
    }>(
      `select id, pr_number, state, workflow_id, pr_review_id, pr_conflict_base, base_branch from tasks
       where repo = $1 and state = any($2)
         and (pr_closed_at is null
           or (state = 'pr_closed'
             and pr_closed_at > now() - make_interval(days => coalesce((pipeline->>'prClosedDays')::int, $3))))
       order by id`,
      [repo, PR_FOLLOWED_STATES, LEGACY_PIPELINE.prClosedDays],
    );
    return rows.map((r) => ({
      taskId: r.id,
      prNumber: r.pr_number,
      state: r.state,
      workflowId: r.workflow_id,
      prReviewId: r.pr_review_id,
      prConflictBase: r.pr_conflict_base,
      baseBranch: r.base_branch,
    }));
  }

  async setPrConflict(taskId: number, base: string | null): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set pr_conflict_base = $2::text, updated_at = now()
       where id = $1 and pr_conflict_base is distinct from $2::text`,
      [taskId, base],
    );
    if ((rowCount ?? 0) > 0) await this.notify('tasks');
  }

  /** The issue text that the last run read. The simulated PR reads its markers. */
  async lastIssueBody(taskId: number): Promise<string | null> {
    const { rows } = await this.pool.query<{ body: string | null }>(
      `select issue_snapshot->>'body' as body from runs
       where task_id = $1 and issue_snapshot is not null order by started_at desc limit 1`,
      [taskId],
    );
    return rows[0]?.body ?? null;
  }

  /** repo null: the main repository of the task. */
  async pushedSha(taskId: number, repo: string | null): Promise<string | null> {
    const { rows } =
      repo === null
        ? await this.pool.query<{ sha: string | null }>('select pushed_sha as sha from tasks where id = $1', [taskId])
        : await this.pool.query<{ sha: string | null }>(
            'select pushed_sha as sha from task_repos where task_id = $1 and repo = $2',
            [taskId, repo],
          );
    return rows[0]?.sha ?? null;
  }

  async setPushedSha(taskId: number, repo: string | null, sha: string): Promise<void> {
    if (repo === null) await this.pool.query('update tasks set pushed_sha = $2 where id = $1', [taskId, sha]);
    else
      await this.pool.query('update task_repos set pushed_sha = $3 where task_id = $1 and repo = $2', [
        taskId,
        repo,
        sha,
      ]);
  }

  /**
   * It saves the reviews and the threads of a new PR round in one transaction.
   * With the override "spec" the route is known now: the round has no triage.
   */
  async startPrRound(
    taskId: number,
    prRound: number,
    input: NewPrRound,
    override: PrRouteOverride | null = null,
  ): Promise<void> {
    const lastReview = Math.max(...input.reviews.map((r) => r.id));
    await this.transaction(async (client) => {
      for (const r of input.reviews) {
        await client.query(
          `insert into pr_reviews (task_id, id, pr_round, author, body, url, submitted_at)
           values ($1, $2, $3, $4, $5, $6, $7) on conflict (task_id, id) do nothing`,
          [taskId, r.id, prRound, r.author, r.body, r.url, r.submittedAt],
        );
      }
      for (const c of input.comments) {
        await client.query(
          `insert into pr_review_comments (task_id, pr_round, id, review_id, path, line, author, body, earlier)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (task_id, pr_round, id) do nothing`,
          [taskId, prRound, c.id, c.reviewId, c.path, c.line, c.author, c.body, c.earlier],
        );
      }
      await client.query(
        `insert into pr_rounds (task_id, pr_round, override, route) values ($1, $2, $3, $4)
         on conflict (task_id, pr_round) do nothing`,
        [taskId, prRound, override, override === 'spec' ? 'spec' : null],
      );
      await client.query(
        `update tasks set pr_round = $2, pr_review_id = greatest(coalesce(pr_review_id, 0), $3), updated_at = now()
         where id = $1`,
        [taskId, prRound, lastReview],
      );
    });
    await this.notify('tasks');
  }

  async prReviewInput(taskId: number, prRound: number): Promise<PrReviewInput> {
    type Mark = { kind: TriageKind | null; kind_reason: string | null };
    const mark = <T extends Mark>({ kind, kind_reason, ...rest }: T) => ({
      ...rest,
      ...(kind ? { kind, reason: kind_reason ?? '' } : {}),
    });
    const reviews = await this.pool.query<{ id: number; author: string; body: string } & Mark>(
      'select id, author, body, kind, kind_reason from pr_reviews where task_id = $1 and pr_round = $2 order by id',
      [taskId, prRound],
    );
    const comments = await this.pool.query<Omit<PrReviewInput['comments'][number], 'kind' | 'reason'> & Mark>(
      `select id, path, line, author, body, earlier, kind, kind_reason from pr_review_comments
       where task_id = $1 and pr_round = $2 order by earlier, id`,
      [taskId, prRound],
    );
    const round = await this.pool.query<{ sync: PrRoundSync | null }>(
      'select sync from pr_rounds where task_id = $1 and pr_round = $2',
      [taskId, prRound],
    );
    const sync = round.rows[0]?.sync;
    return { reviews: reviews.rows.map(mark), comments: comments.rows.map(mark), ...(sync ? { sync } : {}) };
  }

  async setPrRoundSync(taskId: number, prRound: number, sync: PrRoundSync): Promise<void> {
    await this.pool.query('update pr_rounds set sync = $3 where task_id = $1 and pr_round = $2', [
      taskId,
      prRound,
      JSON.stringify(sync),
    ]);
  }

  async prRoundInfo(
    taskId: number,
    prRound: number,
  ): Promise<{ override: PrRouteOverride | null; route: PrRoute | null }> {
    const { rows } = await this.pool.query<{ override: PrRouteOverride | null; route: PrRoute | null }>(
      'select override, route from pr_rounds where task_id = $1 and pr_round = $2',
      [taskId, prRound],
    );
    return rows[0] ?? { override: null, route: null };
  }

  /**
   * A "no_change" thread gets the reply of the triage. A later code run of the round can replace it.
   * A kind for an unknown ID is ignored.
   */
  async saveTriage(taskId: number, prRound: number, runId: string, t: TriageResult, route: PrRoute): Promise<void> {
    await this.transaction(async (client) => {
      for (const r of t.reviews) {
        await client.query(
          `update pr_reviews set kind = $4, kind_reason = $5, reply = case when $4 = 'no_change' then $6 end
           where task_id = $1 and pr_round = $2 and id = $3`,
          [taskId, prRound, r.id, r.kind, r.reason, r.reply],
        );
      }
      for (const c of t.threads) {
        await client.query(
          `update pr_review_comments set kind = $4, kind_reason = $5,
             reply = case when $4 = 'no_change' and $6::text is not null then $6 else reply end,
             reply_run_id = case when $4 = 'no_change' and $6::text is not null then $7::uuid else reply_run_id end
           where task_id = $1 and pr_round = $2 and id = $3`,
          [taskId, prRound, c.id, c.kind, c.reason, c.reply, runId],
        );
      }
      await client.query(
        `insert into pr_rounds (task_id, pr_round, route, triage_run_id) values ($1, $2, $3, $4)
         on conflict (task_id, pr_round) do update set route = excluded.route, triage_run_id = excluded.triage_run_id`,
        [taskId, prRound, route, runId],
      );
    });
    await this.notify('tasks');
  }

  async listPrRounds(taskId: number): Promise<PrRoundDto[]> {
    const { rows } = await this.pool.query<{
      pr_round: number;
      route: PrRoute | null;
      override: PrRouteOverride | null;
    }>('select pr_round, route, override from pr_rounds where task_id = $1 order by pr_round', [taskId]);
    return rows.map((r) => ({ prRound: r.pr_round, route: r.route, override: r.override }));
  }

  /** A reply for an unknown ID is ignored. */
  async savePrReplies(taskId: number, prRound: number, runId: string, replies: Map<number, string>): Promise<void> {
    for (const [id, reply] of replies) {
      await this.pool.query(
        `update pr_review_comments set reply = $4, reply_run_id = $5
         where task_id = $1 and pr_round = $2 and id = $3`,
        [taskId, prRound, id, reply, runId],
      );
    }
    if (replies.size) await this.notify('tasks');
  }

  /** The threads that have no reply in GitHub yet. A repeated PR step does not post a reply two times. */
  async unpostedPrReplies(taskId: number, prRound: number): Promise<{ id: number; reply: string | null }[]> {
    const { rows } = await this.pool.query<{ id: number; reply: string | null }>(
      `select id, reply from pr_review_comments
       where task_id = $1 and pr_round = $2 and replied_at is null order by id`,
      [taskId, prRound],
    );
    return rows;
  }

  async markPrReplied(taskId: number, prRound: number, id: number): Promise<void> {
    await this.pool.query(
      'update pr_review_comments set replied_at = now() where task_id = $1 and pr_round = $2 and id = $3',
      [taskId, prRound, id],
    );
  }

  async listPrReviews(taskId: number): Promise<PrReviewDto[]> {
    const reviews = await this.pool.query<{
      id: number;
      pr_round: number;
      author: string;
      body: string;
      url: string | null;
      submitted_at: Date | null;
      kind: TriageKind | null;
      kind_reason: string | null;
      reply: string | null;
    }>(
      `select id, pr_round, author, body, url, submitted_at, kind, kind_reason, reply
       from pr_reviews where task_id = $1 order by id`,
      [taskId],
    );
    const comments = await this.pool.query<{
      id: number;
      pr_round: number;
      path: string | null;
      line: number | null;
      author: string;
      body: string;
      earlier: boolean;
      reply: string | null;
      replied_at: Date | null;
      kind: TriageKind | null;
      kind_reason: string | null;
    }>(
      `select id, pr_round, path, line, author, body, earlier, reply, replied_at, kind, kind_reason
       from pr_review_comments
       where task_id = $1 order by pr_round, earlier, id`,
      [taskId],
    );
    // The threads of a round go to the first review of the round.
    const firstOfRound = new Map<number, number>();
    for (const r of reviews.rows) if (!firstOfRound.has(r.pr_round)) firstOfRound.set(r.pr_round, r.id);
    return reviews.rows.map((r) => ({
      id: r.id,
      prRound: r.pr_round,
      author: r.author,
      body: r.body,
      url: r.url,
      submittedAt: iso(r.submitted_at),
      kind: r.kind,
      kindReason: r.kind_reason,
      reply: r.reply,
      comments:
        firstOfRound.get(r.pr_round) === r.id
          ? comments.rows
              .filter((c) => c.pr_round === r.pr_round)
              .map((c) => ({
                id: c.id,
                path: c.path,
                line: c.line,
                author: c.author,
                body: c.body,
                earlier: c.earlier,
                reply: c.reply,
                repliedAt: iso(c.replied_at),
                kind: c.kind,
                kindReason: c.kind_reason,
              }))
          : [],
    }));
  }

  async setPrEnd(taskId: number, end: { mergedAt: Date | null; closedAt: Date | null }): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set pr_merged_at = $2, pr_closed_at = $3,
         pr_conflict_base = case when $2::timestamptz is null then pr_conflict_base end, updated_at = now()
       where id = $1`,
      [taskId, end.mergedAt, end.mergedAt ? null : end.closedAt],
    );
    if ((rowCount ?? 0) > 0) await this.notify('tasks');
  }

  /** An event is a state change, a merge, or a close of the PR. A spec that waits now is also an event. */
  async flowFacts(
    repos: string[] | null,
    from: Date,
    to: Date,
  ): Promise<{ tasks: FactTask[]; log: StateLogRow[]; logSince: Date | null; openPrs: number; spendUsd: number }> {
    const { rows } = await this.pool.query<{
      id: number;
      repo: string;
      issue_number: number;
      title: string;
      state: TaskState;
      created_at: Date;
      labeled_at: Date | null;
      pr_number: number | null;
      pr_url: string | null;
      pr_merged_at: Date | null;
      pr_closed_at: Date | null;
      pr_round: number;
      approved_spec_by: SpecApprovalKind | null;
      cost_usd: number;
    }>(
      `select t.id, t.repo, t.issue_number, t.title, t.state, t.created_at, t.labeled_at,
         t.pr_number, t.pr_url, t.pr_merged_at, t.pr_closed_at, t.pr_round, t.approved_spec_by,
         t.cost_usd + coalesce((select sum(s.cost_usd) from tasks s where s.epic_id = t.id), 0) as cost_usd
       from tasks t
       where ($1::text[] is null or t.repo = any($1)) and t.kind <> 'story'
         and (t.state = 'spec_review'
           or t.pr_merged_at between $2 and $3
           or t.pr_closed_at between $2 and $3
           or exists (select 1 from task_state_log l where l.task_id = t.id and l.at between $2 and $3))
       order by t.id`,
      [repos, from, to],
    );
    const tasks: FactTask[] = rows.map((r) => ({
      id: r.id,
      repo: r.repo,
      issueNumber: r.issue_number,
      title: r.title,
      state: r.state,
      createdAt: r.created_at,
      labeledAt: r.labeled_at,
      prNumber: r.pr_number,
      prUrl: r.pr_url,
      prMergedAt: r.pr_merged_at,
      prClosedAt: r.pr_closed_at,
      prRound: r.pr_round,
      specApprovedBy: r.approved_spec_by,
      costUsd: r.cost_usd,
    }));
    const ids = tasks.map((t) => t.id);
    const log = await this.pool.query<{ task_id: number; state: TaskState; step: string | null; at: Date }>(
      'select task_id, state, step, at from task_state_log where task_id = any($1) order by task_id, id',
      [ids],
    );
    const since = await this.pool.query<{ at: Date | null }>('select min(at) as at from task_state_log');
    const open = await this.pool.query<{ n: number }>(
      `select count(*)::int as n from tasks
       where ($1::text[] is null or repo = any($1)) and state = 'pr_ready' and pr_number is not null
         and pr_merged_at is null and pr_closed_at is null`,
      [repos],
    );
    const spend = await this.pool.query<{ usd: number }>(
      `select coalesce(sum(r.cost_usd), 0)::float8 as usd from runs r join tasks t on t.id = r.task_id
       where ($1::text[] is null or t.repo = any($1)) and r.started_at between $2 and $3`,
      [repos, from, to],
    );
    return {
      tasks,
      log: log.rows.map((r) => ({ taskId: r.task_id, state: r.state, step: r.step, at: r.at })),
      logSince: since.rows[0]?.at ?? null,
      openPrs: firstRow(open.rows, 'Count of open PRs').n,
      spendUsd: firstRow(spend.rows, 'Spend of the period').usd,
    };
  }

  /**
   * It creates the missing stories and updates the stories that did not start. A story that started keeps its text:
   * its spec is from that text. The workflow of a new story starts from the epic, not from the poller.
   */
  async upsertStories(
    epicId: number,
    stories: EpicStory[],
    o: { baseBranch: string; workflowId: (key: string) => string },
  ): Promise<{ key: string; taskId: number; workflowId: string }[]> {
    const out = await this.transaction(async (client) => {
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
    await this.notify('tasks');
    return out;
  }

  async listStories(epicId: number): Promise<Task[]> {
    const { rows } = await this.pool.query<TaskRow>(`${TASK_SELECT} where t.epic_id = $1 order by t.id`, [epicId]);
    return rows.map(toTask);
  }

  async setStorySkipped(taskId: number, skipped: boolean): Promise<void> {
    await this.pool.query('update tasks set story_skipped = $2, updated_at = now() where id = $1', [taskId, skipped]);
    await this.notify('tasks');
  }

  /** A story that a new plan version removed. It did not start, so it has no runs. */
  async removeStory(taskId: number): Promise<void> {
    await this.pool.query(
      `delete from tasks where id = $1 and kind = 'story' and not exists (select 1 from runs r where r.task_id = $1)`,
      [taskId],
    );
    await this.notify('tasks');
  }

  async setMergedSha(taskId: number, sha: string): Promise<void> {
    await this.pool.query('update tasks set merged_sha = $2, updated_at = now() where id = $1', [taskId, sha]);
    await this.notify('tasks');
  }

  /** epic.autoSplit: the plan step of a task found more than one story. */
  async makeEpic(taskId: number): Promise<void> {
    await this.pool.query(`update tasks set kind = 'epic', updated_at = now() where id = $1 and kind = 'task'`, [
      taskId,
    ]);
    await this.notify('tasks');
  }

  async setBaseBranch(taskId: number, branch: string): Promise<void> {
    await this.pool.query('update tasks set base_branch = $2, updated_at = now() where id = $1', [taskId, branch]);
    await this.notify('tasks');
  }

  async setStatusLabel(taskId: number, label: string): Promise<void> {
    const { rowCount } = await this.pool.query('update tasks set status_label = $2 where id = $1', [taskId, label]);
    if ((rowCount ?? 0) > 0) await this.notify('tasks');
  }

  async syncRunners(
    runners: { name: string; type: string; host: string; slots: number; power: RunnerPowerState | null }[],
  ): Promise<void> {
    await this.transaction(async (client) => {
      for (const r of runners) {
        await client.query(
          `insert into runners (name, type, host, slots, busy, last_seen_at, power_state)
           values ($1, $2, $3, $4, 0, now(), $5::text)
           on conflict (name) do update set type = excluded.type, host = excluded.host, slots = excluded.slots,
             busy = 0, last_seen_at = now(), power_state = excluded.power_state,
             power_started_at = case when excluded.power_state is null then null else runners.power_started_at end,
             power_stopped_at = case when excluded.power_state is null then null else runners.power_stopped_at end`,
          [r.name, r.type, r.host, r.slots, r.power],
        );
      }
      await client.query('delete from runners where not (name = any($1))', [runners.map((r) => r.name)]);
    });
    await this.notify('runners');
  }

  async setRunnerBusy(name: string, busy: number): Promise<void> {
    await this.pool.query('update runners set busy = $2, last_seen_at = now() where name = $1', [name, busy]);
    await this.notify('runners');
  }

  async setRunnerPower(name: string, state: RunnerPowerState, at: Date): Promise<void> {
    await this.pool.query(
      `update runners set power_state = $2::text,
         power_started_at = case when $2::text = 'starting' then $3::timestamptz else power_started_at end,
         power_stopped_at = case when $2::text = 'stopped' then $3::timestamptz else power_stopped_at end
       where name = $1`,
      [name, state, at],
    );
    await this.notify('runners');
  }

  async touchRunners(names: string[]): Promise<void> {
    await this.pool.query('update runners set last_seen_at = now() where name = any($1)', [names]);
    await this.notify('runners');
  }

  async listRunners(offlineAfterSeconds: number): Promise<Omit<RunnerDto, 'labels'>[]> {
    const { rows } = await this.pool.query<RunnerRow>(
      `select r.*, (r.last_seen_at > now() - make_interval(secs => $1)) as online,
         coalesce((select json_agg(json_build_object('runId', x.id, 'taskId', x.task_id, 'step', x.step))
                   from runs x where x.runner = r.name and x.state = 'running'), '[]') as active
       from runners r order by r.name`,
      [offlineAfterSeconds],
    );
    return rows.map((r) => ({
      name: r.name,
      type: r.type,
      host: r.host,
      slots: r.slots,
      busy: r.busy,
      state: r.online ? 'online' : 'offline',
      lastSeenAt: iso(r.last_seen_at),
      activeRuns: r.active,
      power: r.power_state
        ? { state: r.power_state, lastStartedAt: iso(r.power_started_at), lastStoppedAt: iso(r.power_stopped_at) }
        : null,
    }));
  }
}

const TASK_SELECT = `
  select t.*,
    a.id as active_run_id, a.started_at as active_run_started_at, a.waiting_for as active_run_waiting_for, s.state as step_state,
    coalesce(w.prs, '[]'::jsonb) as with_prs
  from tasks t
  left join lateral (
    select x.id, x.started_at, x.waiting_for from runs x
    where x.task_id = t.id and x.state = 'running' order by x.started_at desc limit 1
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

export interface FinishedFilter {
  /** The repositories that the user can see. */
  repos: string[];
  repo: string | null;
  text: string | null;
  states: readonly TaskState[];
}

/**
 * The same match as `matchesText` of the dashboard. A story has the repository and the issue number of its epic,
 * so only its title can match when the epic does not. The story must also be in the states, else the board
 * does not show it under the epic.
 */
function finishedWhere(f: FinishedFilter): { sql: string; params: unknown[] } {
  const text = f.text?.trim() ?? '';
  const pattern = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
  return {
    sql: `t.epic_id is null and t.state = any($1::text[]) and t.repo = any($2)
      and ($3::text is null or t.repo = $3)
      and ($4::text is null or t.title ilike $4 or (t.repo || '#' || t.issue_number) ilike $4
        or exists (select 1 from tasks s where s.epic_id = t.id and s.state = any($1::text[]) and s.title ilike $4))`,
    params: [f.states, f.repos, f.repo, pattern],
  };
}

function firstRow<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (!row) throw new Error(`${what}: the query returned no row`);
  return row;
}

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    kind: r.kind,
    epicId: r.epic_id,
    storyKey: r.story_key,
    story: r.story,
    storySkipped: r.story_skipped,
    baseBranch: r.base_branch,
    mergedSha: r.merged_sha,
    repo: r.repo,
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
    withPrs: r.with_prs ?? [],
    statusLabel: r.status_label,
    labeledAt: r.labeled_at,
    prMergedAt: r.pr_merged_at,
    prClosedAt: r.pr_closed_at,
    prRound: r.pr_round,
    prReviewId: r.pr_review_id,
    prConflictBase: r.pr_conflict_base,
    githubWrite: r.github_write,
    gitAuthor: r.git_author,
  };
}

function toComment(r: SpecCommentRow): StoredComment {
  return {
    identity:
      r.author_provider !== null && r.author_sub !== null ? { providerId: r.author_provider, sub: r.author_sub } : null,
    mine: false,
    id: r.id,
    version: r.version,
    blockId: r.block_id,
    blockText: r.block_text,
    body: r.body,
    bodyOriginal: r.body_original,
    translated: r.translated,
    author: r.author,
    state: r.state,
    reply: r.reply,
    replyVersion: r.reply_version,
    createdAt: iso(r.created_at),
  };
}

function toProblem(r: SpecProblemRow): SpecProblemDto {
  return {
    id: r.id,
    runId: r.run_id,
    content: r.content,
    action: r.action,
    instruction: r.instruction,
    createdAt: iso(r.created_at),
    resolvedAt: iso(r.resolved_at),
  };
}

function toRun(r: RunRow): RunDto {
  return {
    id: r.id,
    taskId: r.task_id,
    step: r.step,
    role: r.role,
    round: r.round,
    prRound: r.pr_round,
    attempt: r.attempt,
    agent: r.agent,
    modelTier: r.model_tier ?? null,
    model: r.model ?? null,
    runner: r.runner,
    waitingFor: r.waiting_for ?? null,
    state: r.state,
    summary: r.summary,
    error: r.error,
    findings: r.findings,
    evidence: r.evidence ?? null,
    usage: {
      costUsd: r.cost_usd,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheReadTokens: r.cache_read_tokens,
    },
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  };
}

function toSpecVersion(r: SpecVersionRow): SpecVersionDto {
  return {
    version: r.version,
    content: r.content,
    baseSha: r.base_sha,
    runId: r.run_id,
    createdAt: iso(r.created_at),
    mermaidErrors: r.mermaid_errors,
    questions: r.questions,
    answers: r.answers,
    plan: r.plan ?? null,
  };
}

interface EnsuredTaskRow {
  id: number;
  kind: TaskKind;
  workflow_started: boolean;
  created_at: Date;
  labeled_at: Date | null;
}

interface RepositoryRow {
  repo: string;
  label: string;
  auth: string;
  checks: RepoCheck[];
  checked_at: Date | null;
  last_poll_at: Date | null;
  last_poll_error: string | null;
}

interface TaskRow {
  id: number;
  kind: TaskKind;
  epic_id: number | null;
  story_key: string;
  story: EpicStory | null;
  story_skipped: boolean;
  base_branch: string | null;
  merged_sha: string | null;
  repo: string;
  issue_number: number;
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
  status_label: string | null;
  labeled_at: Date | null;
  pr_merged_at: Date | null;
  pr_closed_at: Date | null;
  pr_round: number;
  pr_review_id: number | null;
  pr_conflict_base: string | null;
  github_write: boolean | null;
  git_author: GitAuthor | null;
  active_run_id: string | null;
  active_run_started_at: Date | null;
  active_run_waiting_for: string | null;
  with_prs: WithPrDto[] | null;
}

interface RunRow {
  id: string;
  task_id: number;
  step: string;
  role: StepRole;
  round: number;
  pr_round: number;
  attempt: number;
  agent: string;
  model_tier: string | null;
  model: string | null;
  runner: string | null;
  waiting_for: string | null;
  state: RunState;
  summary: string | null;
  error: string | null;
  findings: Finding[];
  evidence: string | null;
  log_path: string;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  started_at: Date;
  finished_at: Date | null;
}

/** A comment with its login identity. The identity stays on the server. */
export type StoredComment = SpecCommentDto & { identity: { providerId: string; sub: string } | null };

interface SpecCommentRow {
  id: number;
  version: number;
  block_id: string;
  block_text: string;
  body: string;
  body_original: string | null;
  translated: boolean;
  author: string;
  author_provider: string | null;
  author_sub: string | null;
  state: SpecCommentState;
  reply: string | null;
  reply_version: number | null;
  created_at: Date;
}

interface SpecProblemRow {
  id: number;
  run_id: string;
  content: string;
  action: SpecProblemAction | null;
  instruction: string | null;
  created_at: Date;
  resolved_at: Date | null;
}

interface SpecVersionRow {
  version: number;
  content: string;
  base_sha: string | null;
  run_id: string;
  created_at: Date;
  mermaid_errors: MermaidError[];
  questions: SpecQuestion[] | null;
  answers: SpecAnswer[];
  plan: EpicPlan | null;
}

interface RunnerRow {
  name: string;
  type: string;
  host: string;
  slots: number;
  busy: number;
  last_seen_at: Date | null;
  power_state: RunnerPowerState | null;
  power_started_at: Date | null;
  power_stopped_at: Date | null;
  online: boolean;
  active: { runId: string; taskId: number; step: string }[];
}
