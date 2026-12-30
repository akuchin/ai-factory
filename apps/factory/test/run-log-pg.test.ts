import { randomUUID } from 'node:crypto';
import { githubIssueRef } from '../src/domain/task';
import { describe, expect, it, vi } from 'vitest';
import { type LogChunk, RunLogConflictError } from '../src/db/run-logs';
import { parseEvents, Redactor } from '../src/events/log';
import { RunLogWriter } from '../src/events/run-log-writer';
import { usePostgres } from './helpers/postgres';

const db = usePostgres();

let issue = 0;

async function newRun(state = 'running') {
  const number = ++issue;
  const ref = githubIssueRef(number, 't', `https://github.com/o/r/issues/${number}`);
  const task = await db.store.tasks.ensureTask('o/r', ref, `wf-${number}`, 'task', 'factory');
  const id = randomUUID();
  await db.store.runs.startRun({
    id,
    taskId: task.id,
    step: 'code',
    role: 'code',
    kind: 'agent',
    round: 0,
    prRound: 0,
    attempt: 1,
    agent: 'simulated',
    modelTier: 'standard',
    model: null,
    issueSnapshot: {},
  });
  await db.pool.query('update runs set state = $2 where id = $1', [id, state]);
  return id;
}

const chunk = (runId: string, firstSeq: number, lastSeq: number, writer = randomUUID()): LogChunk => ({
  runId,
  writer,
  firstSeq,
  lastSeq,
  lastStreamLine: lastSeq,
  finished: false,
  events: `${firstSeq}-${lastSeq}\n`,
});

describe.skipIf(!db.available)('run_log_chunks', () => {
  it('stores no known secret, and gives a NUL character back', async () => {
    const id = await newRun();
    const redactor = new Redactor(['T'], { T: 'ghp_secret_value_123' });
    const writer = new RunLogWriter(db.store.runLogs, { taskId: 1, runId: id, redactor });
    writer.emit('agent', { type: 'log', level: 'info', text: 'a\u0000b ghp_secret_value_123' });
    await writer.flush();
    const [stored] = await db.store.runLogs.read(id, 1);
    expect(stored?.events).not.toContain('ghp_secret_value_123');
    expect(parseEvents([stored?.events.trim() ?? ''])[0]).toMatchObject({ text: 'a\u0000b ***' });
  });

  it('accepts only the next chunk, and the same chunk of the same writer again', async () => {
    const id = await newRun();
    const own = chunk(id, 1, 3);
    await db.store.runLogs.append(own);
    await db.store.runLogs.append(own);
    for (const other of [chunk(id, 1, 3), chunk(id, 2, 5), chunk(id, 6, 7)])
      await expect(db.store.runLogs.append(other)).rejects.toBeInstanceOf(RunLogConflictError);
    expect((await db.store.runLogs.read(id, 1)).map((c) => c.events)).toEqual(['1-3\n']);
  });

  it('reads from the chunk that has the seq, and deletes only up to the last seq', async () => {
    const id = await newRun('succeeded');
    await db.store.runLogs.importLog(id, [chunk(id, 1, 2), chunk(id, 3, 4)]);
    await db.store.runLogs.importLog(id, [chunk(id, 1, 9)]);
    expect((await db.store.runLogs.read(id, 4)).map((c) => c.firstSeq)).toEqual([3]);
    expect(await db.store.runLogs.read(id, 5)).toEqual([]);
    expect(await db.store.runLogs.position(id)).toEqual({ lastSeq: 4, lastStreamLine: 4, finished: false });
    expect(await db.store.runLogs.status(id)).toEqual({ chunks: true, final: true });
    expect((await db.store.runLogs.runsWithNoEnd()).map((r) => r.runId)).toContain(id);
    expect((await db.store.runLogs.finishedRuns()).map((r) => r.runId)).not.toContain(id);
    expect(await db.store.runLogs.removeUpTo(id, 2)).toBe(false);
    expect(await db.store.runLogs.removeUpTo(id, 4)).toBe(true);
    expect(await db.store.runLogs.position(id)).toBeNull();
  });

  it('gives only the running and the detached runs as active', async () => {
    const states = ['running', 'detached', 'succeeded', 'failed', 'cancelled', 'interrupted'];
    const ids = new Map<string, string>();
    for (const state of states) ids.set(await newRun(state), state);
    const active = (await db.store.runLogs.activeRuns()).flatMap((r) => ids.get(r.runId) ?? []);
    expect(active.sort()).toEqual(['detached', 'running']);
  });

  it('keeps the pool usable after the database closes an idle connection', async () => {
    const { Store } = await import('../src/db/store');
    const url = (db.store.pool as unknown as { options: { connectionString: string } }).options.connectionString;
    const store = Store.connect(url);
    try {
      const { rows } = await store.pool.query('select pg_backend_pid() as pid');
      await db.pool.query('select pg_terminate_backend($1)', [rows[0].pid]);
      await vi.waitFor(() => expect(store.pool.totalCount).toBe(0));
      expect((await store.pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    } finally {
      await store.close();
    }
  });
});
