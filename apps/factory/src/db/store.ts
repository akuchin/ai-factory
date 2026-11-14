import pg from 'pg';
import type {
  Finding,
  MermaidError,
  Pipeline,
  SpecCommentDto,
  SpecProblemAction,
  SpecProblemDto,
  SpecVersionDto,
  RepoCheck,
  RepositoryDto,
  RunDto,
  RunState,
  RunnerDto,
  StreamMessage,
  TaskDto,
  TaskRepoDto,
  TaskState,
  Usage,
} from '@ai-factory/shared';

export const CHANGES_CHANNEL = 'factory_changes';

/** Postgres returns bigint as text. The values here stay far below 2^53. */
pg.types.setTypeParser(20, (v) => Number(v));

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export interface IssueRef {
  number: number;
  title: string;
  url: string;
}

export interface NewRun {
  id: string;
  taskId: number;
  step: string;
  role: string;
  round: number;
  attempt: number;
  agent: string;
  issueSnapshot: unknown;
  logPath: string;
}

/**
 * All database access of the factory. The rest of the code does not use SQL.
 * A change to another database changes only this module.
 */
export class Store {
  constructor(readonly pool: pg.Pool) {}

  static connect(url: string): Store {
    return new Store(new pg.Pool({ connectionString: url, max: 10 }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async notify(message: StreamMessage['type']): Promise<void> {
    await this.pool.query('select pg_notify($1, $2)', [CHANGES_CHANNEL, message]);
  }

  // Repositories

  async syncRepositories(repos: { repo: string; label: string; tokenEnv: string }[]): Promise<void> {
    for (const r of repos) {
      await this.pool.query(
        `insert into repositories (repo, label, token_env) values ($1, $2, $3)
         on conflict (repo) do update set label = excluded.label, token_env = excluded.token_env`,
        [r.repo, r.label, r.tokenEnv],
      );
    }
    await this.pool.query('delete from repositories where not (repo = any($1))', [repos.map((r) => r.repo)]);
  }

  async setRepoPoll(repo: string, error: string | null): Promise<void> {
    await this.pool.query('update repositories set last_poll_at = now(), last_poll_error = $2 where repo = $1', [
      repo,
      error,
    ]);
  }

  async setRepoChecks(repo: string, checks: RepoCheck[]): Promise<void> {
    await this.pool.query('update repositories set checks = $2, checked_at = now() where repo = $1', [
      repo,
      JSON.stringify(checks),
    ]);
    await this.notify('repositories');
  }

  async listRepositories(env: NodeJS.ProcessEnv): Promise<RepositoryDto[]> {
    const { rows } = await this.pool.query('select * from repositories order by repo');
    return rows.map((r) => ({
      repo: r.repo,
      label: r.label,
      tokenEnv: r.token_env,
      tokenPresent: Boolean(env[r.token_env]),
      checks: r.checks,
      checkedAt: iso(r.checked_at),
      lastPollAt: iso(r.last_poll_at),
      lastPollError: r.last_poll_error,
    }));
  }

  // Tasks

  /** Creates the task if it does not exist. Returns the task ID and whether its workflow started. */
  async ensureTask(repo: string, issue: IssueRef, workflowId: string): Promise<{ id: number; workflowStarted: boolean }> {
    // Read first. An insert with "on conflict" uses a sequence value on each poll.
    const existing = await this.pool.query(
      `update tasks set title = $3 where repo = $1 and issue_number = $2 returning id, workflow_started`,
      [repo, issue.number, issue.title],
    );
    if (existing.rows[0]) return { id: existing.rows[0].id, workflowStarted: existing.rows[0].workflow_started };
    const { rows } = await this.pool.query(
      `insert into tasks (repo, issue_number, title, issue_url, workflow_id, state)
       values ($1, $2, $3, $4, $5, 'queued')
       on conflict (repo, issue_number) do update set title = excluded.title
       returning id, workflow_started`,
      [repo, issue.number, issue.title, issue.url, workflowId],
    );
    return { id: rows[0].id, workflowStarted: rows[0].workflow_started };
  }

  async markWorkflowStarted(taskId: number): Promise<void> {
    await this.pool.query('update tasks set workflow_started = true where id = $1', [taskId]);
  }

  /** Sets the "label removed" mark on open tasks whose issue lost the label. */
  async syncLabelPresence(repo: string, labeledIssueNumbers: number[]): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update tasks set label_present = (issue_number = any($2)), updated_at = now()
       where repo = $1 and label_present <> (issue_number = any($2))`,
      [repo, labeledIssueNumbers],
    );
    return (rowCount ?? 0) > 0;
  }

  async setTaskState(
    taskId: number,
    s: { state: TaskState; step: string | null; round: number; note?: string | null; error?: string | null; final: boolean },
  ): Promise<void> {
    await this.pool.query(
      `update tasks set state = $2, step = $3, round = $4, note = $5, error = $6, updated_at = now(),
         finished_at = case when $7 then coalesce(finished_at, now()) else null end
       where id = $1`,
      [taskId, s.state, s.step, s.round, s.note ?? null, s.error ?? null, s.final],
    );
    await this.notify('tasks');
  }

  async listTasks(): Promise<TaskDto[]> {
    const { rows } = await this.pool.query(`${TASK_SELECT} order by t.created_at desc`);
    return rows.map(toTask);
  }

  async getTask(id: number): Promise<TaskDto | null> {
    const { rows } = await this.pool.query(`${TASK_SELECT} where t.id = $1`, [id]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  // Runs

  /** Marks the runs that a stopped factory process left in the state "running". */
  async markInterrupted(taskId: number, step: string): Promise<string[]> {
    const { rows } = await this.pool.query(
      `update runs set state = 'interrupted', finished_at = now(), error = 'The factory stopped during the run.'
       where task_id = $1 and step = $2 and state = 'running' returning id, log_path`,
      [taskId, step],
    );
    return rows.map((r) => r.log_path);
  }

  /** At the start, the process runs no agent. Each "running" run belongs to a stopped process. */
  async markAllInterrupted(): Promise<string[]> {
    const { rows } = await this.pool.query(
      `update runs set state = 'interrupted', finished_at = now(), error = 'The factory stopped during the run.'
       where state = 'running' returning log_path`,
    );
    if (rows.length) await this.notify('tasks');
    return rows.map((r) => r.log_path);
  }

  async previousOutcomes(taskId: number, step: string): Promise<RunState[]> {
    const { rows } = await this.pool.query(
      'select state from runs where task_id = $1 and step = $2 order by started_at',
      [taskId, step],
    );
    return rows.map((r) => r.state);
  }

  async startRun(r: NewRun): Promise<void> {
    await this.pool.query(
      `insert into runs (id, task_id, step, role, round, attempt, agent, state, issue_snapshot, log_path)
       values ($1, $2, $3, $4, $5, $6, $7, 'running', $8, $9)`,
      [r.id, r.taskId, r.step, r.role, r.round, r.attempt, r.agent, JSON.stringify(r.issueSnapshot), r.logPath],
    );
    await this.notify('tasks');
  }

  async setRunRunner(runId: string, runner: string): Promise<void> {
    await this.pool.query('update runs set runner = $2 where id = $1', [runId, runner]);
  }

  async finishRun(
    runId: string,
    f: { state: RunState; summary?: string; error?: string; findings: Finding[]; usage: Usage; durationMs: number; evidence?: string },
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const { rows } = await client.query(
        `update runs set state = $2, summary = $3, error = $4, findings = $5, cost_usd = $6, input_tokens = $7,
           output_tokens = $8, cache_read_tokens = $9, evidence = $10, finished_at = now()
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
        ],
      );
      if (rows[0]) {
        await client.query(
          `update tasks set cost_usd = cost_usd + $2, run_ms = run_ms + $3, input_tokens = input_tokens + $4,
             output_tokens = output_tokens + $5, updated_at = now() where id = $1`,
          [rows[0].task_id, f.usage.costUsd, f.durationMs, f.usage.inputTokens, f.usage.outputTokens],
        );
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
    await this.notify('tasks');
  }

  async listRuns(taskId: number): Promise<RunDto[]> {
    const { rows } = await this.pool.query('select * from runs where task_id = $1 order by started_at', [taskId]);
    return rows.map(toRun);
  }

  async getRun(runId: string): Promise<(RunDto & { logPath: string }) | null> {
    const { rows } = await this.pool.query('select * from runs where id = $1', [runId]);
    return rows[0] ? { ...toRun(rows[0]), logPath: rows[0].log_path } : null;
  }

  // Checkpoints

  async latestCheckpoint(taskId: number): Promise<{ version: number; content: Uint8Array } | null> {
    const { rows } = await this.pool.query(
      'select version, content from checkpoints where task_id = $1 order by version desc limit 1',
      [taskId],
    );
    return rows[0] ? { version: rows[0].version, content: new Uint8Array(rows[0].content) } : null;
  }

  async saveCheckpoint(taskId: number, runId: string, content: Uint8Array): Promise<number> {
    const { rows } = await this.pool.query(
      `insert into checkpoints (task_id, version, run_id, content)
       select $1, coalesce(max(version), 0) + 1, $2, $3 from checkpoints where task_id = $1
       returning version`,
      [taskId, runId, Buffer.from(content)],
    );
    return rows[0].version;
  }

  async checkpointVersion(taskId: number): Promise<number> {
    const { rows } = await this.pool.query('select coalesce(max(version), 0) v from checkpoints where task_id = $1', [
      taskId,
    ]);
    return rows[0].v;
  }

  // Spec versions

  async latestSpec(taskId: number): Promise<{ version: number; content: string } | null> {
    const { rows } = await this.pool.query(
      'select version, content from spec_versions where task_id = $1 order by version desc limit 1',
      [taskId],
    );
    return rows[0] ? { version: rows[0].version, content: rows[0].content } : null;
  }

  async saveSpec(
    taskId: number,
    runId: string,
    content: string,
    extra: { baseSha?: string | null; mermaidErrors?: MermaidError[] } = {},
  ): Promise<number> {
    const { rows } = await this.pool.query(
      `insert into spec_versions (task_id, version, run_id, content, base_sha, mermaid_errors)
       select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5 from spec_versions where task_id = $1
       returning version`,
      [taskId, runId, content, extra.baseSha ?? null, JSON.stringify(extra.mermaidErrors ?? [])],
    );
    await this.notify('tasks');
    return rows[0].version;
  }

  async listSpecVersions(taskId: number): Promise<SpecVersionDto[]> {
    const { rows } = await this.pool.query('select * from spec_versions where task_id = $1 order by version', [taskId]);
    return rows.map((r) => ({
      version: r.version,
      content: r.content,
      baseSha: r.base_sha,
      runId: r.run_id,
      createdAt: iso(r.created_at)!,
      mermaidErrors: r.mermaid_errors,
    }));
  }

  async getSpecVersion(taskId: number, version: number): Promise<SpecVersionDto | null> {
    return (await this.listSpecVersions(taskId)).find((v) => v.version === version) ?? null;
  }

  // Spec comments

  async listComments(taskId: number): Promise<SpecCommentDto[]> {
    const { rows } = await this.pool.query('select * from spec_comments where task_id = $1 order by id', [taskId]);
    return rows.map(toComment);
  }

  async addComment(c: { taskId: number; version: number; blockId: string; blockText: string; body: string; author: string }): Promise<SpecCommentDto> {
    const { rows } = await this.pool.query(
      `insert into spec_comments (task_id, version, block_id, block_text, body, author)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [c.taskId, c.version, c.blockId, c.blockText, c.body, c.author],
    );
    await this.notify('tasks');
    return toComment(rows[0]);
  }

  /** Removes an open comment that no run used yet. */
  async removeOpenComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `delete from spec_comments where task_id = $1 and id = $2 and state = 'open' and sent_run_id is null`,
      [taskId, id],
    );
    await this.notify('tasks');
    return (rowCount ?? 0) > 0;
  }

  async resolveComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update spec_comments set state = 'resolved', updated_at = now() where task_id = $1 and id = $2 and state <> 'resolved'`,
      [taskId, id],
    );
    await this.notify('tasks');
    return (rowCount ?? 0) > 0;
  }

  async openComments(taskId: number): Promise<SpecCommentDto[]> {
    const { rows } = await this.pool.query(`select * from spec_comments where task_id = $1 and state = 'open' order by id`, [taskId]);
    return rows.map(toComment);
  }

  /** Marks the comments that a spec run got as its input. */
  async markCommentsSent(ids: number[], runId: string): Promise<void> {
    if (ids.length) await this.pool.query('update spec_comments set sent_run_id = $2 where id = any($1)', [ids, runId]);
  }

  /** Saves the replies of a successful spec run. Each comment that the run got is then "answered". */
  async applyReplies(runId: string, version: number, replies: Map<number, string>): Promise<void> {
    const { rows } = await this.pool.query(`select id from spec_comments where sent_run_id = $1 and state = 'open'`, [runId]);
    for (const r of rows) {
      await this.pool.query(
        `update spec_comments set state = 'answered', reply = $2, reply_version = $3, updated_at = now() where id = $1`,
        [r.id, replies.get(r.id) ?? 'The agent gave no reply to this comment.', version],
      );
    }
  }

  // Problem reports

  async addProblem(taskId: number, runId: string, content: string): Promise<number> {
    const { rows } = await this.pool.query(
      'insert into spec_problems (task_id, run_id, content) values ($1, $2, $3) returning id',
      [taskId, runId, content],
    );
    await this.notify('tasks');
    return rows[0].id;
  }

  async listProblems(taskId: number): Promise<SpecProblemDto[]> {
    const { rows } = await this.pool.query('select * from spec_problems where task_id = $1 order by id', [taskId]);
    return rows.map(toProblem);
  }

  /** The last problem report. The spec run of "Change the spec" uses it. */
  async latestProblem(taskId: number): Promise<SpecProblemDto | null> {
    const list = await this.listProblems(taskId);
    return list.at(-1) ?? null;
  }

  async resolveProblem(taskId: number, action: SpecProblemAction, instruction: string | null): Promise<void> {
    await this.pool.query(
      `update spec_problems set action = $2, instruction = $3, resolved_at = now()
       where id = (select max(id) from spec_problems where task_id = $1) and resolved_at is null`,
      [taskId, action, instruction],
    );
    await this.notify('tasks');
  }

  // Pipeline and approval

  async setTaskPipeline(taskId: number, pipeline: Pipeline): Promise<void> {
    await this.pool.query('update tasks set pipeline = $2, updated_at = now() where id = $1', [taskId, JSON.stringify(pipeline)]);
    await this.notify('tasks');
  }

  async getTaskExtra(taskId: number): Promise<{
    pipeline: Pipeline | null;
    specChanges: number;
    approvedSpec: { version: number; path: string; sha: string } | null;
  }> {
    const { rows } = await this.pool.query(
      'select pipeline, spec_changes, approved_spec_version, approved_spec_path, approved_spec_sha from tasks where id = $1',
      [taskId],
    );
    const r = rows[0];
    return {
      pipeline: r?.pipeline ?? null,
      specChanges: r?.spec_changes ?? 0,
      approvedSpec:
        r?.approved_spec_version != null
          ? { version: r.approved_spec_version, path: r.approved_spec_path, sha: r.approved_spec_sha }
          : null,
    };
  }

  async setSpecChanges(taskId: number, n: number): Promise<void> {
    await this.pool.query('update tasks set spec_changes = $2 where id = $1', [taskId, n]);
  }

  async setApprovedSpec(taskId: number, version: number, path: string, sha: string): Promise<void> {
    await this.pool.query(
      'update tasks set approved_spec_version = $2, approved_spec_path = $3, approved_spec_sha = $4, updated_at = now() where id = $1',
      [taskId, version, path, sha],
    );
    await this.notify('tasks');
  }

  // Branch, PR, and status label

  async setTaskBranch(taskId: number, branch: string, headSha: string): Promise<void> {
    await this.pool.query('update tasks set branch = $2, head_sha = $3, updated_at = now() where id = $1', [taskId, branch, headSha]);
    await this.notify('tasks');
  }

  /** The task branch in a "with" repository of the task. */
  async setTaskRepoBranch(taskId: number, repo: string, branch: string, headSha: string): Promise<void> {
    await this.pool.query(
      `insert into task_repos (task_id, repo, branch, head_sha) values ($1, $2, $3, $4)
       on conflict (task_id, repo) do update set branch = $3, head_sha = $4, updated_at = now()`,
      [taskId, repo, branch, headSha],
    );
    await this.notify('tasks');
  }

  async setTaskRepoPr(taskId: number, repo: string, prNumber: number, prUrl: string): Promise<void> {
    await this.pool.query('update task_repos set pr_number = $3, pr_url = $4, updated_at = now() where task_id = $1 and repo = $2', [
      taskId,
      repo,
      prNumber,
      prUrl,
    ]);
    await this.notify('tasks');
  }

  /** The "with" repositories in which the task has a branch. */
  async listTaskRepos(taskId: number): Promise<TaskRepoDto[]> {
    const { rows } = await this.pool.query('select repo, branch, head_sha, pr_number, pr_url from task_repos where task_id = $1 order by repo', [
      taskId,
    ]);
    return rows.map((r) => ({ repo: r.repo, branch: r.branch, headSha: r.head_sha, prNumber: r.pr_number, prUrl: r.pr_url }));
  }

  async setTaskPr(taskId: number, prNumber: number, prUrl: string): Promise<void> {
    await this.pool.query('update tasks set pr_number = $2, pr_url = $3, updated_at = now() where id = $1', [taskId, prNumber, prUrl]);
    await this.notify('tasks');
  }

  async setStatusLabel(taskId: number, label: string): Promise<void> {
    await this.pool.query('update tasks set status_label = $2 where id = $1', [taskId, label]);
  }

  // Runners

  async syncRunners(runners: { name: string; type: string; host: string; slots: number }[]): Promise<void> {
    for (const r of runners) {
      await this.pool.query(
        `insert into runners (name, type, host, slots, busy, last_seen_at) values ($1, $2, $3, $4, 0, now())
         on conflict (name) do update set type = excluded.type, host = excluded.host, slots = excluded.slots,
           busy = 0, last_seen_at = now()`,
        [r.name, r.type, r.host, r.slots],
      );
    }
    await this.pool.query('delete from runners where not (name = any($1))', [runners.map((r) => r.name)]);
    await this.notify('runners');
  }

  async setRunnerBusy(name: string, busy: number): Promise<void> {
    await this.pool.query('update runners set busy = $2, last_seen_at = now() where name = $1', [name, busy]);
    await this.notify('runners');
  }

  async touchRunners(names: string[]): Promise<void> {
    await this.pool.query('update runners set last_seen_at = now() where name = any($1)', [names]);
  }

  async listRunners(offlineAfterSeconds: number): Promise<RunnerDto[]> {
    const { rows } = await this.pool.query(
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
    }));
  }
}

