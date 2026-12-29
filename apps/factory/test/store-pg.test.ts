import { startedOnboarding } from '../src/domain/onboarding';
import type { NewApiToken } from '../src/db/api-tokens';
import { STOPPED_RUN_ERROR } from '../src/db/runs';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { MigrationError, migrate, migrationFiles, migrationStatus } from '../src/db/migrations';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FINISHED_STATES, type RunKind } from '@ai-factory/shared';
import type { FinishedFilter } from '../src/db/tasks';
import { githubIssueRef } from '../src/domain/task';
import { NO_POSTGRES, usePostgres } from './helpers/postgres';

const db = usePostgres();
const REPO = 'test/demo';
let nextIssue = 1;

const newTask = async (title = 'Task') => {
  const number = nextIssue++;
  const t = await db.store.tasks.ensureTask(
    REPO,
    githubIssueRef(number, title, `https://github.com/${REPO}/issues/${number}`),
    `wf-${number}`,
    'task',
    'factory',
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
  db.store.tasks.setTaskState(taskId, { state: state as 'coding', step, round: 0, final });

const start = async (taskId: number, model: string | null = null) => {
  const id = randomUUID();
  await db.store.runs.startRun({
    id,
    taskId,
    step: 'code',
    role: 'code',
    kind: 'agent',
    round: 0,
    prRound: 0,
    attempt: 1,
    agent: 'simulated',
    modelTier: 'base',
    model,
    issueSnapshot: { title: 'x' },
    logPath: `/tmp/${id}.jsonl`,
  });
  return id;
};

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
      expect(await finishedAt(t.id)).toBeInstanceOf(Date);
      const first = new Date('2026-01-01T00:00:00.000Z');
      await db.pool.query('update tasks set finished_at = $2 where id = $1', [t.id, first]);
      await set(t.id, 'cancelled', null, true);
      expect(await finishedAt(t.id)).toEqual(first);
      await set(t.id, 'queued', null, false);
      expect(await finishedAt(t.id)).toBeNull();
    });
  });

  describe('syncLabelPresence', () => {
    const labelPresent = async (id: number) =>
      (await db.pool.query<{ l: boolean }>('select label_present as l from tasks where id = $1', [id])).rows[0]!.l;

    it.each(['merged', 'pr_ready'])('T2: keeps the mark of a %s task', async (state) => {
      const t = await newTask();
      await set(t.id, state, null);
      await db.store.tasks.syncLabelPresence(REPO, 'github', []);
      expect(await labelPresent(t.id)).toBe(true);
    });

    it('keeps a Jira task row with a null number and syncs it by key', async () => {
      const jira = { tracker: 'jira' as const, key: 'PROJ-7', number: null, title: 'J', url: 'u' };
      const t = await db.store.tasks.ensureTask(REPO, jira, 'task:jira:PROJ-7', 'task', 'factory');
      await set(t.id, 'coding', null);
      await db.store.tasks.syncLabelPresence(REPO, 'github', []);
      expect(await labelPresent(t.id)).toBe(true);
      await db.store.tasks.syncLabelPresence(REPO, 'jira', []);
      expect(await labelPresent(t.id)).toBe(false);
      await db.store.tasks.syncLabelPresence(REPO, 'jira', ['PROJ-7']);
      expect(await labelPresent(t.id)).toBe(true);
      await db.store.tasks.markWorkflowStarted(t.id);
      const left = await db.store.tasks.tasksWithoutPr(REPO, 'jira', []);
      expect(left.map((x) => x.key)).toContain('PROJ-7');
      expect((await db.store.tasks.tasksWithoutPr(REPO, 'jira', ['PROJ-7'])).map((x) => x.key)).not.toContain('PROJ-7');
    });

    it.each(['coding', 'stopped', 'failed'])('T3: updates the mark of a %s task', async (state) => {
      const t = await newTask();
      await set(t.id, state, null);
      await db.store.tasks.syncLabelPresence(REPO, 'github', []);
      expect(await labelPresent(t.id)).toBe(false);
      await db.store.tasks.syncLabelPresence(REPO, 'github', [String(t.number)]);
      expect(await labelPresent(t.id)).toBe(true);
    });
  });

  describe('Translations', () => {
    it('saves and reads translations, and a second save of the same key does not fail', async () => {
      const h = `t${Date.now()}`;
      await db.store.spec.saveTranslations('ru', 'simulated', [{ hash: `${h}a`, text: '[ru] a' }]);
      await db.store.spec.saveTranslations('ru', 'other', [
        { hash: `${h}a`, text: 'changed' },
        { hash: `${h}b`, text: '[ru] b' },
      ]);
      const got = await db.store.spec.getTranslations('ru', [`${h}a`, `${h}b`, `${h}c`]);
      expect([...got]).toEqual([
        [`${h}a`, '[ru] a'],
        [`${h}b`, '[ru] b'],
      ]);
      expect((await db.store.spec.getTranslations('ru', [])).size).toBe(0);
    });
  });

  describe('active run', () => {
    it('is the baseline run only while the task is in the step baseline', async () => {
      const t = await newTask();
      const spec = await start(t.id);
      const baseline = randomUUID();
      await db.store.runs.startRun({
        id: baseline,
        taskId: t.id,
        step: 'base-commit',
        role: 'code',
        kind: 'baseline',
        round: 0,
        prRound: 0,
        attempt: 1,
        agent: 'simulated',
        modelTier: 'base',
        model: null,
        issueSnapshot: { title: 'x' },
        logPath: `/tmp/${baseline}.jsonl`,
      });
      await set(t.id, 'spec_running', 'spec');
      expect((await db.store.tasks.getTask(t.id))?.activeRunId).toBe(spec);
      await set(t.id, 'coding', 'baseline');
      expect((await db.store.tasks.getTask(t.id))?.activeRunId).toBe(baseline);
    });
  });

  describe('flowFacts', () => {
    it('counts a sync run as a code run and leaves out a baseline run, by the kind', async () => {
      const t = await newTask();
      const add = async (kind: RunKind, step: string, round: number) => {
        const id = randomUUID();
        await db.store.runs.startRun({
          id,
          taskId: t.id,
          step,
          role: 'code',
          kind,
          round,
          prRound: 0,
          attempt: 1,
          agent: 'simulated',
          modelTier: 'base',
          model: null,
          issueSnapshot: { title: 'x' },
          logPath: `/tmp/${id}.jsonl`,
        });
      };
      await add('agent', 'code', 1);
      await add('sync', 'merge-check', 2);
      await add('baseline', 'base-commit', 3);
      await db.pool.query('update tasks set pr_merged_at = now() where id = $1', [t.id]);
      const facts = await db.store.reports.flowFacts(
        [REPO],
        new Date(Date.now() - 60_000),
        new Date(Date.now() + 60_000),
      );
      expect(facts.codeRuns.filter((r) => r.taskId === t.id).map((r) => r.round)).toEqual([1, 2]);
    });
  });

  describe('Task dates', () => {
    it('T2: getTask gives createdAt and updatedAt as Date', async () => {
      const t = await newTask();
      const one = (await db.store.tasks.getTask(t.id))!;
      expect(one.createdAt).toBeInstanceOf(Date);
      expect(one.updatedAt).toBeInstanceOf(Date);
    });
  });

  describe('stepState', () => {
    const seq = async (states: string[]) => {
      const t = await newTask();
      for (const s of states) await set(t.id, s, null);
      const one = await db.store.tasks.getTask(t.id);
      const live = await db.store.tasks.listLiveTasks([REPO]);
      const finished = await db.store.tasks.finishedTasks(
        { repos: [REPO], repo: null, text: null, states: FINISHED_STATES },
        { offset: 0, limit: 100 },
      );
      const listed = [...live, ...finished].find((x) => x.id === t.id);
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
      const issue = githubIssueRef(number, 'First title', `https://github.com/${REPO}/issues/${number}`);
      const a = await db.store.tasks.ensureTask(REPO, issue, `wf-${number}`, 'task', 'factory');
      expect(a.workflowStarted).toBe(false);
      expect((await db.store.tasks.getTask(a.id))!.state).toBe('queued');

      const b = await db.store.tasks.ensureTask(
        REPO,
        { ...issue, title: 'Second title' },
        `wf-${number}`,
        'task',
        'factory',
      );
      expect(b.id).toBe(a.id);
      expect((await db.store.tasks.getTask(a.id))!.title).toBe('Second title');

      const c = await newTask();
      expect(c.id).toBe(a.id + 1);
    });

    it('R5: targetBranch is null at first, setTargetBranch saves it, startedTaskExists follows the start', async () => {
      const t = await newTask();
      const key = String(t.number);
      expect((await db.store.tasks.getTask(t.id))!.targetBranch).toBeNull();
      await db.store.tasks.setTargetBranch(t.id, 'de-master');
      expect((await db.store.tasks.getTask(t.id))!.targetBranch).toBe('de-master');
      expect(await db.store.tasks.startedTaskExists(REPO, 'github', key)).toBe(false);
      await db.store.tasks.markWorkflowStarted(t.id);
      expect(await db.store.tasks.startedTaskExists(REPO, 'github', key)).toBe(true);
    });

    it('T6: notifies on insert and on a new title, not on the same title', async () => {
      const spy = vi.spyOn(db.store.changes, 'notify');
      try {
        const number = nextIssue++;
        const issue = githubIssueRef(number, 'T', `https://github.com/${REPO}/issues/${number}`);
        await db.store.tasks.ensureTask(REPO, issue, `wf-${number}`, 'task', 'factory');
        expect(spy).toHaveBeenCalledTimes(1);
        await db.store.tasks.ensureTask(REPO, issue, `wf-${number}`, 'task', 'factory');
        expect(spy).toHaveBeenCalledTimes(1);
        await db.store.tasks.ensureTask(REPO, { ...issue, title: 'New' }, `wf-${number}`, 'task', 'factory');
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });

    it('saves the tracker and the key of a Jira issue, and a story copies them', async () => {
      const jira = {
        tracker: 'jira' as const,
        key: `PROJ-${nextIssue++}`,
        number: null,
        title: 'J',
        url: 'https://j/browse/P',
      };
      const a = await db.store.tasks.ensureTask(REPO, jira, `task:jira:${jira.key}`, 'epic', 'factory');
      const b = await db.store.tasks.ensureTask(
        REPO,
        { ...jira, title: 'J2' },
        `task:jira:${jira.key}`,
        'epic',
        'factory',
      );
      expect(b.id).toBe(a.id);
      expect(await db.store.tasks.getTask(a.id)).toMatchObject({
        tracker: 'jira',
        issueKey: jira.key,
        issueNumber: null,
        title: 'J2',
      });
      const [story] = await db.store.stories.upsertStories(
        a.id,
        [{ key: 's1', title: 'S', body: 'b', acceptance: [], dependsOn: [], areas: [] }],
        { baseBranch: 'x', workflowId: (k: string) => `wf-${jira.key}/${k}` },
      );
      expect(await db.store.tasks.getTask(story!.taskId)).toMatchObject({
        tracker: 'jira',
        issueKey: jira.key,
        issueNumber: null,
      });
    });

    it('gives a GitHub task the tracker github and the number as the key', async () => {
      const t = await newTask();
      expect(await db.store.tasks.getTask(t.id)).toMatchObject({
        tracker: 'github',
        issueKey: String(t.number),
        issueNumber: t.number,
      });
    });

    it('refuses a GitHub row with no number and a Jira row with a number', async () => {
      const t = await newTask();
      await expect(db.pool.query('update tasks set issue_number = null where id = $1', [t.id])).rejects.toThrow();
      await expect(db.pool.query("update tasks set tracker = 'jira' where id = $1", [t.id])).rejects.toThrow();
    });
  });

  describe('finishRun', () => {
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
      await db.store.runs.finishRun(id, finish);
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
      await db.store.runs.finishRun(id, { ...finish, model: 'model-b' });
      expect((await runRow(id)).model).toBe('model-b');
    });

    it('R21: a second call for the same run changes nothing and the task totals stay', async () => {
      const t = await newTask();
      const id = await start(t.id, null);
      await db.store.runs.finishRun(id, finish);
      await db.store.runs.finishRun(id, {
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

  describe('runs after a restart of the factory', () => {
    const at = (id: string, state: string, runner: string | null, startedAt = '2026-01-01T00:00:00Z') =>
      db.pool.query('update runs set state = $2, runner = $3, started_at = $4 where id = $1', [
        id,
        state,
        runner,
        startedAt,
      ]);
    const runIn = async (taskId: number, state: string, runner: string | null = 'r1', startedAt?: string) => {
      const id = await start(taskId);
      await at(id, state, runner, startedAt);
      return id;
    };
    const stateOf = async (id: string) => (await db.store.runs.getRun(id))?.state;

    it('detaches all the running runs, and gives also the ones that were detached before', async () => {
      const t = await newTask();
      const running = await runIn(t.id, 'running');
      const detached = await runIn(t.id, 'detached', null);
      const done = await runIn(t.id, 'succeeded');
      const got = await db.store.runs.markAllDetached();
      expect(got).toEqual(
        expect.arrayContaining([
          { id: running, runner: 'r1' },
          { id: detached, runner: null },
        ]),
      );
      expect(got.map((r) => r.id)).not.toContain(done);
      expect(await stateOf(running)).toBe('detached');
      expect(await stateOf(done)).toBe('succeeded');
    });

    it.each([
      ['running', 'detached'],
      ['succeeded', 'succeeded'],
      ['interrupted', 'interrupted'],
    ])('detachRun changes a run in %s to %s', async (before, after) => {
      const id = await runIn((await newTask()).id, before);
      await db.store.runs.detachRun(id);
      expect(await stateOf(id)).toBe(after);
    });

    it.each([
      ['detached', true, 'running'],
      ['running', true, 'running'],
      ['interrupted', false, 'interrupted'],
      ['succeeded', false, 'succeeded'],
    ])('a claim of a run in %s gives %s', async (before, claimed, after) => {
      const t = await newTask();
      const id = await runIn(t.id, before);
      const other = await runIn(t.id, 'detached');
      expect(await db.store.runs.claimDetached(id)).toBe(claimed);
      expect(await stateOf(id)).toBe(after);
      expect(await stateOf(other)).toBe('detached');
    });

    it('a claim of an unknown run gives false', async () => {
      expect(await db.store.runs.claimDetached(randomUUID())).toBe(false);
    });

    it('finds the newest run of the step that has a runner and did not end', async () => {
      const t = await newTask();
      expect(await db.store.runs.findReconnectRun(t.id, 'code')).toBeNull();
      await runIn(t.id, 'detached', 'r1', '2026-01-01T00:00:00Z');
      const newest = await runIn(t.id, 'detached', 'r2', '2026-01-02T00:00:00Z');
      await runIn(t.id, 'detached', null, '2026-01-03T00:00:00Z');
      await runIn(t.id, 'interrupted', 'r3', '2026-01-04T00:00:00Z');
      await runIn((await newTask()).id, 'detached', 'r4', '2026-01-05T00:00:00Z');
      expect(await db.store.runs.findReconnectRun(t.id, 'code')).toMatchObject({ id: newest, runner: 'r2' });
      expect(await db.store.runs.findReconnectRun(t.id, 'review')).toBeNull();
    });

    it('interrupts the detached runs that nobody claimed, and no other run', async () => {
      const t = await newTask();
      const lost = await runIn(t.id, 'detached');
      const claimed = await runIn(t.id, 'detached');
      await db.store.runs.claimDetached(claimed);
      const expired = await db.store.runs.expireDetached();
      expect(expired).toContainEqual({ id: lost, runner: 'r1', logPath: `/tmp/${lost}.jsonl` });
      expect(expired.map((r) => r.id)).not.toContain(claimed);
      expect(await db.store.runs.getRun(lost)).toMatchObject({
        state: 'interrupted',
        error: STOPPED_RUN_ERROR,
        finishedAt: expect.any(String),
      });
      expect(await db.store.runs.getRun(claimed)).toMatchObject({ state: 'running', finishedAt: null });
      expect((await db.store.runs.expireDetached()).map((r) => r.id)).not.toContain(lost);
    });

    it('interrupts the open runs of one step of one task before a new attempt', async () => {
      const [t, other] = [await newTask(), await newTask()];
      const open = [await runIn(t.id, 'running'), await runIn(t.id, 'detached')];
      const done = await runIn(t.id, 'succeeded');
      const stranger = await runIn(other.id, 'running');
      expect(await db.store.runs.markInterrupted(t.id, 'review')).toEqual([]);
      expect((await db.store.runs.markInterrupted(t.id, 'code')).sort()).toEqual(
        open.map((id) => `/tmp/${id}.jsonl`).sort(),
      );
      expect(await Promise.all([...open, done, stranger].map(stateOf))).toEqual([
        'interrupted',
        'interrupted',
        'succeeded',
        'running',
      ]);
    });

    it('gives the outcomes of the earlier runs of the step in the order of their start', async () => {
      const t = await newTask();
      await runIn(t.id, 'succeeded', null, '2026-01-03T00:00:00Z');
      await runIn(t.id, 'failed', null, '2026-01-01T00:00:00Z');
      await runIn(t.id, 'interrupted', null, '2026-01-02T00:00:00Z');
      await runIn((await newTask()).id, 'running');
      expect(await db.store.runs.previousOutcomes(t.id, 'code')).toEqual(['failed', 'interrupted', 'succeeded']);
      expect(await db.store.runs.previousOutcomes(t.id, 'review')).toEqual([]);
    });
  });

  describe('screenshots', () => {
    it('keeps the first address of an image and expires a story with its epic', async () => {
      await db.store.screenshots.save('o/a', 'h', 'first');
      await db.store.screenshots.save('o/a', 'h', 'second');
      expect(await db.store.screenshots.url('o/a', 'h')).toBe('first');
      expect(await db.store.screenshots.url('o/b', 'h')).toBeNull();
      const [old, open, epic, story] = [await newTask(), await newTask(), await newTask(), await newTask()];
      const finish = 'update tasks set finished_at = $2, epic_id = $3, story_key = $4 where id = $1';
      await db.pool.query(finish, [old.id, '2020-01-01', null, '']);
      await db.pool.query(finish, [story.id, '2020-01-01', epic.id, 's1']);
      const expired = await db.store.screenshots.expiredTasks([old.id, open.id, story.id], new Date('2021-01-01'));
      expect(expired).toEqual([old.id]);
    });
  });

  describe('checkpoints', () => {
    it('counts the versions of each task and gives the bytes of the last one', async () => {
      const [a, b] = [await newTask(), await newTask()];
      const run = await start(a.id);
      expect(await db.store.runs.latestCheckpoint(a.id)).toBeNull();
      expect(await db.store.runs.checkpointVersion(a.id)).toBe(0);
      expect(await db.store.runs.saveCheckpoint(a.id, run, new Uint8Array([1]))).toBe(1);
      expect(await db.store.runs.saveCheckpoint(a.id, run, new Uint8Array([0, 255, 10]))).toBe(2);
      expect(await db.store.runs.saveCheckpoint(b.id, await start(b.id), new Uint8Array([7]))).toBe(1);
      expect(await db.store.runs.latestCheckpoint(a.id)).toEqual({ version: 2, content: new Uint8Array([0, 255, 10]) });
      expect(await db.store.runs.checkpointVersion(a.id)).toBe(2);
    });
  });

  describe('spec versions', () => {
    it('R18: saveSpec counts the versions of one task and starts again at 1 for another task', async () => {
      const a = await newTask();
      const b = await newTask();
      const runA = await start(a.id);
      const runB = await start(b.id);
      expect(await db.store.spec.saveSpec(a.id, runA, 'one')).toBe(1);
      expect(await db.store.spec.saveSpec(a.id, runA, 'two', { baseSha: 'abc' })).toBe(2);
      expect(await db.store.spec.saveSpec(b.id, runB, 'other')).toBe(1);
      expect(await db.store.spec.latestSpec(a.id)).toEqual({ version: 2, content: 'two' });
      expect(await db.store.spec.latestSpec(b.id)).toEqual({ version: 1, content: 'other' });
    });

    it('R18: getSpecVersion gives a row, or null', async () => {
      const t = await newTask();
      const run = await start(t.id);
      await db.store.spec.saveSpec(t.id, run, 'text', { baseSha: 'abc' });
      expect(await db.store.spec.getSpecVersion(t.id, 1)).toMatchObject({
        version: 1,
        content: 'text',
        baseSha: 'abc',
        runId: run,
        mermaidErrors: [],
      });
      expect(await db.store.spec.getSpecVersion(t.id, 2)).toBeNull();
    });

    it('keeps the questions of a version, and a new answer replaces the old answer to the same question', async () => {
      const t = await newTask();
      const run = await start(t.id);
      const q = { id: 'q1', question: 'Which format?', options: ['JSON', 'YAML'], recommended: 0 };
      await db.store.spec.saveSpec(t.id, run, 'old');
      await db.store.spec.saveSpec(t.id, run, 'new', { questions: [q] });
      expect((await db.store.spec.getSpecVersion(t.id, 1))?.questions).toBeNull();
      await db.store.spec.saveAnswers(t.id, 2, [{ questionId: 'q1', choice: 0, text: null, by: 'default' }]);
      await db.store.spec.saveAnswers(t.id, 2, [{ questionId: 'q1', choice: 1, text: null, by: 'person' }]);
      expect(await db.store.spec.getSpecVersion(t.id, 2)).toMatchObject({
        questions: [q],
        answers: [{ questionId: 'q1', choice: 1, text: null, by: 'person' }],
      });
    });

    it('keeps the repository selection of a spec version and of a task', async () => {
      const t = await newTask();
      const run = await start(t.id);
      await db.store.spec.saveSpec(t.id, run, 'one');
      await db.store.spec.saveSpec(t.id, run, 'two', { repos: ['api'] });
      expect((await db.store.spec.getSpecVersion(t.id, 1))?.repos).toBeNull();
      expect((await db.store.spec.getSpecVersion(t.id, 2))?.repos).toEqual(['api']);
      expect((await db.store.tasks.getTaskExtra(t.id)).withRepos).toBeNull();
      await db.store.tasks.setTaskWithRepos(t.id, ['web']);
      expect((await db.store.tasks.getTaskExtra(t.id)).withRepos).toEqual(['web']);
      await db.store.tasks.setTaskWithRepos(t.id, null);
      expect((await db.store.tasks.getTaskExtra(t.id)).withRepos).toBeNull();
    });

    it('keeps the kind of the spec approval', async () => {
      const t = await newTask();
      await db.store.spec.setApprovedSpec(t.id, 1, 'docs/specs/1.md', 'abc', 'no_questions');
      expect((await db.store.tasks.getTaskExtra(t.id)).approvedSpec).toEqual({
        version: 1,
        path: 'docs/specs/1.md',
        sha: 'abc',
        by: 'no_questions',
        userName: null,
      });
    });

    it('keeps the name of the person who approved the spec', async () => {
      const t = await newTask();
      const user = { providerId: 'kc', sub: 'u1', name: 'Anna Smith' };
      await db.store.spec.setApprovedSpec(t.id, 1, 'docs/specs/1.md', 'abc', 'person', user);
      expect((await db.store.tasks.getTaskExtra(t.id)).approvedSpec).toMatchObject({
        by: 'person',
        userName: 'Anna Smith',
      });
      await db.store.spec.setApprovedSpec(t.id, 2, 'docs/specs/1.md', 'abd', 'timeout');
      expect((await db.store.tasks.getTaskExtra(t.id)).approvedSpec).toMatchObject({ by: 'timeout', userName: null });
    });

    it('keeps the identity of a comment author', async () => {
      const t = await newTask();
      const base = { taskId: t.id, version: 1, blockId: '', blockText: '', body: 'x' };
      const mine = await db.store.comments.addComment({
        ...base,
        author: 'Anna',
        authorProvider: 'kc',
        authorSub: 'u1',
      });
      const old = await db.store.comments.addComment({ ...base, author: 'you' });
      expect(await db.store.comments.commentAuthor(t.id, mine.id)).toEqual({ providerId: 'kc', sub: 'u1' });
      expect(await db.store.comments.commentAuthor(t.id, old.id)).toBeNull();
      expect(await db.store.comments.commentAuthor(t.id, 99999)).toBeUndefined();
      expect(mine).not.toHaveProperty('identity');
    });

    it('keeps the original text of a comment and translates it one time', async () => {
      const t = await newTask();
      const base = { taskId: t.id, version: 1, blockId: '', blockText: '', author: 'you' };
      const ru = await db.store.comments.addComment({
        ...base,
        body: 'Привет',
        bodyOriginal: 'Привет',
        translated: false,
      });
      const en = await db.store.comments.addComment({ ...base, body: 'Hi', bodyOriginal: 'Привет' });
      const old = await db.store.comments.addComment({ ...base, body: 'Old' });
      expect(ru).toMatchObject({ bodyOriginal: 'Привет', translated: false });
      expect(en).toMatchObject({ body: 'Hi', bodyOriginal: 'Привет', translated: true });
      expect(old).toMatchObject({ bodyOriginal: null, translated: true });
      expect(await db.store.comments.setCommentTranslation(t.id, ru.id, 'Hello')).toBe(true);
      expect(await db.store.comments.setCommentTranslation(t.id, ru.id, 'Again')).toBe(false);
      expect(await db.store.comments.setCommentTranslation(t.id, en.id, 'Other')).toBe(false);
      const rows = await db.store.comments.listComments(t.id);
      expect(rows.find((c) => c.id === ru.id)).toMatchObject({
        body: 'Hello',
        translated: true,
        bodyOriginal: 'Привет',
      });
      expect(rows.find((c) => c.id === en.id)?.body).toBe('Hi');
    });
  });

  describe('problems', () => {
    it('R18: latestProblem gives the last problem, or null', async () => {
      const t = await newTask();
      expect(await db.store.spec.latestProblem(t.id)).toBeNull();
      const run = await start(t.id);
      await db.store.spec.addProblem(t.id, run, 'first');
      const second = await db.store.spec.addProblem(t.id, run, 'second');
      expect(await db.store.spec.latestProblem(t.id)).toMatchObject({
        id: second,
        content: 'second',
        resolvedAt: null,
      });
    });

    it('resolves only the newest problem of the task, and keeps the first decision', async () => {
      const [t, other] = [await newTask(), await newTask()];
      const run = await start(t.id);
      const first = await db.store.spec.addProblem(t.id, run, 'first');
      const second = await db.store.spec.addProblem(t.id, run, 'second');
      await db.store.spec.addProblem(other.id, await start(other.id), 'other');
      await db.store.spec.resolveProblem(t.id, 'continue', 'Use pg.');
      await db.store.spec.resolveProblem(t.id, 'change_spec', null);
      const problems = await db.store.spec.listProblems(t.id);
      expect(problems.find((x) => x.id === first)?.resolvedAt).toBeNull();
      expect(problems.find((x) => x.id === second)).toMatchObject({
        action: 'continue',
        instruction: 'Use pg.',
        resolvedAt: expect.any(String),
      });
      expect((await db.store.spec.latestProblem(other.id))?.resolvedAt).toBeNull();
    });
  });

  describe('open comments', () => {
    const add = (taskId: number, body: string) =>
      db.store.comments.addComment({ taskId, version: 1, blockId: '', blockText: '', body, author: 'Ann' });
    const open = async (taskId: number) => (await db.store.comments.openComments(taskId)).map((c) => c.body);

    it('are the ones of the task with no answer and no decision, in the order of writing', async () => {
      const [t, other] = [await newTask(), await newTask()];
      const run = await start(t.id);
      await add(t.id, 'one');
      const resolved = await add(t.id, 'resolved');
      const answered = await add(t.id, 'answered');
      await add(t.id, 'two');
      await add(other.id, 'other');
      expect(await db.store.comments.resolveComment(t.id, resolved.id)).toBe(true);
      expect(await db.store.comments.resolveComment(t.id, resolved.id)).toBe(false);
      await db.store.comments.markCommentsSent([answered.id], run);
      expect(await open(t.id)).toEqual(['one', 'answered', 'two']);
      await db.store.comments.applyReplies(run, 2, new Map([[answered.id, 'Done.']]));
      expect(await open(t.id)).toEqual(['one', 'two']);
    });

    it('can be removed only before the factory sends them to the agent, and only in their task', async () => {
      const [t, other] = [await newTask(), await newTask()];
      const sent = await add(t.id, 'sent');
      const free = await add(t.id, 'free');
      await db.store.comments.markCommentsSent([sent.id], await start(t.id));
      expect(await db.store.comments.removeOpenComment(t.id, sent.id)).toBe(false);
      expect(await db.store.comments.removeOpenComment(other.id, free.id)).toBe(false);
      expect(await db.store.comments.resolveComment(other.id, free.id)).toBe(false);
      expect(await db.store.comments.removeOpenComment(t.id, free.id)).toBe(true);
      expect(await open(t.id)).toEqual(['sent']);
    });
  });

  describe('applyReplies', () => {
    const comment = (taskId: number, blockId: string) =>
      db.store.comments.addComment({
        taskId,
        version: 1,
        blockId,
        blockText: 'text',
        body: `about ${blockId}`,
        author: 'you',
      });
    const setup = async () => {
      const t = await newTask();
      const run = await start(t.id);
      await db.store.spec.saveSpec(t.id, run, 'spec');
      const a = await comment(t.id, 'b1');
      const b = await comment(t.id, 'b2');
      await db.store.comments.markCommentsSent([a.id, b.id], run);
      return { t, run, a, b };
    };
    const byId = async (taskId: number) =>
      new Map((await db.store.comments.listComments(taskId)).map((c) => [c.id, c]));

    it('R18: gives the reply to each comment, and a fixed text to a comment with no reply', async () => {
      const { t, run, a, b } = await setup();
      await db.store.comments.applyReplies(run, 2, new Map([[a.id, 'Done.']]));
      const rows = await byId(t.id);
      expect(rows.get(a.id)).toMatchObject({ state: 'answered', reply: 'Done.', replyVersion: 2 });
      expect(rows.get(b.id)).toMatchObject({
        state: 'answered',
        reply: 'The agent gave no reply to this comment.',
        replyVersion: 2,
      });
    });

    it('R18: replies for two comments', async () => {
      const { t, run, a, b } = await setup();
      await db.store.comments.applyReplies(
        run,
        2,
        new Map([
          [a.id, 'One.'],
          [b.id, 'Two.'],
        ]),
      );
      const rows = await byId(t.id);
      expect([rows.get(a.id)!.reply, rows.get(b.id)!.reply]).toEqual(['One.', 'Two.']);
    });

    it('R18: an empty map gives the fixed text to the comments of the run and changes no other comment', async () => {
      const { t, run } = await setup();
      const other = await newTask();
      const otherRun = await start(other.id);
      const stranger = await comment(other.id, 'b1');
      await db.store.comments.markCommentsSent([stranger.id], otherRun);
      await db.store.comments.applyReplies(run, 2, new Map());
      expect([...(await byId(t.id)).values()].map((c) => c.reply)).toEqual([
        'The agent gave no reply to this comment.',
        'The agent gave no reply to this comment.',
      ]);
      expect((await byId(other.id)).get(stranger.id)).toMatchObject({ state: 'open', reply: null });
    });
  });

  describe('PR rounds', () => {
    const round = (reviewId: number) => ({
      reviews: [{ id: reviewId, author: 'alice', body: 'Fix', url: null, submittedAt: null }],
      comments: [
        { id: 101, reviewId, path: 'a.ts', line: 3, author: 'alice', body: 'Rename', earlier: false },
        { id: 90, reviewId: 1, path: null, line: null, author: 'bob', body: 'Old', earlier: true },
      ],
    });

    it('saves the sync before the triage with the round and gives it to the agent input', async () => {
      const t = await newTask();
      await db.store.prs.startPrRound(t.id, 1, round(55));
      expect((await db.store.prs.prReviewInput(t.id, 1)).sync).toBeUndefined();
      const sync = {
        result: 'conflict' as const,
        note: 'conflict with main in a.ts.',
        check: 'none' as const,
        repos: [{ repo: 'o/r', baseBranch: 'main', files: ['a.ts'] }],
      };
      await db.store.prs.setPrRoundSync(t.id, 1, sync);
      expect((await db.store.prs.prReviewInput(t.id, 1)).sync).toEqual(sync);
    });

    it('P1: saves a round, the input of the agent, the replies, and the posted replies', async () => {
      const t = await newTask();
      const run = await start(t.id);
      await db.store.prs.startPrRound(t.id, 1, round(55));
      const task = await db.store.tasks.getTask(t.id);
      expect([task?.prRound, task?.prReviewId]).toEqual([1, 55]);
      const input = await db.store.prs.prReviewInput(t.id, 1);
      expect(input.reviews).toEqual([{ id: 55, author: 'alice', body: 'Fix' }]);
      expect(input.comments.map((c) => [c.id, c.earlier])).toEqual([
        [101, false],
        [90, true],
      ]);
      await db.store.prs.savePrReplies(t.id, 1, run, new Map([[101, 'Renamed.']]));
      await db.store.prs.markPrReplied(t.id, 1, 90);
      expect(await db.store.prs.unpostedPrReplies(t.id, 1)).toEqual([
        { id: 101, reply: 'Renamed.', prRepo: null, prNumber: null },
      ]);
      const [dto] = await db.store.prs.listPrReviews(t.id);
      expect(dto).toMatchObject({ id: 55, prRound: 1, author: 'alice' });
      expect(dto!.comments.map((c) => [c.id, c.reply, c.repliedAt !== null])).toEqual([
        [101, 'Renamed.', false],
        [90, null, true],
      ]);
    });

    it('keeps the PR of each review and thread and gives its repository to the agent', async () => {
      const t = await newTask();
      const ref = { prRepo: 'o/x', prNumber: 4 };
      const r = round(56);
      await db.store.prs.startPrRound(t.id, 1, {
        reviews: r.reviews.map((x) => ({ ...x, ...ref })),
        comments: [{ ...r.comments[0]!, ...ref }, r.comments[1]!],
      });
      const input = await db.store.prs.prReviewInput(t.id, 1);
      expect(input.reviews).toEqual([{ id: 56, author: 'alice', body: 'Fix', repo: 'o/x' }]);
      expect(input.comments.map((c) => [c.id, c.repo])).toEqual([
        [101, 'o/x'],
        [90, undefined],
      ]);
      expect(await db.store.prs.prRoundReviewers(t.id, 1)).toEqual([{ author: 'alice', ...ref }]);
      expect(await db.store.prs.unpostedPrReplies(t.id, 1)).toEqual([
        { id: 90, reply: null, prRepo: null, prNumber: null },
        { id: 101, reply: null, ...ref },
      ]);
    });

    it('P3: saves the triage, the reply of a "no_change" thread, the route, and the override', async () => {
      const t = await newTask();
      const run = await start(t.id);
      await db.store.prs.startPrRound(t.id, 1, round(55), 'code');
      expect(await db.store.prs.prRoundInfo(t.id, 1)).toEqual({ override: 'code', route: null });
      await db.store.prs.saveTriage(
        t.id,
        1,
        run,
        {
          reviews: [{ id: 55, kind: 'test', reason: 'A test.', reply: 'not used' }],
          threads: [
            { id: 101, kind: 'code', reason: 'A rename.', reply: 'not used' },
            { id: 90, kind: 'no_change', reason: 'A question.', reply: 'Because.' },
          ],
        },
        'code',
      );
      const input = await db.store.prs.prReviewInput(t.id, 1);
      expect(input.reviews).toEqual([{ id: 55, author: 'alice', body: 'Fix', kind: 'test', reason: 'A test.' }]);
      expect(input.comments.map((c) => [c.id, c.kind])).toEqual([
        [101, 'code'],
        [90, 'no_change'],
      ]);
      expect(await db.store.prs.unpostedPrReplies(t.id, 1)).toEqual([
        { id: 90, reply: 'Because.', prRepo: null, prNumber: null },
        { id: 101, reply: null, prRepo: null, prNumber: null },
      ]);
      expect(await db.store.prs.listPrRounds(t.id)).toEqual([
        { prRound: 1, route: 'code', override: 'code', kind: 'review', ciFailed: [] },
      ]);
      const [dto] = await db.store.prs.listPrReviews(t.id);
      expect(dto).toMatchObject({ kind: 'test', kindReason: 'A test.', reply: null });
    });

    it('P4: the override "spec" gives the route with no triage', async () => {
      const t = await newTask();
      await db.store.prs.startPrRound(t.id, 1, round(55), 'spec');
      expect(await db.store.prs.prRoundInfo(t.id, 1)).toEqual({ override: 'spec', route: 'spec' });
    });

    it('P2: the same thread in the next round is a new row, and pr_review_id does not go down', async () => {
      const t = await newTask();
      await db.store.prs.startPrRound(t.id, 1, round(55));
      await db.store.prs.startPrRound(t.id, 2, { ...round(40), reviews: [{ ...round(40).reviews[0]!, id: 40 }] });
      expect((await db.store.tasks.getTask(t.id))?.prReviewId).toBe(55);
      expect((await db.store.prs.prReviewInput(t.id, 2)).comments).toHaveLength(2);
    });

    it('P3: follows pr_ready and a recent pr_closed, not a merge or an old close', async () => {
      const ready = await newTask();
      const closed = await newTask();
      const old = await newTask();
      const merged = await newTask();
      const lost = await newTask();
      for (const t of [ready, closed, old, merged, lost]) await set(t.id, 'pr_ready', null);
      await set(closed.id, 'pr_closed', null, true);
      await set(old.id, 'pr_closed', null, true);
      await set(merged.id, 'merged', null, true);
      await db.store.prs.setPrEnd(lost.id, { mergedAt: new Date(), closedAt: new Date() });
      await db.store.prs.setPrEnd(closed.id, { mergedAt: null, closedAt: new Date() });
      await db.store.prs.setPrEnd(old.id, { mergedAt: null, closedAt: new Date(Date.now() - 20 * 86400_000) });
      await db.store.prs.setPrEnd(merged.id, { mergedAt: new Date(), closedAt: new Date() });
      const ids = (await db.store.prs.listFollowedPrs(REPO)).map((p) => p.taskId);
      expect(ids).toEqual(expect.arrayContaining([ready.id, closed.id, lost.id]));
      expect(ids).not.toContain(old.id);
      expect(ids).not.toContain(merged.id);
    });

    it('gives the other PRs of a task with the followed PR, not the lead PR', async () => {
      const t = await newTask();
      await set(t.id, 'pr_ready', null);
      for (const repo of ['o/y', 'o/x', 'o/z'])
        await db.store.prs.setTaskRepoBranch(t.id, repo, 'factory/1', 'a'.repeat(40));
      await db.store.prs.setTaskRepoPr(t.id, 'o/x', 4, 'u4');
      await db.store.prs.setTaskRepoPr(t.id, 'o/y', 5, 'u5');
      await db.store.prs.setTaskPr(t.id, 5, 'u5', 'o/y');
      const pr = (await db.store.prs.listFollowedPrs(REPO)).find((p) => p.taskId === t.id);
      expect(pr).toMatchObject({ prNumber: 5, prRepo: 'o/y', otherPrs: [{ repo: 'o/x', number: 4 }] });
      await db.store.prs.setTaskPr(t.id, 9, 'u9', null);
      const main = (await db.store.prs.listFollowedPrs(REPO)).find((p) => p.taskId === t.id);
      expect(main).toMatchObject({ prNumber: 9, prRepo: null });
      expect(main?.otherPrs).toEqual([
        { repo: 'o/x', number: 4 },
        { repo: 'o/y', number: 5 },
      ]);
    });

    it('keeps the conflict mark, notifies only on a change, and a merge clears it', async () => {
      const t = await newTask();
      await set(t.id, 'pr_ready', null);
      const spy = vi.spyOn(db.store.changes, 'notify');
      await db.store.prs.setPrConflict(t.id, 'main');
      await db.store.prs.setPrConflict(t.id, 'main');
      expect(spy.mock.calls.filter((c) => c[0] === 'tasks')).toHaveLength(1);
      const mark = async () =>
        (await db.store.prs.listFollowedPrs(REPO)).find((p) => p.taskId === t.id)?.prConflictBase;
      expect(await mark()).toBe('main');
      expect((await db.store.tasks.getTask(t.id))?.prConflictBase).toBe('main');
      await db.store.prs.setPrEnd(t.id, { mergedAt: null, closedAt: null });
      expect(await mark()).toBe('main');
      await db.store.prs.setPrConflict(t.id, null);
      expect(await mark()).toBeNull();
      await db.store.prs.setPrConflict(t.id, 'dev');
      await db.store.prs.setPrEnd(t.id, { mergedAt: new Date(), closedAt: new Date() });
      expect((await db.store.tasks.getTask(t.id))?.prConflictBase).toBeNull();
      spy.mockRestore();
    });

    it('P4: keeps the commit of the last push for each repository', async () => {
      const t = await newTask();
      expect(await db.store.prs.pushedSha(t.id, null)).toBeNull();
      await db.store.prs.setPushedSha(t.id, null, 'abc');
      await db.store.prs.setTaskRepoBranch(t.id, 'test/extra', 'factory/1', 'def');
      await db.store.prs.setPushedSha(t.id, 'test/extra', 'def');
      expect([await db.store.prs.pushedSha(t.id, null), await db.store.prs.pushedSha(t.id, 'test/extra')]).toEqual([
        'abc',
        'def',
      ]);
    });
  });

  describe('epics', () => {
    const story = (key: string, title = `Story ${key}`) => ({
      key,
      title,
      body: 'b',
      acceptance: [],
      dependsOn: [],
      areas: [],
    });
    const newEpic = async () => {
      const number = nextIssue++;
      const t = await db.store.tasks.ensureTask(
        REPO,
        githubIssueRef(number, 'Epic', `https://github.com/${REPO}/issues/${number}`),
        `wf-${number}`,
        'epic',
        'factory',
      );
      return { ...t, number };
    };

    it('EP1: creates the stories once, with the issue of the epic, and updates a story that did not start', async () => {
      const epic = await newEpic();
      expect(epic.kind).toBe('epic');
      const o = { baseBranch: `factory/epic-${epic.number}`, workflowId: (k: string) => `wf-${epic.number}/${k}` };
      const first = await db.store.stories.upsertStories(epic.id, [story('a'), story('b')], o);
      const again = await db.store.stories.upsertStories(epic.id, [story('a', 'New title')], o);
      expect(again[0]?.taskId).toBe(first[0]?.taskId);
      const stories = await db.store.stories.listStories(epic.id);
      expect(stories.map((s) => [s.storyKey, s.title, s.kind, s.issueNumber, s.baseBranch])).toEqual([
        ['a', 'New title', 'story', epic.number, o.baseBranch],
        ['b', 'Story b', 'story', epic.number, o.baseBranch],
      ]);
      expect(stories[0]?.workflowId).toBe(`wf-${epic.number}/a`);
      const same = await db.store.tasks.ensureTask(
        REPO,
        githubIssueRef(epic.number, 'Epic', ''),
        'x',
        'task',
        'factory',
      );
      expect(same.id).toBe(epic.id);
    });

    it('R2, R3, R4: saves the settings once, and a story copies the ones of its epic', async () => {
      const epic = await newEpic();
      expect(await db.store.tasks.getTask(epic.id)).toMatchObject({ githubWrite: null, gitAuthor: null });
      const first = { githubWrite: false, gitAuthor: { name: 'A', email: 'a@example.com' } };
      await db.store.tasks.saveTaskSettings(epic.id, first);
      await db.store.tasks.saveTaskSettings(epic.id, {
        githubWrite: true,
        gitAuthor: { name: 'B', email: 'b@example.com' },
      });
      expect(await db.store.tasks.getTask(epic.id)).toMatchObject(first);
      const o = { baseBranch: `factory/epic-${epic.number}`, workflowId: (k: string) => `wf-${epic.number}/${k}` };
      const [a] = await db.store.stories.upsertStories(epic.id, [story('a')], o);
      expect(await db.store.tasks.getTask(a!.taskId)).toMatchObject(first);
      const bare = await newEpic();
      const [b] = await db.store.stories.upsertStories(bare.id, [story('a')], {
        ...o,
        workflowId: (k: string) => `wf-${bare.number}/${k}`,
      });
      expect(await db.store.tasks.getTask(b!.taskId)).toMatchObject({ githubWrite: null, gitAuthor: null });
    });

    it('gives the total cost of an epic with all its stories, the same as the report', async () => {
      const epic = await newEpic();
      const o = { baseBranch: `factory/epic-${epic.number}`, workflowId: (k: string) => `wf-${epic.number}/${k}` };
      const stories = await db.store.stories.upsertStories(
        epic.id,
        ['a', 'b', 'c', 'old'].map((k) => story(k)),
        o,
      );
      const costs: [string, number][] = [
        ['merged', 2],
        ['failed', 4],
        ['cancelled', 8],
        ['merged', 16],
      ];
      for (const [i, [state, usd]] of costs.entries()) {
        await db.pool.query('update tasks set state = $1, cost_usd = $2 where id = $3', [
          state,
          usd,
          stories[i]!.taskId,
        ]);
      }
      await db.pool.query(`update tasks set cost_usd = 1, pr_merged_at = now() where id = $1`, [epic.id]);
      await db.pool.query(`update tasks set story_key = 'removed' where id = $1`, [stories[3]!.taskId]);
      const total = 31;
      expect((await db.store.tasks.getTask(epic.id))!.totalCostUsd).toBe(total);
      expect((await db.store.tasks.getTask(epic.id))!.costUsd).toBe(1);
      expect((await db.store.tasks.getTask(stories[1]!.taskId))!).toMatchObject({ costUsd: 4, totalCostUsd: 4 });
      expect((await db.store.tasks.listLiveTasks([REPO])).find((t) => t.id === epic.id)!.totalCostUsd).toBe(total);
      const facts = await db.store.reports.flowFacts(
        [REPO],
        new Date(Date.now() - 3600_000),
        new Date(Date.now() + 3600_000),
      );
      expect(facts.tasks.find((t) => t.id === epic.id)!.costUsd).toBe(total);
    });

    it('keeps the branch prefix of the first insert, and a story copies the one of its epic', async () => {
      const number = nextIssue++;
      const ref = githubIssueRef(number, 'Epic', '');
      const epic = await db.store.tasks.ensureTask(REPO, ref, `wf-${number}`, 'epic', 'nextgen');
      await db.store.tasks.ensureTask(REPO, ref, `wf-${number}`, 'epic', 'other');
      expect(await db.store.tasks.getTask(epic.id)).toMatchObject({ branchPrefix: 'nextgen' });
      const [a] = await db.store.stories.upsertStories(epic.id, [story('a')], {
        baseBranch: `nextgen/epic-${number}`,
        workflowId: (k: string) => `wf-${number}/${k}`,
      });
      expect(await db.store.tasks.getTask(a!.taskId)).toMatchObject({ branchPrefix: 'nextgen' });
      expect(await db.store.tasks.getTask((await newTask()).id)).toMatchObject({ branchPrefix: 'factory' });
    });

    it('EP2: keeps the text of a story that started, and removes only a story with no runs', async () => {
      const epic = await newEpic();
      const o = { baseBranch: 'b', workflowId: (k: string) => `wf-${epic.number}/${k}` };
      const [a, b] = await db.store.stories.upsertStories(epic.id, [story('a'), story('b')], o);
      await start(a!.taskId);
      await db.store.stories.upsertStories(epic.id, [story('a', 'Changed')], o);
      await db.store.stories.removeStory(a!.taskId);
      await db.store.stories.removeStory(b!.taskId);
      const left = await db.store.stories.listStories(epic.id);
      expect(left.map((s) => [s.storyKey, s.title])).toEqual([['a', 'Story a']]);
      await db.store.stories.setStorySkipped(a!.taskId, true);
      expect((await db.store.tasks.getTask(a!.taskId))?.storySkipped).toBe(true);
    });

    it('makes an epic only from a usual task', async () => {
      const t = await newTask();
      await db.store.stories.makeEpic(t.id);
      expect((await db.store.tasks.getTask(t.id))?.kind).toBe('epic');
      const [story] = await db.store.stories.upsertStories(
        t.id,
        [{ key: 's1', title: 'S', body: 'b', acceptance: [], dependsOn: [], areas: [] }],
        { baseBranch: 'x', workflowId: (k: string) => `wf-${t.number}/${k}` },
      );
      await db.store.stories.makeEpic(story!.taskId);
      expect((await db.store.tasks.getTask(story!.taskId))?.kind).toBe('story');
    });

    it('EP3: a spec version keeps its plan', async () => {
      const epic = await newEpic();
      const run = await start(epic.id);
      const plan = { stories: [story('a')] };
      const v = await db.store.spec.saveSpec(epic.id, run, '## Summary', { plan });
      expect((await db.store.spec.getSpecVersion(epic.id, v))?.plan).toEqual(plan);
    });
  });

  describe('board lists', () => {
    const A = 'board/alpha';
    const B = 'board/beta';
    let issue = 1;
    const add = async (repo: string, title: string, state: string, kind: 'task' | 'epic' = 'task') => {
      const number = issue++;
      const t = await db.store.tasks.ensureTask(
        repo,
        githubIssueRef(number, title, `u/${number}`),
        `wf-${repo}-${number}`,
        kind,
        'factory',
      );
      await set(t.id, state, null);
      return t.id;
    };
    const ids = (tasks: { id: number }[]) => tasks.map((t) => t.id);
    const filter = (o: Partial<FinishedFilter> = {}): FinishedFilter => ({
      repos: [A, B],
      repo: null,
      text: null,
      states: FINISHED_STATES,
      ...o,
    });
    const page = { offset: 0, limit: 100 };

    let running = 0;
    let merged = 0;
    let cancelled = 0;
    let hidden = 0;
    let epic = 0;
    let doneStory = 0;
    let failedStory = 0;
    let finishedEpic = 0;
    let finishedStory = 0;
    let waitingStory = 0;
    beforeAll(async () => {
      if (!db.available) return;
      running = await add(A, 'Running task', 'coding');
      merged = await add(A, 'Merged 100% task', 'merged');
      cancelled = await add(B, 'Cancelled task', 'cancelled');
      hidden = await add('board/hidden', 'Hidden task', 'merged');
      epic = await add(A, 'Live epic', 'stories_running', 'epic');
      const live = await db.store.stories.upsertStories(
        epic,
        [
          { key: 'a', title: 'Done story', body: '', acceptance: [], dependsOn: [], areas: [] },
          { key: 'b', title: 'Failed story', body: '', acceptance: [], dependsOn: [], areas: [] },
        ],
        { baseBranch: 'factory/epic', workflowId: (k) => `wf-live-${k}` },
      );
      doneStory = live[0]!.taskId;
      failedStory = live[1]!.taskId;
      await set(doneStory, 'merged', null);
      await set(failedStory, 'failed', null);
      finishedEpic = await add(B, 'Old epic', 'merged', 'epic');
      const old = await db.store.stories.upsertStories(
        finishedEpic,
        [
          { key: 'a', title: 'Needle story', body: '', acceptance: [], dependsOn: [], areas: [] },
          { key: 'b', title: 'Stuck story', body: '', acceptance: [], dependsOn: [], areas: [] },
        ],
        { baseBranch: 'factory/epic', workflowId: (k) => `wf-old-${k}` },
      );
      finishedStory = old[0]!.taskId;
      waitingStory = old[1]!.taskId;
      await set(finishedStory, 'merged', null);
      await set(waitingStory, 'failed', null);
    });

    it('BL1: the live list has the active tasks, all stories of a live epic, and a story that needs a person', async () => {
      expect(new Set(ids(await db.store.tasks.listLiveTasks([A, B])))).toEqual(
        new Set([running, epic, doneStory, failedStory, waitingStory]),
      );
      expect(ids(await db.store.tasks.listLiveTasks([B]))).toEqual([waitingStory]);
    });

    it('BL2: a finished page has the top tasks (done first, newest first), then the stories of its epics', async () => {
      expect(ids(await db.store.tasks.finishedTasks(filter(), page))).toEqual([
        finishedEpic,
        merged,
        cancelled,
        finishedStory,
        waitingStory,
      ]);
      expect(ids(await db.store.tasks.finishedTasks(filter(), { offset: 1, limit: 1 }))).toEqual([merged]);
      expect(ids(await db.store.tasks.finishedTasks(filter(), { offset: 0, limit: 0 }))).toEqual([]);
      expect(await db.store.tasks.countFinished(filter())).toBe(3);
      expect(await db.store.tasks.countTasks([A, B])).toBe(9);
    });

    it('BL3: filters by the repository and by a text in the title, the repository and the issue number', async () => {
      expect(ids(await db.store.tasks.finishedTasks(filter({ repo: B, states: ['cancelled'] }), page))).toEqual([
        cancelled,
      ]);
      expect(ids(await db.store.tasks.finishedTasks(filter({ text: ' 100% ' }), page))).toEqual([merged]);
      expect(ids(await db.store.tasks.finishedTasks(filter({ text: '100_' }), page))).toEqual([]);
      expect(await db.store.tasks.countFinished(filter({ text: 'BOARD/BETA' }))).toBe(2);
      expect(await db.store.tasks.countFinished(filter({ text: `alpha#${2}` }))).toBe(1);
    });

    it('BL4: an epic matches by the title of a story in the same states', async () => {
      expect(ids(await db.store.tasks.finishedTasks(filter({ text: 'needle' }), page))).toEqual([
        finishedEpic,
        finishedStory,
        waitingStory,
      ]);
      expect(await db.store.tasks.countFinished(filter({ text: 'stuck' }))).toBe(0);
      expect(await db.store.tasks.countFinished(filter({ text: 'needle', states: ['cancelled'] }))).toBe(0);
    });

    it('BL5: a repository that the user cannot see gives nothing', async () => {
      expect(ids(await db.store.tasks.finishedTasks(filter({ repo: 'board/hidden' }), page))).toEqual([]);
      const all = [A, B, 'board/hidden'];
      expect(ids(await db.store.tasks.finishedTasks(filter({ repos: all, repo: 'board/hidden' }), page))).toEqual([
        hidden,
      ]);
      expect(await db.store.tasks.taskRepos()).toEqual(expect.arrayContaining(all));
    });
  });

  describe('API tokens', () => {
    const tokens = () => db.store.apiTokens;
    const owner = { providerId: 'kc', sub: 'pg-user' };
    const token = (n: string, o: Partial<NewApiToken> = {}): NewApiToken => ({
      ...owner,
      userName: 'Zed_100%',
      name: n,
      prefix: `aif_${n}`,
      secretHash: `hash-${n}`,
      repos: ['org/a'],
      roles: ['r1'],
      days: 7,
      ...o,
    });

    const renewed = (n: string, days: number | null = 30) => ({
      prefix: `aif_${n}`,
      secretHash: `hash-${n}`,
      days,
      repos: ['org/b'],
      userName: 'New',
      roles: ['r2'],
    });

    it('finds a new token by its hash and lists it for its owner only', async () => {
      const mine = { providerId: 'kc', sub: 'pg-find' };
      const id = randomUUID();
      const row = await tokens().create(id, token('find', mine));
      expect(row.expires_at?.getTime()).toBeGreaterThan(Date.now());
      expect((await tokens().findByHash('hash-find'))?.id).toBe(id);
      expect(await tokens().findByHash('nothing')).toBeNull();
      expect(await tokens().countByOwner(mine)).toBe(1);
      expect((await tokens().listByOwner(mine)).map((r) => r.id)).toEqual([id]);
      expect(await tokens().countByOwner({ providerId: 'other', sub: mine.sub })).toBe(0);
      expect(await tokens().listByOwner({ ...mine, sub: 'pg-nobody' })).toEqual([]);
    });

    it('stops the old secret when the owner makes a new one', async () => {
      const id = randomUUID();
      await tokens().create(id, token('old'));
      await tokens().touch(id);
      expect(await tokens().regenerate(id, owner, renewed('new'))).toMatchObject({
        prefix: 'aif_new',
        roles: ['r2'],
        repos: ['org/b'],
        last_used_at: null,
      });
      expect(await tokens().findByHash('hash-old')).toBeNull();
      expect((await tokens().findByHash('hash-new'))?.id).toBe(id);
    });

    it('keeps the secret and the end date when the owner edits the token', async () => {
      const id = randomUUID();
      const before = await tokens().create(id, token('edit'));
      const edited = await tokens().update(id, owner, {
        name: 'edited',
        repos: ['org/c'],
        userName: 'E',
        roles: ['r3'],
      });
      expect(edited).toMatchObject({ name: 'edited', repos: ['org/c'], roles: ['r3'], prefix: 'aif_edit' });
      expect(edited?.secret_hash).toBe(before.secret_hash);
      expect(edited?.expires_at).toEqual(before.expires_at);
    });

    it.each([
      { providerId: 'kc', sub: 'stranger' },
      { providerId: 'other', sub: 'pg-user' },
    ])('refuses a change of the token of another person: %j', async (stranger) => {
      const id = randomUUID();
      const before = await tokens().create(id, token(id));
      expect(await tokens().update(id, stranger, { name: 'x', repos: [], userName: 'x', roles: [] })).toBeNull();
      expect(await tokens().regenerate(id, stranger, renewed(`x${id}`))).toBeNull();
      expect(await tokens().get(id)).toEqual(before);
    });

    it('has no end date with no number of days', async () => {
      const id = randomUUID();
      expect((await tokens().create(id, token('never', { days: null }))).expires_at).toBeNull();
      expect((await tokens().regenerate(id, owner, renewed('limited')))?.expires_at).toBeInstanceOf(Date);
      expect((await tokens().regenerate(id, owner, renewed('never2', null)))?.expires_at).toBeNull();
    });

    it('does not find a removed token', async () => {
      const id = randomUUID();
      await tokens().create(id, token('gone'));
      expect(await tokens().remove(id)).toBe(true);
      expect(await tokens().findByHash('hash-gone')).toBeNull();
      expect(await tokens().remove(id)).toBe(false);
    });

    it('AK2: touches one time in one minute', async () => {
      const id = '00000000-0000-4000-8000-0000000000a2';
      await tokens().create(id, token('two'));
      await tokens().touch(id);
      const first = (await tokens().get(id))?.last_used_at;
      expect(first).toBeInstanceOf(Date);
      await tokens().touch(id);
      expect((await tokens().get(id))?.last_used_at).toEqual(first);
    });

    it('AK3: filters the list with an escaped ilike and the repository', async () => {
      await tokens().create('00000000-0000-4000-8000-0000000000a3', token('three', { repos: ['org/b'] }));
      await tokens().create(
        '00000000-0000-4000-8000-0000000000a4',
        token('four', { userName: 'Zed1000', sub: 'pg-other' }),
      );
      const names = async (f: { user?: string; repo?: string }) =>
        (await tokens().listAll(f)).filter((r) => r.name === 'three' || r.name === 'four').map((r) => r.name);
      expect(await names({ user: 'zed_100%' })).toEqual(['three']);
      expect(await names({ user: 'ZED' })).toHaveLength(2);
      expect(await names({ repo: 'org/b' })).toEqual(['three']);
    });

    it('AK4: updates the roles and the name of the owner', async () => {
      const mine = { providerId: 'kc', sub: 'pg-roles' };
      await tokens().create(randomUUID(), token('mine', { ...mine, repos: ['org/b'] }));
      await tokens().create(randomUUID(), token('theirs', { sub: 'pg-roles-other' }));
      await tokens().updateOwner(mine, 'Changed', ['r9']);
      expect(await tokens().findByHash('hash-mine')).toMatchObject({
        user_name: 'Changed',
        roles: ['r9'],
        repos: ['org/b'],
      });
      expect(await tokens().findByHash('hash-theirs')).toMatchObject({ user_name: 'Zed_100%', roles: ['r1'] });
    });
  });

  describe('Tool locks', () => {
    const lock = (request: string, version: string) => ({
      tool: 'tl-java',
      request,
      version,
      backend: 'core:java',
      platforms: { 'linux-x64': { url: 'u', checksum: `sha256:${version}`, url_api: 'a' } },
      options: null,
    });
    const pair = (request: string) => [{ tool: 'tl-java', request }];

    it('TL1: the first insert wins and the current lock never changes', async () => {
      await db.store.toolLocks.insertToolLocks([lock('zulu-21', '21.1')], 'factory (task 1)');
      await db.store.toolLocks.insertToolLocks([lock('zulu-21', '21.2')], 'factory (task 2)');
      const [current] = await db.store.toolLocks.currentToolLocks(pair('zulu-21'));
      expect(current?.version).toBe('21.1');
      expect(current?.lockedBy).toBe('factory (task 1)');
      expect(current?.platforms['linux-x64']).toMatchObject({ url_api: 'a' });
      expect(current?.options).toBeNull();
    });

    it('TL2: replaceToolLock marks the old row, keeps it, and currentToolLocks gives only current rows', async () => {
      await db.store.toolLocks.insertToolLocks([lock('zulu-17', '17.1'), lock('zulu-11', '11.1')], 'factory (task 1)');
      await db.store.toolLocks.replaceToolLock(lock('zulu-17', '17.2'), 'admin');
      const current = await db.store.toolLocks.currentToolLocks([...pair('zulu-17'), ...pair('zulu-11')]);
      expect(current.map((l) => [l.request, l.version])).toEqual([
        ['zulu-11', '11.1'],
        ['zulu-17', '17.2'],
      ]);
      const all = (await db.store.toolLocks.listToolLocks()).filter((l) => l.request === 'zulu-17');
      expect(all.map((l) => [l.version, l.replacedAt !== null])).toEqual([
        ['17.1', true],
        ['17.2', false],
      ]);
      expect(await db.store.toolLocks.currentToolLocks([])).toEqual([]);
    });
  });

  describe('Runner power', () => {
    const T1 = new Date('2026-01-01T10:00:00Z');
    const T2 = new Date('2026-01-01T11:00:00Z');
    const base = { type: 'docker', host: 'h', slots: 1 };
    const runner = async (name: string) => (await db.store.runners.listRunners(60)).find((r) => r.name === name)!;

    it('RP1: syncRunners and setRunnerPower keep the state and the times', async () => {
      await db.store.runners.syncRunners([
        { ...base, name: 'rp-a', power: 'stopped' },
        { ...base, name: 'rp-b', power: null },
      ]);
      expect((await runner('rp-a')).power).toEqual({ state: 'stopped', lastStartedAt: null, lastStoppedAt: null });
      expect((await runner('rp-b')).power).toBeNull();

      await db.store.runners.setRunnerPower('rp-a', 'starting', T1);
      await db.store.runners.setRunnerPower('rp-a', 'ready', T2);
      expect((await runner('rp-a')).power).toEqual({
        state: 'ready',
        lastStartedAt: T1.toISOString(),
        lastStoppedAt: null,
      });
      await db.store.runners.setRunnerPower('rp-a', 'stopping', T2);
      expect((await runner('rp-a')).power?.lastStoppedAt).toBeNull();
      await db.store.runners.setRunnerPower('rp-a', 'stopped', T2);
      expect((await runner('rp-a')).power).toEqual({
        state: 'stopped',
        lastStartedAt: T1.toISOString(),
        lastStoppedAt: T2.toISOString(),
      });

      await db.store.runners.syncRunners([
        { ...base, name: 'rp-a', power: 'stopped' },
        { ...base, name: 'rp-b', power: null },
      ]);
      expect((await runner('rp-a')).power).toMatchObject({
        lastStartedAt: T1.toISOString(),
        lastStoppedAt: T2.toISOString(),
      });
      await db.store.runners.syncRunners([{ ...base, name: 'rp-a', power: null }]);
      expect((await runner('rp-a')).power).toBeNull();
    });

    it('keeps the disk space of the Docker runners of a host until the next start', async () => {
      const rows = [
        { ...base, name: 'rd-a', host: 'h1', power: null },
        { ...base, name: 'rd-b', host: 'h2', power: null },
      ];
      await db.store.runners.syncRunners(rows);
      await db.store.runners.setHostDisk('h1', { freePercent: 3.7, low: true });
      expect((await runner('rd-a')).disk).toEqual({ freePercent: 3, low: true });
      expect((await runner('rd-b')).disk).toBeNull();
      await db.store.runners.syncRunners(rows);
      expect((await runner('rd-a')).disk).toBeNull();
    });

    it('RP2: the table rejects a bad power state', async () => {
      await db.store.runners.syncRunners([{ ...base, name: 'rp-c', power: null }]);
      await expect(db.pool.query("update runners set power_state = 'broken' where name = 'rp-c'")).rejects.toThrow();
    });
  });

  describe('Environment checks', () => {
    const report = (repo: string, state: 'running' | 'passed' = 'running') => ({
      repo,
      branch: 'default' as const,
      sha: 'a'.repeat(40),
      state,
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: state === 'running' ? null : '2026-01-01T00:01:00.000Z',
      runner: null,
      image: null,
      secrets: false,
      steps: [],
      notFound: [],
      error: null,
    });
    const sha = 'b'.repeat(40);

    it('EC1: the start refuses a second run, the finish allows the next, and the list has the check', async () => {
      await db.store.repositories.syncRepositories([{ repo: 'ec/one', label: 'factory', auth: 'token T' }]);
      expect(await db.store.environmentChecks.startEnvironmentCheck('ec/one', report('ec/one'))).toBe(true);
      expect(await db.store.environmentChecks.startEnvironmentCheck('ec/one', report('ec/one'))).toBe(false);
      const running = (await db.store.repositories.listRepositories()).find((r) => r.repo === 'ec/one');
      expect(running?.checks.find((c) => c.id === 'environment')).toMatchObject({ status: 'unknown' });
      await db.store.environmentChecks.finishEnvironmentCheck('ec/one', report('ec/one', 'passed'));
      expect((await db.store.environmentChecks.getEnvironmentCheck('ec/one'))?.state).toBe('passed');
      const done = (await db.store.repositories.listRepositories()).find((r) => r.repo === 'ec/one');
      expect(done?.checks.find((c) => c.id === 'environment')).toMatchObject({ status: 'ok' });
      await db.store.repositories.setRepoChecks('ec/one', []);
      const kept = (await db.store.repositories.listRepositories()).find((r) => r.repo === 'ec/one');
      expect(kept?.checks.filter((c) => c.id === 'environment')).toHaveLength(1);
      expect(await db.store.environmentChecks.startEnvironmentCheck('ec/one', report('ec/one'))).toBe(true);
    });

    it('starts one onboarding run at a time and lists its report', async () => {
      await db.store.repositories.syncRepositories([{ repo: 'on/one', label: 'factory', auth: 'token T' }]);
      const report = startedOnboarding('on/one', 3);
      const both = await Promise.all([
        db.store.onboarding.startOnboarding('on/one', report),
        db.store.onboarding.startOnboarding('on/one', report),
      ]);
      expect(both.sort()).toEqual([false, true]);
      const work = { proposal: { files: { 'check.sh': 'x' }, report: '' }, errors: [], smoke: null };
      await db.store.onboarding.saveOnboarding('on/one', report, work);
      await db.store.onboarding.saveOnboarding('on/one', { ...report, state: 'passed' });
      expect((await db.store.onboarding.getOnboarding('on/one'))?.work).toEqual(work);
      const listed = (await db.store.repositories.listRepositories()).find((r) => r.repo === 'on/one');
      expect(listed?.onboarding).toMatchObject({ state: 'passed' });
      expect(await db.store.onboarding.startOnboarding('on/one', report)).toBe(true);
    });

    it('EC2: a second baseline row for the same SHA replaces the first, and the delete cascades', async () => {
      await db.store.repositories.syncRepositories([{ repo: 'ec/two', label: 'factory', auth: 'token T' }]);
      const row = { repo: 'ec/two', baseSha: sha, findings: [], logTail: ['x'], seconds: 3, checkedAt: new Date() };
      await db.store.environmentChecks.setBaselineCheck({ ...row, passed: true });
      await db.store.environmentChecks.setBaselineCheck({ ...row, passed: false });
      expect((await db.store.environmentChecks.getBaselineCheck('ec/two', sha))?.passed).toBe(false);
      await db.store.environmentChecks.startEnvironmentCheck('ec/two', report('ec/two'));
      await db.store.repositories.syncRepositories([{ repo: 'ec/one', label: 'factory', auth: 'token T' }]);
      expect(await db.store.environmentChecks.getBaselineCheck('ec/two', sha)).toBeNull();
      expect(await db.store.environmentChecks.getEnvironmentCheck('ec/two')).toBeNull();
    });
  });
});

describe.skipIf(!db.available)('Migrations on PostgreSQL', () => {
  function folder(extra: Record<string, string>, skipLast = false): string {
    const src = fileURLToPath(new URL('../migrations', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'factory-migrations-'));
    const files = readdirSync(src)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of skipLast ? files.slice(0, -1) : files) copyFileSync(join(src, f), join(dir, f));
    for (const [name, sql] of Object.entries(extra)) writeFileSync(join(dir, name), sql);
    return dir;
  }
  const count = async () => Number((await db.pool.query('select count(*) as n from pgmigrations')).rows[0].n);

  it('applies a missing file that sorts before an applied one, and applies nothing the second time', async () => {
    const dir = folder({ '0037_order_probe.sql': 'create table migration_order_probe (id int);' });
    try {
      const before = await count();
      expect(await migrationStatus(db.pool, dir)).toEqual({ pending: ['0037_order_probe'], unknown: [] });
      expect(await count()).toBe(before);
      await migrate(db.store.pool, dir);
      expect((await db.pool.query("select name from pgmigrations where name = '0037_order_probe'")).rowCount).toBe(1);
      await db.pool.query('select * from migration_order_probe');
      expect((await migrationStatus(db.pool, dir)).pending).toEqual([]);
      await migrate(db.store.pool, dir);
      expect(await count()).toBe(before + 1);
    } finally {
      await db.pool.query('drop table if exists migration_order_probe');
      await db.pool.query("delete from pgmigrations where name = '0037_order_probe'");
    }
  });

  it('throws the file name and does not record a broken file', async () => {
    const dir = folder({ '0037_order_broken.sql': 'this is not sql;' });
    const error = await migrate(db.store.pool, dir).catch((e) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect(error.file).toBe('0037_order_broken');
    expect(error.message.startsWith('Migration failed: 0037_order_broken: ')).toBe(true);
    expect((await db.pool.query("select 1 from pgmigrations where name = '0037_order_broken'")).rowCount).toBe(0);
  });

  it('gives each stored run its kind and deletes only the failed baseline checks', async () => {
    const src = fileURLToPath(new URL('../migrations', import.meta.url));
    const files = readdirSync(src).filter((f) => f.endsWith('.sql'));
    const dir = mkdtempSync(join(tmpdir(), 'factory-migrations-'));
    for (const f of files.filter((f) => f < '0041')) copyFileSync(join(src, f), join(dir, f));
    const name = `factory_kind_${randomUUID().replaceAll('-', '')}`;
    await db.pool.query(`create database ${name}`);
    const url = new URL(String(db.store.pool.options.connectionString));
    url.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: url.toString() });
    try {
      await migrate(pool, dir);
      await pool.query("insert into repositories (repo, label, auth) values ('k/one', 'factory', 'token T')");
      const task = await pool.query<{ id: number }>(
        `insert into tasks (repo, issue_number, issue_key, tracker, title, issue_url, workflow_id, state, branch_prefix)
         values ('k/one', 1, '1', 'github', 't', 'u', 'wf', 'queued', 'factory') returning id`,
      );
      const runs = [
        ['code', 'code'],
        ['code', 'sync'],
        ['code', 'baseline'],
        ['spec', 'spec'],
      ];
      for (const [role, step] of runs)
        await pool.query(
          `insert into runs (id, task_id, step, role, round, attempt, agent, state, log_path)
           values ($1, $2, $3, $4, 0, 1, 'simulated', 'succeeded', 'l')`,
          [randomUUID(), task.rows[0]!.id, step, role],
        );
      for (const [sha, passed] of [
        ['passed', true],
        ['failed', false],
      ])
        await pool.query(
          `insert into baseline_checks (repo, base_sha, passed, findings, log_tail, seconds, checked_at)
           values ('k/one', $1, $2, '[]', '[]', 1, now())`,
          [sha, passed],
        );

      copyFileSync(join(src, '0041_run_kind.sql'), join(dir, '0041_run_kind.sql'));
      await migrate(pool, dir);

      const kinds = await pool.query('select step, kind from runs order by step');
      expect(kinds.rows).toEqual([
        { step: 'baseline', kind: 'baseline' },
        { step: 'code', kind: 'agent' },
        { step: 'spec', kind: 'agent' },
        { step: 'sync', kind: 'sync' },
      ]);
      expect((await pool.query('select base_sha from baseline_checks')).rows).toEqual([{ base_sha: 'passed' }]);
      await expect(pool.query("update runs set kind = 'other'")).rejects.toMatchObject({
        constraint: 'runs_kind_check',
      });
      await expect(
        pool.query(
          `insert into runs (id, task_id, step, role, round, attempt, agent, state, log_path)
           values ($1, $2, 'code', 'code', 0, 2, 'simulated', 'succeeded', 'l')`,
          [randomUUID(), task.rows[0]!.id],
        ),
      ).rejects.toMatchObject({ column: 'kind' });
    } finally {
      await pool.end();
      await db.pool.query(`drop database ${name}`);
    }
  });

  it('reports a migration of the database that has no file', async () => {
    const all = migrationFiles(folder({}));
    const status = await migrationStatus(db.pool, folder({}, true));
    expect(status).toEqual({ pending: [], unknown: [all[all.length - 1]] });
  });
});

