import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NO_POSTGRES, usePostgres } from './helpers/postgres';

const db = usePostgres();
const REPO = 'test/demo';
let nextIssue = 1;

const newTask = async (title = 'Task') => {
  const number = nextIssue++;
  const t = await db.store.ensureTask(
    REPO,
    { number, title, url: `https://github.com/${REPO}/issues/${number}` },
    `wf-${number}`,
  );
  return { ...t, number };
};
const stateLog = async (taskId: number) =>
  (
    await db.pool.query<{ state: string; step: string | null }>(
      'select state, step from task_state_log where task_id = $1 order by id',
      [taskId],
    )
  ).rows;
const finishedAt = async (taskId: number) =>
  (await db.pool.query<{ f: Date | null }>('select finished_at as f from tasks where id = $1', [taskId])).rows[0]!.f;
const set = (taskId: number, state: string, step: string | null, final = false) =>
  db.store.setTaskState(taskId, { state: state as 'coding', step, round: 0, final });

// The message of a skipped file is the name of the suite.
describe.skipIf(!db.available)(db.available ? 'Store on PostgreSQL' : NO_POSTGRES, () => {
  describe('setTaskState', () => {
    it('R19: two calls with the same state and step add one log row, a new step adds a second row', async () => {
      const t = await newTask();
      await set(t.id, 'coding', 'code');
      await set(t.id, 'coding', 'code');
      expect(await stateLog(t.id)).toEqual([{ state: 'coding', step: 'code' }]);
      await set(t.id, 'coding', 'fix');
      expect(await stateLog(t.id)).toEqual([
        { state: 'coding', step: 'code' },
        { state: 'coding', step: 'fix' },
      ]);
    });

    it('R19: final sets finished_at, a second final keeps it, and a call without final clears it', async () => {
      const t = await newTask();
      expect(await finishedAt(t.id)).toBeNull();
      await set(t.id, 'failed', null, true);
      const first = await finishedAt(t.id);
      expect(first).toBeInstanceOf(Date);
      await new Promise((r) => setTimeout(r, 20));
      await set(t.id, 'cancelled', null, true);
      expect((await finishedAt(t.id))!.getTime()).toBe(first!.getTime());
      await set(t.id, 'queued', null, false);
      expect(await finishedAt(t.id)).toBeNull();
    });
  });

  describe('Task dates', () => {
    it('T2: getTask gives createdAt and updatedAt as Date', async () => {
      const t = await newTask();
      const one = (await db.store.getTask(t.id))!;
      expect(one.createdAt).toBeInstanceOf(Date);
      expect(one.updatedAt).toBeInstanceOf(Date);
    });
  });

  describe('stepState', () => {
    const seq = async (states: string[]) => {
      const t = await newTask();
      for (const s of states) await set(t.id, s, null);
      const one = await db.store.getTask(t.id);
      const listed = (await db.store.listTasks()).find((x) => x.id === t.id);
      expect(listed!.stepState).toBe(one!.stepState);
      return one!.stepState;
    };

    it('R4: the last working state before failed', async () => {
      expect(await seq(['queued', 'spec_running', 'spec_review', 'coding', 'reviewing', 'failed'])).toBe('reviewing');
    });

    it('R5: stopped, failed and cancelled rows are skipped', async () => {
      expect(await seq(['queued', 'coding', 'stopped', 'coding', 'failed', 'cancelled'])).toBe('coding');
    });

    it('R3: a task with only a failed row has no step state', async () => {
      expect(await seq(['failed'])).toBeNull();
    });
  });

  describe('ensureTask', () => {
    it('R20: the first call creates a queued task, the second gives the same ID and a new title with no sequence value', async () => {
      const number = nextIssue++;
      const issue = { number, title: 'First title', url: `https://github.com/${REPO}/issues/${number}` };
      const a = await db.store.ensureTask(REPO, issue, `wf-${number}`);
      expect(a.workflowStarted).toBe(false);
      expect((await db.store.getTask(a.id))!.state).toBe('queued');

      const b = await db.store.ensureTask(REPO, { ...issue, title: 'Second title' }, `wf-${number}`);
      expect(b.id).toBe(a.id);
      expect((await db.store.getTask(a.id))!.title).toBe('Second title');

      const c = await newTask();
      expect(c.id).toBe(a.id + 1);
    });

    it('T6: notifies on insert and on a new title, not on the same title', async () => {
      const spy = vi.spyOn(db.store, 'notify');
      try {
        const number = nextIssue++;
        const issue = { number, title: 'T', url: `https://github.com/${REPO}/issues/${number}` };
        await db.store.ensureTask(REPO, issue, `wf-${number}`);
        expect(spy).toHaveBeenCalledTimes(1);
        await db.store.ensureTask(REPO, issue, `wf-${number}`);
        expect(spy).toHaveBeenCalledTimes(1);
        await db.store.ensureTask(REPO, { ...issue, title: 'New' }, `wf-${number}`);
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('finishRun', () => {
    const start = async (taskId: number, model: string | null) => {
      const id = randomUUID();
      await db.store.startRun({
        id,
        taskId,
        step: 'code',
        role: 'code',
        round: 0,
        attempt: 1,
        agent: 'simulated',
        modelTier: 'base',
        model,
        issueSnapshot: { title: 'x' },
        logPath: `/tmp/${id}.jsonl`,
      });
      return id;
    };
    const runRow = async (id: string) => (await db.pool.query('select * from runs where id = $1', [id])).rows[0];
    const taskRow = async (id: number) => (await db.pool.query('select * from tasks where id = $1', [id])).rows[0];
    const finish = {
      state: 'succeeded' as const,
      summary: 'Done.',
      findings: [{ source: 'review' as const, severity: 'minor' as const, title: 'A note' }],
      usage: { costUsd: 1.5, inputTokens: 100, outputTokens: 20, cacheReadTokens: 7 },
      durationMs: 4000,
      evidence: '| a | b |',
    };

    it('R21: saves the result of the run and adds the usage to the task', async () => {
      const t = await newTask();
      const id = await start(t.id, 'model-a');
      await db.store.finishRun(id, finish);
      const run = await runRow(id);
      expect(run).toMatchObject({
        state: 'succeeded',
        summary: 'Done.',
        evidence: '| a | b |',
        cost_usd: 1.5,
        model: 'model-a',
      });
      expect(Number(run.input_tokens)).toBe(100);
      expect(Number(run.output_tokens)).toBe(20);
      expect(Number(run.cache_read_tokens)).toBe(7);
      expect(run.findings).toEqual(finish.findings);
      expect(run.finished_at).toBeInstanceOf(Date);
      const task = await taskRow(t.id);
      expect(task.cost_usd).toBe(1.5);
      expect(Number(task.run_ms)).toBe(4000);
      expect(Number(task.input_tokens)).toBe(100);
      expect(Number(task.output_tokens)).toBe(20);
    });

    it('R21: a model from the agent replaces the model of the start', async () => {
      const t = await newTask();
      const id = await start(t.id, 'model-a');
      await db.store.finishRun(id, { ...finish, model: 'model-b' });
      expect((await runRow(id)).model).toBe('model-b');
    });

    it('R21: a second call for the same run changes nothing and the task totals stay', async () => {
      const t = await newTask();
      const id = await start(t.id, null);
      await db.store.finishRun(id, finish);
      await db.store.finishRun(id, {
        ...finish,
        state: 'failed',
        summary: 'Other.',
        usage: { costUsd: 9, inputTokens: 9, outputTokens: 9, cacheReadTokens: 9 },
        durationMs: 9000,
      });
      expect(await runRow(id)).toMatchObject({ state: 'succeeded', summary: 'Done.', cost_usd: 1.5 });
      const task = await taskRow(t.id);
      expect(task.cost_usd).toBe(1.5);
      expect(Number(task.run_ms)).toBe(4000);
      expect(Number(task.input_tokens)).toBe(100);
    });
  });
});