const TASK_SELECT = `
  select t.*,
    a.id as active_run_id, a.started_at as active_run_started_at,
    coalesce(w.prs, '[]'::jsonb) as with_prs
  from tasks t
  left join lateral (
    select x.id, x.started_at from runs x
    where x.task_id = t.id and x.state = 'running' order by x.started_at desc limit 1
  ) a on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('repo', r.repo, 'number', r.pr_number, 'url', r.pr_url) order by r.repo) as prs
    from task_repos r
    where r.task_id = t.id and r.pr_number is not null
  ) w on true`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toTask(r: any): TaskDto {
  return {
    id: r.id,
    repo: r.repo,
    issueNumber: r.issue_number,
    title: r.title,
    issueUrl: r.issue_url,
    workflowId: r.workflow_id,
    state: r.state,
    step: r.step,
    round: r.round,
    note: r.note,
    error: r.error,
    labelPresent: r.label_present,
    costUsd: r.cost_usd,
    runMs: r.run_ms,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    activeRunId: r.active_run_id,
    activeRunStartedAt: iso(r.active_run_started_at),
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    finishedAt: iso(r.finished_at),
    branch: r.branch,
    headSha: r.head_sha,
    prNumber: r.pr_number,
    prUrl: r.pr_url,
    withPrs: r.with_prs ?? [],
    statusLabel: r.status_label,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toComment(r: any): SpecCommentDto {
  return {
    id: r.id,
    version: r.version,
    blockId: r.block_id,
    blockText: r.block_text,
    body: r.body,
    author: r.author,
    state: r.state,
    reply: r.reply,
    replyVersion: r.reply_version,
    createdAt: iso(r.created_at)!,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toProblem(r: any): SpecProblemDto {
  return {
    id: r.id,
    runId: r.run_id,
    content: r.content,
    action: r.action,
    instruction: r.instruction,
    createdAt: iso(r.created_at)!,
    resolvedAt: iso(r.resolved_at),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRun(r: any): RunDto {
  return {
    id: r.id,
    taskId: r.task_id,
    step: r.step,
    role: r.role,
    round: r.round,
    attempt: r.attempt,
    agent: r.agent,
    runner: r.runner,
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
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
  };
}