describe('migrationStatus without the table', () => {
  it('lists all files as pending and creates no table', async () => {
    const queries: string[] = [];
    const pool = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [{ t: null }] };
      },
    } as unknown as pg.Pool;
    const dir = mkdtempSync(join(tmpdir(), 'factory-migrations-'));
    writeFileSync(join(dir, '0002_b.sql'), '');
    writeFileSync(join(dir, '0001_a.sql'), '');
    expect(await migrationStatus(pool, dir)).toEqual({ pending: ['0001_a', '0002_b'], unknown: [] });
    expect(queries.every((q) => q.trim().startsWith('select'))).toBe(true);
  });
});

describe.skipIf(!db.available)('the saved branches on PostgreSQL', () => {
  it('replaces the record of a branch and finds the head of its task', async () => {
    const t = await newTask();
    const branches = db.store.savedBranches;
    await db.store.prs.setTaskBranch(t.id, 'factory/saved', 'abc');
    await branches.set(REPO, 'factory/saved', { sha: 'one', bundleSha256: 'sum' });
    await branches.set(REPO, 'factory/saved', { sha: 'two', bundleSha256: null });
    expect(await branches.get(REPO, 'factory/saved')).toEqual({ sha: 'two', bundleSha256: null });
    expect(await branches.headSha(REPO, 'factory/saved')).toBe('abc');
  });
});
