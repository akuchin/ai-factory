import type pg from 'pg';
import type { RunState, Usage } from '@ai-factory/shared';
import { type RunRow, toRun } from './runs';

const APPEND_QUERY_MS = 10_000;
const PAGE_CHUNKS = 8;

export interface LogChunk {
  runId: string;
  firstSeq: number;
  lastSeq: number;
  lastStreamLine: number;
  finished: boolean;
  writer: string;
  events: string;
}

export interface LogPosition {
  lastSeq: number;
  lastStreamLine: number;
  finished: boolean;
}

export type StoredChunk = Pick<LogChunk, 'firstSeq' | 'lastSeq' | 'events'>;

export interface LoggedRun {
  runId: string;
  taskId: number;
}

export interface RunWithNoEnd extends LoggedRun {
  state: Exclude<RunState, 'running' | 'detached'>;
  usage: Usage;
  error: string | null;
  durationMs: number;
}

export class RunLogConflictError extends Error {
  constructor(runId: string) {
    super(`A different writer changed the log of the run ${runId}.`);
    this.name = 'RunLogConflictError';
  }
}

type Query = (text: string, values?: unknown[]) => Promise<pg.QueryResult>;

const INSERT = `insert into run_log_chunks (run_id, first_seq, last_seq, last_stream_line, finished, writer, events)
  values ($1, $2, $3, $4, $5, $6, $7)`;

const valuesOf = (c: LogChunk) => [c.runId, c.firstSeq, c.lastSeq, c.lastStreamLine, c.finished, c.writer, c.events];

const lastSeqOf = async (query: Query, runId: string): Promise<number | null> =>
  (await query('select max(last_seq) as last from run_log_chunks where run_id = $1', [runId])).rows[0].last;

export class RunLogRepository {
  constructor(private readonly pool: pg.Pool) {}

  private async locked<T>(runId: string, work: (query: Query) => Promise<T>, queryMs?: number): Promise<T> {
    const client = await this.pool.connect();
    const ignore = () => undefined;
    client.on('error', ignore);
    const query: Query = (text, values) => client.query({ text, values, query_timeout: queryMs } as pg.QueryConfig);
    let failure: Error | undefined;
    try {
      await query('begin');
      await query('select 1 from runs where id = $1 for no key update', [runId]);
      const result = await work(query);
      await query('commit');
      return result;
    } catch (err) {
      failure = err as Error;
      if (err instanceof RunLogConflictError) {
        await query('rollback');
        failure = undefined;
      }
      throw err;
    } finally {
      client.off('error', ignore);
      client.release(failure);
    }
  }

  async append(chunk: LogChunk): Promise<void> {
    await this.locked(
      chunk.runId,
      async (query) => {
        const last = (await lastSeqOf(query, chunk.runId)) ?? 0;
        if (chunk.firstSeq === last + 1) return void (await query(INSERT, valuesOf(chunk)));
        const { rowCount } = await query(
          'select 1 from run_log_chunks where run_id = $1 and first_seq = $2 and last_seq = $3 and writer = $4',
          [chunk.runId, chunk.firstSeq, chunk.lastSeq, chunk.writer],
        );
        if (!rowCount) throw new RunLogConflictError(chunk.runId);
      },
      APPEND_QUERY_MS,
    );
  }

  async position(runId: string): Promise<LogPosition | null> {
    const { rows } = await this.pool.query(
      `select max(last_seq) as last, max(last_stream_line) as line, bool_or(finished) as finished
       from run_log_chunks where run_id = $1`,
      [runId],
    );
    const r = rows[0];
    return r.last === null ? null : { lastSeq: r.last, lastStreamLine: r.line, finished: r.finished };
  }

  async read(runId: string, fromSeq: number): Promise<StoredChunk[]> {
    const { rows } = await this.pool.query(
      `select first_seq, last_seq, events from run_log_chunks
       where run_id = $1 and last_seq >= $2 and first_seq >= coalesce(
         (select max(first_seq) from run_log_chunks where run_id = $1 and first_seq <= $2), $2)
       order by first_seq limit $3`,
      [runId, fromSeq, PAGE_CHUNKS],
    );
    return rows.map((r) => ({ firstSeq: r.first_seq, lastSeq: r.last_seq, events: r.events }));
  }

  async status(runId: string): Promise<{ chunks: boolean; final: boolean }> {
    const { rows } = await this.pool.query(
      `select exists(select 1 from run_log_chunks where run_id = runs.id) as chunks,
         state not in ('running', 'detached') as final from runs where id = $1`,
      [runId],
    );
    return rows[0] ?? { chunks: false, final: true };
  }

  async removeUpTo(runId: string, lastSeq: number): Promise<boolean> {
    return this.locked(runId, async (query) => {
      if ((await lastSeqOf(query, runId)) !== lastSeq) return false;
      await query('delete from run_log_chunks where run_id = $1', [runId]);
      return true;
    });
  }

  async importLog(runId: string, chunks: LogChunk[]): Promise<void> {
    await this.locked(runId, async (query) => {
      if ((await lastSeqOf(query, runId)) !== null) return;
      for (const chunk of chunks) await query(INSERT, valuesOf(chunk));
    });
  }

  async activeRuns(): Promise<LoggedRun[]> {
    const { rows } = await this.pool.query(`select id, task_id from runs where state in ('running', 'detached')`);
    return rows.map((r) => ({ runId: r.id, taskId: r.task_id }));
  }

  async finishedRuns(): Promise<LoggedRun[]> {
    const { rows } = await this.pool.query(
      `select id, task_id from runs
       where exists (select 1 from run_log_chunks c where c.run_id = runs.id and c.finished)
       order by finished_at`,
    );
    return rows.map((r) => ({ runId: r.id, taskId: r.task_id }));
  }

  async runsWithNoEnd(): Promise<RunWithNoEnd[]> {
    const { rows } = await this.pool.query(
      `select * from runs
       where state not in ('running', 'detached')
         and exists (select 1 from run_log_chunks c where c.run_id = runs.id)
         and not exists (select 1 from run_log_chunks c where c.run_id = runs.id and c.finished)`,
    );
    return rows.map((r) => {
      const run = toRun(r as RunRow);
      return {
        runId: run.id,
        taskId: run.taskId,
        state: run.state as RunWithNoEnd['state'],
        usage: run.usage,
        error: r.error,
        durationMs: r.duration_ms ?? 0,
      };
    });
  }
}
