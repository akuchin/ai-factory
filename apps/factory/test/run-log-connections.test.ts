import { MockActivityEnvironment } from '@temporalio/testing';
import { ActivityCancellationDetails } from '@temporalio/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { PromptService } from '../src/prompts/service';
import { parseEvents } from '../src/events/log';
import { RUN_LOG_LIMITS } from '../src/events/run-log-writer';
import { SimulatedRunner } from '../src/runner/simulated';
import { HEARTBEAT_INTERVAL_MS } from '../src/temporal/heartbeat';
import { activityEnv, ScriptedAgent } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';
import { scriptedDocker } from './helpers/fake-docker';
import { memoryObjects } from './helpers/memory-objects';
import { simulatedRunner } from './helpers/runners';

type Env = Awaited<ReturnType<typeof activityEnv>>;
let current: Env | null = null;
const limits = { ...RUN_LOG_LIMITS };
const open = async (...a: Parameters<typeof activityEnv>) => (current = await activityEnv(...a));
afterEach(() => {
  vi.useRealTimers();
  Object.assign(RUN_LOG_LIMITS, limits);
  current?.cleanup();
  current = null;
});

function gate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

function blockAppends(t: Env) {
  const append = t.runLogs.repo.append.bind(t.runLogs.repo);
  const database = gate();
  let down = false;
  t.runLogs.repo.append = async (chunk) => {
    if (down) await database.wait;
    await append(chunk);
  };
  return {
    stop: () => {
      down = true;
    },
    stopped: () => down,
    start: database.release,
  };
}

const logging = new ScriptedAgent((_i, ctx) => {
  ctx.emit('agent', { type: 'log', level: 'info', text: 'agent work' });
  return {};
});

describe('the end of a run', () => {
  it('uploads one complete file, and the step does not wait for a slow store', async () => {
    const memory = memoryObjects('s3');
    const store = gate();
    const t = await open({
      agents: { scripted: logging },
      logStore: {
        ...memory.store,
        put: async (...a) => {
          await store.wait;
          await memory.store.put(...a);
        },
      },
    });
    await t.run(t.stepInput('code', { agent: 'scripted' }));
    expect(memory.objects.size).toBe(0);
    store.release();
    await vi.waitFor(() => expect(t.runLogs.rows).toHaveLength(0));
    const file = Buffer.from(memory.objects.get(`runs/1/${t.runs[0]!.id}.jsonl`) ?? []).toString();
    const events = parseEvents(file.split('\n'));
    expect(events.map((e) => e.seq)).toEqual(events.map((_e, i) => i + 1));
    expect(events.at(-1)?.type).toBe('run.finished');
  });

  it('uploads nothing for a detached run', async () => {
    const memory = memoryObjects('s3');
    const env = new MockActivityEnvironment();
    const agent = new ScriptedAgent(async (_i, ctx) => {
      ctx.emit('agent', { type: 'log', level: 'info', text: 'agent work' });
      env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));
      await vi.waitFor(() => expect(ctx.signal.aborted).toBe(true));
      throw new Error('aborted');
    });
    const t = await open({ agents: { scripted: agent }, logStore: memory.store });
    const run = env.run(t.activities.runAgentStep, t.stepInput('code', { agent: 'scripted' }));
    await expect(run).rejects.toMatchObject({ type: 'WorkerShutdown' });
    expect(t.runs[0]!.state).toBe('detached');
    await new Promise((resolve) => setImmediate(resolve));
    expect(memory.objects.size).toBe(0);
    expect(t.runLogs.text(t.runs[0]!.id)).toContain('agent work');
  });
});

describe('a new attempt', () => {
  it('ends the log of the old run as interrupted and keeps its events', async () => {
    const t = await open({ agents: { scripted: logging } });
    await t.run(t.stepInput('code', { agent: 'scripted' }));
    const old = t.runs[0]!;
    old.state = 'running';
    expect(t.runLogs.rows.pop()?.events).toContain('"run.finished"');
    const before = t.events(old.id);
    await t.run(t.stepInput('code', { agent: 'scripted' }));
    const after = t.events(old.id);
    expect(after.slice(0, -1)).toEqual(before);
    expect(after.at(-1)).toMatchObject({ type: 'run.finished', outcome: 'interrupted' });
  });
});

