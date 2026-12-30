import { existsSync } from 'node:fs';
import { runLogPath } from '../src/events/log';
import { memoryRunLogs } from './helpers/memory-run-logs';
import { dockerRunner, simulatedRunner } from './helpers/runners';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockActivityEnvironment } from '@temporalio/testing';
import { ActivityCancellationDetails, CancelledFailure } from '@temporalio/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import { RunnerPool } from '../src/runner/pool';
import type { SimulatedRunner } from '../src/runner/simulated';
import type { Workspace } from '../src/runner/types';
import { expireDetachedRuns, markDetachedRuns, removeOrphanWorkspaces } from '../src/startup/cleanup';
import { parseEvents, Redactor } from '../src/events/log';
import { RunLogWriter } from '../src/events/run-log-writer';
import type { Store } from '../src/db/store';
import { activityEnv, ScriptedAgent } from './helpers/activities-env';

const ac = () => new AbortController().signal;
const LINES = ['cost:1', 'text:a', 'cost:2', 'text:b', 'cost:4', 'text:c'];

const slowRunner = (name = 'sim', slots = 2) =>
  simulatedRunner({ name, slots, responder: () => ({ stdout: LINES, exitCode: 0, durationMs: 600 }) });

async function start(runner: SimulatedRunner, runId: string): Promise<Workspace> {
  const w = await runner.start({ taskId: 1, runId, image: 'x', env: {} }, () => {});
  await runner.execDetached(w, ['agent'], { signal: ac() });
  return w;
}

