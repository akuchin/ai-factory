import type pg from 'pg';
import type { Finding, RunDto, RunKind, RunState, StepRole, Usage } from '@ai-factory/shared';
import { iso } from '../util';
import { firstRow, transaction } from './sql';
import type { Changes } from './changes';

export const STOPPED_RUN_ERROR = 'The factory stopped during the run.';

export interface NewRun {
  id: string;
  taskId: number;
  step: string;
  role: StepRole;
  kind: RunKind;
  round: number;
  prRound: number;
  attempt: number;
  agent: string;
  modelTier: string;
  model: string | null;
  issueSnapshot: unknown;
  logPath: string;
}

interface RunRow {
  id: string;
  task_id: number;
  step: string;
  role: StepRole;
  kind: RunKind;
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
  needed_repos: string[] | null;
  log_path: string;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  started_at: Date;
  finished_at: Date | null;
}

function toRun(r: RunRow): RunDto {
  return {
    id: r.id,
    taskId: r.task_id,
    step: r.step,
    role: r.role,
    kind: r.kind,
    round: r.round,
    prRound: r.pr_round,
    attempt: r.attempt,
    agent: r.agent,
    modelTier: r.model_tier ?? null,
    model: r.model ?? null,
    runner: r.runner,
    waitingFor: r.state === 'detached' ? 'waiting for reconnect' : (r.waiting_for ?? null),
    state: r.state,
    summary: r.summary,
    error: r.error,
    findings: r.findings,
    evidence: r.evidence ?? null,
    neededRepos: r.needed_repos ?? null,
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

export class RunRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async markInterrupted(taskId: number, step: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ log_path: string }>(
      `update runs set state = 'interrupted', finished_at = now(), error = $3
       where task_id = $1 and step = $2 and state in ('running', 'detached') returning id, log_path`,
      [taskId, step, STOPPED_RUN_ERROR],
    );
    if (rows.length) await this.changes.notify('tasks');
    return rows.map((r) => r.log_path);
  }

  async markAllDetached(): Promise<{ id: string; runner: string | null }[]> {
    await this.pool.query(`update runs set state = 'detached' where state = 'running'`);
    const { rows } = await this.pool.query<{ id: string; runner: string | null }>(
      `select id, runner from runs where state = 'detached'`,
    );
    if (rows.length) await this.changes.notify('tasks');
    return rows;
  }

  async detachRun(runId: string): Promise<void> {
    await this.pool.query(`update runs set state = 'detached' where id = $1 and state = 'running'`, [runId]);
    await this.changes.notify('tasks');
  }

  async claimDetached(runId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update runs set state = 'running' where id = $1 and state in ('detached', 'running')`,
      [runId],
    );
    if (rowCount) await this.changes.notify('tasks');
    return rowCount === 1;
  }

  async findReconnectRun(taskId: number, step: string): Promise<RunDto | null> {
    const { rows } = await this.pool.query<RunRow>(
      `select * from runs where task_id = $1 and step = $2 and state in ('detached', 'running') and runner is not null
       order by started_at desc limit 1`,
      [taskId, step],
    );
    return rows[0] ? toRun(rows[0]) : null;
  }

  async expireDetached(): Promise<{ id: string; runner: string | null; logPath: string }[]> {
    const { rows } = await this.pool.query<{ id: string; runner: string | null; log_path: string }>(
      `update runs set state = 'interrupted', finished_at = now(), error = $1
       where state = 'detached' returning id, runner, log_path`,
      [STOPPED_RUN_ERROR],
    );
    if (rows.length) await this.changes.notify('tasks');
    return rows.map((r) => ({ id: r.id, runner: r.runner, logPath: r.log_path }));
  }

  async hasSpecRunner(taskId: number): Promise<boolean> {
    const { rows } = await this.pool.query(
      `select 1 from runs where task_id = $1 and role = 'spec' and runner is not null limit 1`,
      [taskId],
    );
    return rows.length > 0;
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
         id, task_id, step, role, round, attempt, agent, model_tier, model, state, issue_snapshot, log_path, pr_round, kind
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10, $11, $12, $13)`,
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
        r.kind,
      ],
    );
    await this.changes.notify('tasks');
  }

  async setRunRunner(runId: string, runner: string): Promise<void> {
    await this.pool.query('update runs set runner = $2 where id = $1', [runId, runner]);
    await this.changes.notify('tasks');
  }

  async setRunWaitingFor(runId: string, text: string | null): Promise<void> {
    await this.pool.query('update runs set waiting_for = $2 where id = $1', [runId, text]);
    await this.changes.notify('tasks');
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
      model?: string;
      neededRepos?: string[];
    },
  ): Promise<void> {
    await transaction(this.pool, async (client) => {
      const { rows } = await client.query<{ task_id: number }>(
        `update runs set state = $2, summary = $3, error = $4, findings = $5, cost_usd = $6, input_tokens = $7,
           output_tokens = $8, cache_read_tokens = $9, evidence = $10, model = coalesce($11, model), needed_repos = $12, finished_at = now()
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
          f.neededRepos ? JSON.stringify(f.neededRepos) : null,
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
    await this.changes.notify('tasks');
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
    await this.changes.notify('tasks');
    return firstRow(rows, 'Insert of a checkpoint').version;
  }

  async checkpointVersion(taskId: number): Promise<number> {
    const { rows } = await this.pool.query<{ v: number }>(
      'select coalesce(max(version), 0) v from checkpoints where task_id = $1',
      [taskId],
    );
    return firstRow(rows, 'Max checkpoint version').v;
  }
}