describe('the heartbeat of a run', () => {
  it.each([
    ['the end of the run waits for its log', false],
    ['a new attempt waits for the log of the old run', true],
  ])('continues while %s', async (_name, oldRun) => {
    let lastWords = () => {};
    const agent = new ScriptedAgent((_i, ctx) => {
      lastWords = () => ctx.emit('agent', { type: 'log', level: 'info', text: 'last words' });
      return {};
    });
    const t = await open({ agents: { scripted: agent } });
    const database = blockAppends(t);
    if (oldRun) {
      await t.store.runs.startRun({ id: 'old', step: 'code', role: 'code', kind: 'agent', attempt: 1 } as never);
      database.stop();
    } else {
      t.store.runs.finishRun = async () => {
        lastWords();
        database.stop();
        throw new Error('the row of the run is not saved');
      };
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    let ended = false;
    const settled = t
      .run(t.stepInput('code', { agent: 'scripted' }))
      .then(
        () => null,
        (err: Error) => err.message,
      )
      .finally(() => (ended = true));
    await vi.waitFor(() => expect(database.stopped()).toBe(true), { timeout: 10_000 });
    await vi.advanceTimersByTimeAsync(10 * HEARTBEAT_INTERVAL_MS);
    const seen = t.heartbeats.length;
    await vi.advanceTimersByTimeAsync(10 * HEARTBEAT_INTERVAL_MS);
    expect(ended).toBe(false);
    expect(t.heartbeats.length).toBeGreaterThanOrEqual(seen + 9);
    database.start();
    await vi.waitFor(() => expect(ended).toBe(true), { timeout: 10_000 });
    expect(await settled).toBe(oldRun ? null : 'the row of the run is not saved');
  });
});

const LINES = 300;
const numbers = Array.from({ length: LINES }, (_v, i) => i + 1);

class CountingRunner extends SimulatedRunner {
  seen = 0;
  onLine: () => void = () => {};
  private count = (line: string) => {
    if (!/line-\d+;/.test(line)) return;
    this.seen++;
    this.onLine();
  };
  override exec(...[ws, cmd, opts]: Parameters<SimulatedRunner['exec']>) {
    return super.exec(ws, cmd, {
      ...opts,
      onStdout: (line) => {
        this.count(line);
        opts.onStdout?.(line);
      },
    });
  }
  override follow(...[ws, opts]: Parameters<SimulatedRunner['follow']>) {
    return super.follow(ws, {
      ...opts,
      onStdout: (line, n) => {
        this.count(line);
        opts.onStdout(line, n);
      },
    });
  }
}

describe('the limit of the log buffer', () => {
  const claudeLine = (n: number) =>
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `line-${n};` }] } });

  it.each([
    ['the prepare script', 'prepare-run.sh', (n: number) => `line-${n};`],
    ['the agent', 'claude', claudeLine],
    ['the check script', '/work/check/check.sh', (n: number) => `line-${n};`],
  ])('stops the reading of the output of %s until the database answers', async (_name, command, line) => {
    Object.assign(RUN_LOG_LIMITS, { batchMs: 10, stopBytes: 4000, resumeBytes: 2000 });
    const runner = simulatedRunner(
      {
        responder: (cmd) => ({
          stdout: cmd.join(' ').includes(command) ? numbers.map(line) : [],
          exitCode: 0,
          durationMs: 0,
        }),
      },
      CountingRunner,
    );
    const claude = new ClaudeCodeAgent(
      { models: { 'x-strong': 'a', strong: 'a', base: 'a', light: 'a' }, credentialEnv: ['A'], image: 'x' },
      await PromptService.create(),
      () => 30,
      () => true,
      { A: 'a' },
    );
    const script = { script: 'true', source: 'c.sh', maxSeconds: 3600 };
    const pipeline = defaultPipeline('claude-code');
    const t = await open({
      agents: { 'claude-code': claude, scripted: logging },
      runner: Object.defineProperty(runner, 'type', { value: 'docker' }),
      pipeline: { ...pipeline, prepare: script, check: script },
    });
    const database = blockAppends(t);
    runner.onLine = database.stop;
    const input = command.includes('check')
      ? t.stepInput('code', { agent: 'scripted' }, { check: script })
      : t.stepInput('code', pipeline.code);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let ended = false;
    const run = t.run(input).finally(() => (ended = true));
    await vi.waitFor(() => expect(database.stopped()).toBe(true), { timeout: 10_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runner.seen).toBeLessThan(LINES);
    database.start();
    await vi.waitFor(
      async () => {
        await vi.advanceTimersByTimeAsync(1000);
        expect(ended).toBe(true);
      },
      { timeout: 10_000 },
    );
    await run;
    const logged = t.runLogs.text(t.runs[0]!.id).match(/line-\d+;/g) ?? [];
    expect(logged.map((m) => Number(m.slice(5, -1)))).toEqual(numbers);
  });

  it.each(['exec', 'follow'] as const)('stops the reading of the Docker output of %s', async (method) => {
    const docker = scriptedDocker(`case "$*" in *"cat /work/run/exit"*) echo 0;; *) seq 1 200000;; esac`);
    const ws = { id: 'abc123', runner: 'test', runId: 'r' };
    const log = gate();
    let full = true;
    let seen = 0;
    const o = {
      signal: new AbortController().signal,
      waitForLog: () => (full ? log.wait : null),
      onStdout: () => void seen++,
    };
    const run = method === 'exec' ? docker.runner.exec(ws, ['x'], o) : docker.runner.follow(ws, { ...o, fromLine: 1 });
    await vi.waitFor(() => expect(seen).toBeGreaterThan(0));
    const held = seen;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toBe(held);
    expect(held).toBeLessThan(200_000);
    full = false;
    log.release();
    await run;
    expect(seen).toBeGreaterThanOrEqual(200_000);
  });
});