describe('SimulatedRunner detached exec', () => {
  it('R1-R3: follows from line N, and inspect tells the state before, during, and after the run', async () => {
    const runner = slowRunner();
    expect(await runner.inspect('r1')).toEqual({ workspace: null, started: false, exited: false });
    const w = await runner.start({ taskId: 1, runId: 'r1', image: 'x', env: {} }, () => {});
    expect(await runner.inspect('r1')).toMatchObject({ started: false, exited: false });
    await runner.execDetached(w, ['agent'], { signal: ac() });
    expect(await runner.inspect('r1')).toMatchObject({ started: true, exited: false });
    const seen: [string, number][] = [];
    const r = await runner.follow(w, { fromLine: 4, signal: ac(), onStdout: (l, n) => seen.push([l, n]) });
    expect(r.exitCode).toBe(0);
    expect(seen).toEqual([
      ['text:b', 4],
      ['cost:4', 5],
      ['text:c', 6],
    ]);
    expect(await runner.inspect('r1')).toMatchObject({ started: true, exited: true });
  });

  it('R2: an abort of follow stops the reading and not the process', async () => {
    const runner = slowRunner();
    const w = await start(runner, 'r2');
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await expect(runner.follow(w, { fromLine: 1, signal: abort.signal, onStdout: () => {} })).rejects.toThrow();
    const seen: number[] = [];
    await runner.follow(w, { fromLine: 1, signal: ac(), onStdout: (_l, n) => seen.push(n) });
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe('DockerRunner detached exec', () => {
  it('starts the command detached with no secret value on the command line, and follows from the given line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
    writeFileSync(
      join(dir, 'docker'),
      '#!/bin/sh\nprintf "%s" "$*" | tr "\\n" " " >> "$(dirname "$0")/log"\necho >> "$(dirname "$0")/log"\ncase "$*" in *"cat /work/run/exit"*) echo 7;; esac\nexit 0\n',
    );
    chmodSync(join(dir, 'docker'), 0o755);
    const runner = dockerRunner({ name: 'd', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    const w = { id: 'abc123', runner: 'd', runId: 'r' };
    await runner.execDetached(w, ['sh', '-c', 'echo hi'], { signal: ac(), env: { KEY: 'v' } });
    const r = await runner.follow(w, { fromLine: 3, signal: ac(), onStdout: () => {} });
    expect(r.exitCode).toBe(7);
    const log = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n');
    expect(log[0]).toMatch(/^exec --detach --workdir \/work --env KEY abc123 .* sh -c echo hi$/);
    expect(log[0]).not.toContain('KEY=');
    expect(log[1]).toMatch(/ 3$/);
  });
});

type Env = Awaited<ReturnType<typeof activityEnv>>;
let current: Env | null = null;
afterEach(() => {
  current?.cleanup();
  current = null;
});

const agentOf = (onLine?: (line: string, n: number) => void) =>
  new ScriptedAgent(async (_i, ctx) => {
    if (!ctx.reconnect) await ctx.runner.execDetached(ctx.workspace, ['agent'], { signal: ctx.signal });
    let cost = 0;
    const r = await ctx.runner.follow(ctx.workspace, {
      fromLine: 1,
      signal: ctx.signal,
      onStdout: (line, n) => {
        onLine?.(line, n);
        if (line.startsWith('cost:')) {
          cost = Number(line.slice(5));
          ctx.emit('agent', { type: 'usage', usage: { ...ZERO_USAGE, costUsd: cost }, streamLine: n });
        } else ctx.emit('agent', { type: 'message', role: 'assistant', text: line, streamLine: n });
      },
    });
    return { usage: { ...ZERO_USAGE, costUsd: cost }, summary: `exit ${r.exitCode}` };
  });

async function setup(runner: SimulatedRunner, onLine?: (line: string, n: number) => void) {
  const t = await activityEnv({ runner, agents: { scripted: agentOf(onLine) } });
  current = t;
  return t;
}

const shutdown = (env: MockActivityEnvironment) =>
  env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));

const detach = (run: Promise<unknown>) => expect(run).rejects.toMatchObject({ type: 'WorkerShutdown' });

describe('reconnect of runAgentStep', () => {
  it('leaves the run and its workspace to the writer of a different attempt after a log conflict', async () => {
    const runner = slowRunner();
    let t!: Env;
    const agent = new ScriptedAgent(async (input, ctx) => {
      const runId = input.runId;
      t.runLogs.rows.push({
        runId,
        writer: 'other',
        firstSeq: 1,
        lastSeq: 9,
        lastStreamLine: 0,
        finished: false,
        events: '',
      });
      await ctx.saveLog?.();
      return {};
    });
    t = await activityEnv({ runner, agents: { scripted: agent } });
    current = t;
    const run = new MockActivityEnvironment().run(
      t.activities.runAgentStep,
      t.stepInput('code', { agent: 'scripted' }),
    );
    await expect(run).rejects.toMatchObject({ type: 'RunLogConflict', nonRetryable: false });
    expect(t.runs[0]!.state).toBe('running');
    expect((await runner.inspect(t.runs[0]!.id)).workspace).not.toBeNull();
    expect(t.runLogs.rows).toHaveLength(1);
  });

  it('T2: a shutdown in the middle of the output keeps the run, and the new attempt continues it with no gap', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 3 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    const err = await first.run(t.activities.runAgentStep, input).catch((e) => e);
    expect(err).toMatchObject({ type: 'WorkerShutdown' });
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]!.state).toBe('detached');
    const runId = t.runs[0]!.id;
    expect((await runner.inspect(runId)).workspace).not.toBeNull();

    first = null;
    const before = t.events(runId);
    t.loseDisk();
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.events(runId).slice(0, before.length)).toEqual(before);
    expect(existsSync(runLogPath(t.config.dataDir, 1, runId))).toBe(false);
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ id: runId, state: 'succeeded', usage: { costUsd: 4 } });
    const events = t.events(runId);
    const texts = events.filter((e) => e.type === 'message').map((e) => e.text);
    expect(texts).toEqual(['text:a', 'text:b', 'text:c']);
    expect(events.map((e) => e.seq)).toEqual(events.map((_e, i) => i + 1));
    expect((await runner.inspect(runId)).workspace).toBeNull();
  });

  it('T3: the agent ends while no worker runs, and the new attempt completes with the real result', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 1 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    await vi.waitFor(async () => expect(await runner.inspect(t.runs[0]!.id)).toMatchObject({ exited: true }), 5000);
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ state: 'succeeded', usage: { costUsd: 4 } });
  });

  it('T4: a missing container gives a new run and the old run is interrupted', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 2 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    const old = t.runs[0]!;
    const found = (await runner.inspect(old.id)).workspace;
    await runner.remove(found!);
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.runs).toHaveLength(2);
    expect(t.runs[0]!.state).toBe('interrupted');
    expect(t.runs[1]!.state).toBe('succeeded');
  });

  it('T5: Stop after a reconnect removes the workspace and the run is cancelled', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    let second: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 2 && first) shutdown(first);
      if (n === 4 && second) second.cancel('CANCELLED', new ActivityCancellationDetails({ cancelRequested: true }));
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    second = new MockActivityEnvironment();
    await expect(second.run(t.activities.runAgentStep, input)).rejects.toBeInstanceOf(CancelledFailure);
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]!.state).toBe('cancelled');
    expect((await runner.inspect(t.runs[0]!.id)).workspace).toBeNull();
  });

  it('T7: the time limit counts from the start of the run', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 2 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted', maxSeconds: 60 });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    t.runs[0]!.startedAt = new Date(Date.now() - 120_000).toISOString();
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/time limit/);
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]!.state).toBe('failed');
  });

  it('has no setup limit after a reconnect', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const agent = Object.defineProperty(
      agentOf((_l, n) => {
        if (n === 1 && first) shutdown(first);
      }),
      'usesRepository',
      { value: true },
    );
    const t = await activityEnv({ runner, agents: { scripted: agent } });
    current = t;
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    Object.assign(runner, { setupSeconds: 0.05 });
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.runs).toHaveLength(1);
  });

  it('the reconnect takes a slot above the slots of a full runner', async () => {
    const runner = slowRunner('sim', 1);
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 2 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    const input = t.stepInput('code', { agent: 'scripted' });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    const busy: number[] = [];
    Object.assign(t.store.runners, { setRunnerBusy: async (_name: string, n: number) => void busy.push(n) });
    const other = await t.pool.acquire(ac(), () => {});
    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.runs).toHaveLength(1);
    await other.release();
    expect(busy).toEqual([1, 2, 1, 0]);
  });

  it('keeps the run at a shutdown during the check, and runs only the check again', async () => {
    let checks = 0;
    let agents = 0;
    let first: MockActivityEnvironment | null = null;
    const runner = simulatedRunner({
      responder: (cmd) => {
        if (cmd.join(' ').includes('/work/check/check.sh')) {
          checks++;
          if (first) setTimeout(shutdown, 20, first);
          return { stdout: ['check'], exitCode: 0, durationMs: first ? 60_000 : 0 };
        }
        agents++;
        return { stdout: LINES, exitCode: 0, durationMs: 0 };
      },
    });
    const t = await setup(runner);
    first = new MockActivityEnvironment();
    const check = { script: 'true', source: 'c.sh', maxSeconds: 120 };
    const input = t.stepInput('code', { agent: 'scripted' }, { check });
    await detach(first.run(t.activities.runAgentStep, input));
    first = null;
    const runId = t.runs[0]!.id;
    expect(t.runs[0]!.state).toBe('detached');

    const r = await new MockActivityEnvironment().run(t.activities.runAgentStep, input);
    expect(r.outcome).toBe('succeeded');
    expect(t.runs.map((run) => [run.id, run.state])).toEqual([[runId, 'succeeded']]);
    expect({ agents, checks }).toEqual({ agents: 1, checks: 2 });
  });

  it('T8: a shutdown keeps the workspace', async () => {
    const runner = slowRunner();
    let first: MockActivityEnvironment | null = null;
    const t = await setup(runner, (_l, n) => {
      if (n === 1 && first) shutdown(first);
    });
    first = new MockActivityEnvironment();
    await detach(first.run(t.activities.runAgentStep, t.stepInput('code', { agent: 'scripted' })));
    expect(await runner.listOrphans(new Set())).toHaveLength(1);
  });
});

