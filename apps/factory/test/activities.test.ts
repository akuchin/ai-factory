import { afterEach, describe, expect, it } from 'vitest';
import { ActivityCancellationDetails, ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { type Emit, LEGACY_PIPELINE, ZERO_USAGE } from '@ai-factory/shared';
import { SimulatedRunner } from '../src/runner/simulated';
import { activityEnv, GitEditAgent, ScriptedAgent } from './helpers/activities-env';

type Env = Awaited<ReturnType<typeof activityEnv>>;
let current: Env | null = null;
const open = async (...a: Parameters<typeof activityEnv>) => (current = await activityEnv(...a));
afterEach(() => {
  current?.cleanup();
  current = null;
});

const sleepUntilAbort = (signal: AbortSignal) =>
  new Promise<void>((res) => (signal.aborted ? res() : signal.addEventListener('abort', () => res(), { once: true })));
const usage = (costUsd: number) => ({ ...ZERO_USAGE, costUsd });
const emitAgent = (emit: Emit, costUsd: number) => emit('agent', { type: 'usage', usage: usage(costUsd) });
const scripted = (script: ConstructorParameters<typeof ScriptedAgent>[0]) => ({ scripted: new ScriptedAgent(script) });

describe('runAgentStep', () => {
  it('R3: a code step with the simulated agent succeeds and the log ends with run.finished', async () => {
    const t = await open();
    const r = await t.run(t.stepInput('code'));
    expect(r.outcome).toBe('succeeded');
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]!.state).toBe('succeeded');
    expect(t.events(t.runs[0]!.id).at(-1)).toMatchObject({ type: 'run.finished', outcome: 'succeeded' });
  });

  it('uses the legacy model for a step with no model', async () => {
    const models: unknown[] = [];
    const t = await open({
      agents: scripted(async (i) => {
        models.push(i.step.model);
        return {};
      }),
    });
    const input = t.stepInput('code', { agent: 'scripted' });
    const step = { ...input.step, model: undefined } as unknown as typeof input.step;
    const r = await t.run({ ...input, step });
    expect(r.outcome).toBe('succeeded');
    expect(models).toEqual([LEGACY_PIPELINE.model]);
  });

  it('R4: the time limit gives the outcome failed, with no throw', async () => {
    const t = await open({
      agents: scripted(async (_i, ctx) => {
        await sleepUntilAbort(ctx.signal);
        return {};
      }),
    });
    const r = await t.run(t.stepInput('code', { agent: 'scripted', maxSeconds: 1 }));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/time limit/);
    expect(t.runs[0]!.state).toBe('failed');
  });

  describe('a slow save of the result', () => {
    const maxGap = (times: number[]) => Math.max(...times.slice(1).map((x, i) => x - times[i]!));
    const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));

    it('R29-1: the heartbeat continues during the save and the step ends one time', async () => {
      const t = await open({ saveDelayMs: 5000 });
      const start = Date.now();
      const r = await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
      const end = Date.now();
      expect(r.outcome).toBe('succeeded');
      expect(t.runs).toHaveLength(1);
      expect(t.runs[0]!.state).toBe('succeeded');
      expect(t.heartbeats.filter((h) => h > end - 4500)).not.toHaveLength(0);
      expect(t.heartbeats.length).toBeGreaterThanOrEqual(2);
      expect(maxGap([start, ...t.heartbeats, end])).toBeLessThan(15000);
    }, 20000);

    it('R29-2: the time limit does not fire during the save', async () => {
      const t = await open({ saveDelayMs: 2500 });
      const r = await t.run(t.stepInput('spec', { maxSeconds: 1 }, { specMode: 'new' }));
      expect(r.outcome).toBe('succeeded');
      expect(r.error).toBeUndefined();
    }, 20000);

    it('R29-3: no heartbeat follows after the step returns', async () => {
      const t = await open({ saveDelayMs: 100 });
      await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
      const n = t.heartbeats.length;
      await wait(2500);
      expect(t.heartbeats).toHaveLength(n);
    }, 20000);

    it('R29-3: no heartbeat follows after the save throws', async () => {
      const t = await open({ saveDelayMs: 100, saveFails: true });
      await expect(t.run(t.stepInput('spec', {}, { specMode: 'new' }))).rejects.toThrow();
      const n = t.heartbeats.length;
      await wait(2500);
      expect(t.heartbeats).toHaveLength(n);
    }, 20000);
  });

  it('R5: the cost limit gives the outcome failed, with no spec version and no checkpoint', async () => {
    const t = await open({
      agents: scripted(async (_i, ctx) => {
        emitAgent(ctx.emit, 3);
        return { checkpoint: new TextEncoder().encode('notes'), usage: usage(3) };
      }),
    });
    const r = await t.run(t.stepInput('code', { agent: 'scripted', maxCostUsd: 1 }));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/cost limit/);
    expect(r.specVersion).toBeUndefined();
    expect(t.checkpoints).toHaveLength(0);
    expect(t.runs[0]!.state).toBe('failed');
  });

  it('R6: Stop (cancelRequested) throws CancelledFailure and the run is cancelled', async () => {
    let t!: Env;
    t = await open({
      agents: scripted(async (_i, ctx) => {
        ctx.emit('agent', { type: 'message', role: 'assistant', text: 'start' });
        t.env.cancel('CANCELLED', new ActivityCancellationDetails({ cancelRequested: true }));
        await sleepUntilAbort(ctx.signal);
        return {};
      }),
    });
    await expect(t.run(t.stepInput('code', { agent: 'scripted' }))).rejects.toBeInstanceOf(CancelledFailure);
    expect(t.runs[0]!.state).toBe('cancelled');
  });

  it('R7: a worker shutdown throws a retryable WorkerShutdown and the run is interrupted', async () => {
    let t!: Env;
    t = await open({
      agents: scripted(async (_i, ctx) => {
        ctx.emit('agent', { type: 'message', role: 'assistant', text: 'start' });
        t.env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));
        await sleepUntilAbort(ctx.signal);
        return {};
      }),
    });
    const err = await t.run(t.stepInput('code', { agent: 'scripted' })).catch((e) => e);
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({ type: 'WorkerShutdown', nonRetryable: false });
    expect(t.runs[0]!.state).toBe('interrupted');
  });

  it('R8: a secret that factory.yaml does not define gives the outcome failed, with no throw', async () => {
    const t = await open({ docker: true, agents: { 'git-edit': new GitEditAgent({ 'a.txt': 'a' }) } });
    const r = await t.run(t.stepInput('code', { agent: 'git-edit', secrets: ['missing-secret'] }));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/missing-secret/);
    expect(t.runs[0]!.state).toBe('failed');
  });

  it('R9: an error of the runner is thrown, so that Temporal repeats the step, and the run failed', async () => {
    class DownRunner extends SimulatedRunner {
      override async start(): Promise<never> {
        throw new Error('runner down');
      }
    }
    const t = await open({ runner: new DownRunner('down', 'local', 1) });
    await expect(t.run(t.stepInput('code'))).rejects.toThrow('runner down');
    expect(t.runs[0]!.state).toBe('failed');
  });

  describe('the keys of the result', () => {
    const keys = (r: object) => Object.keys(JSON.parse(JSON.stringify(r)));
    const common = ['step', 'outcome', 'summary', 'findings'];

    it('spec: the common keys and the spec keys', async () => {
      const t = await open({ issueBody: 'Write a spec.' });
      const r = await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
      expect(keys(r)).toEqual([...common, 'specVersion', 'mermaidErrors', 'openQuestions']);
    });

    it('code: checkFailed only when the check ran', async () => {
      const t = await open();
      expect(keys(await t.run(t.stepInput('code')))).toEqual(common);
      const check = { script: '#!/bin/sh\nexit 0\n', source: 'command', maxSeconds: 60 };
      expect(keys(await t.run(t.stepInput('code', {}, { check })))).toEqual([...common, 'checkFailed']);
    });

    it('a failed run: the common keys and error', async () => {
      const t = await open({
        agents: scripted(async (_i, ctx) => {
          await sleepUntilAbort(ctx.signal);
          return {};
        }),
      });
      const r = await t.run(t.stepInput('spec', { agent: 'scripted', maxSeconds: 1 }));
      expect(keys(r)).toEqual([...common, 'error']);
    });
  });

  it('R10: a failed check gives checkFailed and a blocking finding of the check', async () => {
    const t = await open({ issueBody: 'Do the work. sim:check' });
    const check = { script: '#!/bin/sh\nexit 0\n', source: 'command', maxSeconds: 60 };
    const r = await t.run(t.stepInput('code', {}, { check }));
    expect(r.checkFailed).toBe(true);
    expect(r.findings.some((f) => f.source === 'check' && f.severity === 'blocking')).toBe(true);
  });

  it.each(['.ai-factory/x', '.github/workflows/ci.yml'])(
    'R11: a change of %s gives a blocking finding with the file',
    async (file) => {
      const t = await open({ docker: true, agents: { 'git-edit': new GitEditAgent({ [file]: 'x\n' }) } });
      const r = await t.run(t.stepInput('code', { agent: 'git-edit' }));
      const finding = r.findings.find((f) => f.severity === 'blocking' && JSON.stringify(f).includes(file));
      expect(finding).toBeDefined();
      expect(JSON.stringify(t.runs[0]!.findings)).toContain(file);
    },
  );

  it('R12: a spec with sim:mermaid saves version 1 with Mermaid errors', async () => {
    const t = await open({ issueBody: 'Write a spec. sim:mermaid' });
    const r = await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
    expect(r.specVersion).toBe(1);
    expect(r.mermaidErrors).toBeGreaterThan(0);
    expect(t.specs[0]!.mermaidErrors.length).toBeGreaterThan(0);
  });

  it('saves the open questions of the spec and gives their number', async () => {
    const t = await open({ issueBody: 'Write a spec. sim:questions' });
    const r = await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
    expect(r.openQuestions).toBe(2);
    expect(t.specs[0]!.questions?.map((q) => q.id)).toEqual(['q1', 'q2']);
  });

  it('gives 0 open questions for an empty questions file', async () => {
    const t = await open({ issueBody: 'Write a spec.' });
    const r = await t.run(t.stepInput('spec', {}, { specMode: 'new' }));
    expect(r.openQuestions).toBe(0);
    expect(t.specs[0]!.questions).toEqual([]);
  });
});
