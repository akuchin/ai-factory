import { afterEach, describe, expect, it } from 'vitest';
import { ActivityCancellationDetails, ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { type Emit, ZERO_USAGE } from '@ai-factory/shared';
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

  it('R4: the time limit gives the outcome failed, with no throw', async () => {
    const t = await open({ agents: scripted(async (_i, ctx) => (await sleepUntilAbort(ctx.signal), {})) });
    const r = await t.run(t.stepInput('code', { agent: 'scripted', maxSeconds: 1 }));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/time limit/);
    expect(t.runs[0]!.state).toBe('failed');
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
});