describe('cleanup at the start', () => {
  const fakeStore = (rows: { id: string; runner: string | null }[]) => {
    const state = { detached: rows, expired: [] as { id: string; runner: string | null; taskId: number }[] };
    return {
      state,
      store: {
        runs: { markAllDetached: async () => state.detached, expireDetached: async () => state.expired },
        runLogs: memoryRunLogs().repo,
      } as unknown as Store,
    };
  };

  it('T6: marks runs detached, keeps their containers, and removes the containers that no step took', async () => {
    const runner = slowRunner();
    const kept = await start(runner, 'kept');
    await start(runner, 'orphan');
    const pool = new RunnerPool([runner], {} as Store);
    const f = fakeStore([{ id: 'kept', runner: 'sim' }]);
    const ids = await markDetachedRuns({ store: f.store, pool });
    expect([...ids]).toEqual(['kept']);
    await removeOrphanWorkspaces([runner], () => false, ids);
    expect((await runner.listOrphans(new Set())).map((w) => w.runId)).toEqual(['kept']);

    f.state.expired = [{ id: 'kept', runner: 'sim', taskId: 1 }];
    await expireDetachedRuns({
      store: f.store,
      pool,
      redactor: new Redactor([]),
    });
    expect(await runner.listOrphans(new Set())).toEqual([]);
    void kept;
  });

  it('ends the log of an expired run as interrupted and keeps its events', async () => {
    const f = fakeStore([]);
    const redactor = new Redactor([]);
    const writer = new RunLogWriter(f.store.runLogs, { taskId: 1, runId: 'gone', redactor });
    writer.emit('agent', { type: 'log', level: 'info', text: 'earlier work' });
    await writer.flush();
    f.state.expired = [{ id: 'gone', runner: null, taskId: 1 }];
    await expireDetachedRuns({ store: f.store, pool: new RunnerPool([slowRunner()], {} as Store), redactor });
    const chunks = await f.store.runLogs.read('gone', 1);
    const events = parseEvents(chunks.flatMap((c) => c.events.split('\n')));
    expect(events).toMatchObject([
      { type: 'log', text: 'earlier work' },
      { type: 'run.finished', outcome: 'interrupted' },
    ]);
  });
});
