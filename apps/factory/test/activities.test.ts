import { simulatedRunner } from './helpers/runners';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityCancellationDetails, ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { type Emit, LEGACY_PIPELINE, ZERO_USAGE } from '@ai-factory/shared';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { PromptService } from '../src/prompts/service';
import { SimulatedRunner } from '../src/runner/simulated';
import { abortableSleep } from '../src/util';
import type { Runner } from '../src/runner/types';
import { INFRA_FAILURE, SETUP_LIMIT_FAILURE } from '../src/temporal/failures';
import { HEARTBEAT_INTERVAL_MS } from '../src/temporal/heartbeat';
import { defaultPipeline } from './helpers/defaults';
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
    afterEach(() => vi.useRealTimers());

    const slowSave = async (input: (t: Env) => Parameters<Env['run']>[0], fails = false) => {
      const t = await open();
      const saveSpec = t.store.spec.saveSpec.bind(t.store.spec);
      let started = () => {};
      let release = () => {};
      const saving = new Promise<void>((res) => (started = res));
      const released = new Promise<void>((res) => (release = res));
      Object.assign(t.store.spec, {
        saveSpec: async (...a: Parameters<typeof saveSpec>) => {
          started();
          await released;
          if (fails) throw new Error('The save failed.');
          return saveSpec(...a);
        },
      });
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const result = t.run(input(t));
      await saving;
      return { t, result, release };
    };

    it('the heartbeat continues during the save, and the step ends one time', async () => {
      const { t, result, release } = await slowSave((e) => e.stepInput('spec', {}, { specMode: 'new' }));
      const before = t.heartbeats.length;
      await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
      expect(t.heartbeats.length).toBeGreaterThanOrEqual(before + 3);
      release();
      expect((await result).outcome).toBe('succeeded');
      expect(t.runs.map((r) => r.state)).toEqual(['succeeded']);
    });

    it('the time limit does not fire during the save', async () => {
      const { result, release } = await slowSave((e) => e.stepInput('spec', { maxSeconds: 60 }, { specMode: 'new' }));
      await vi.advanceTimersByTimeAsync(120_000);
      release();
      const r = await result;
      expect(r.outcome).toBe('succeeded');
      expect(r.error).toBeUndefined();
    });

    it.each([
      { end: 'returns', fails: false },
      { end: 'throws', fails: true },
    ])('no heartbeat follows after the save $end', async ({ fails }) => {
      const { t, result, release } = await slowSave((e) => e.stepInput('spec', {}, { specMode: 'new' }), fails);
      release();
      if (fails) await expect(result).rejects.toThrow('The save failed.');
      else await result;
      const n = t.heartbeats.length;
      await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
      expect(t.heartbeats).toHaveLength(n);
    });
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

  it('R12: a worker shutdown throws a retryable WorkerShutdown and the run is detached', async () => {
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
    expect(t.runs[0]!.state).toBe('detached');
  });

  it('R8: a secret that factory.yaml does not define gives the outcome failed, with no throw', async () => {
    const t = await open({ docker: true, agents: { 'git-edit': new GitEditAgent({ 'a.txt': 'a' }) } });
    const r = await t.run(t.stepInput('code', { agent: 'git-edit', secrets: ['missing-secret'] }));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/missing-secret/);
    expect(t.runs[0]!.state).toBe('failed');
  });

  it.each([
    {
      kind: 'an error of the runner',
      thrown: new Error('runner down'),
      type: INFRA_FAILURE,
    },
    {
      kind: 'a non-retryable failure',
      thrown: ApplicationFailure.nonRetryable('runner down', 'NoBaseBranch'),
      type: 'NoBaseBranch',
    },
  ])('$kind fails the run and stops Temporal from a repeat', async ({ thrown, type }) => {
    class DownRunner extends SimulatedRunner {
      override async start(): Promise<never> {
        throw thrown;
      }
    }
    const t = await open({ runner: simulatedRunner({ name: 'down' }, DownRunner) });
    await expect(t.run(t.stepInput('code'))).rejects.toMatchObject({
      type,
      nonRetryable: true,
      message: 'runner down',
    });
    expect(t.runs[0]!.state).toBe('failed');
  });

  describe('the fields of the saved result', () => {
    const fields = (r: object) => Object.keys(JSON.parse(JSON.stringify(r)));
    const specFields = ['specVersion', 'mermaidErrors', 'openQuestions'];

    it('a spec run has the spec fields and no code field', async () => {
      const t = await open({ issueBody: 'Write a spec.' });
      const found = fields(await t.run(t.stepInput('spec', {}, { specMode: 'new' })));
      expect(found).toEqual(expect.arrayContaining(['step', 'outcome', 'summary', 'findings', ...specFields]));
      expect(found).not.toContain('checkFailed');
    });

    it('a code run has checkFailed only when the check ran', async () => {
      const t = await open();
      const without = fields(await t.run(t.stepInput('code')));
      expect(without).not.toContain('checkFailed');
      for (const field of specFields) expect(without).not.toContain(field);
      const check = { script: '#!/bin/sh\nexit 0\n', source: 'command', maxSeconds: 60 };
      expect(fields(await t.run(t.stepInput('code', {}, { check })))).toContain('checkFailed');
    });

    it('a failed run has the error and no spec field', async () => {
      const t = await open({
        agents: scripted(async (_i, ctx) => {
          await sleepUntilAbort(ctx.signal);
          return {};
        }),
      });
      const found = fields(await t.run(t.stepInput('spec', { agent: 'scripted', maxSeconds: 1 })));
      expect(found).toContain('error');
      for (const field of specFields) expect(found).not.toContain(field);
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

describe('the prepare script of a run', () => {
  it.each([
    { role: 'plan', gets: false },
    { role: 'triage', gets: false },
    { role: 'spec', gets: true },
    { role: 'code', gets: true },
    { role: 'review', gets: true },
    { role: 'qa', gets: true },
  ] as const)('gives it to the role $role: $gets', async ({ role, gets }) => {
    const prepare = { script: 'npm ci', source: 'command', maxSeconds: 60 };
    const seen: unknown[] = [];
    const agent = Object.defineProperty(
      new ScriptedAgent((input) => {
        seen.push(input.prepare);
        return { outcome: 'failed' };
      }),
      'usesWorkspaceInputs',
      { value: true },
    );
    const pipeline = defaultPipeline('scripted');
    const t = await open({ agents: { scripted: agent }, pipeline: { ...pipeline, prepare } });
    await t.run(
      t.stepInput('code', { ...pipeline[role === 'qa' || role === 'review' ? 'code' : role], name: role, role }),
    );
    expect(seen).toEqual([gets ? prepare : null]);
  });
});

describe('the setup limit of an agent run', () => {
  afterEach(() => vi.useRealTimers());

  class StuckRunner extends SimulatedRunner {
    override async start(...[, , signal, onSetup]: Parameters<Runner['start']>): Promise<never> {
      onSetup?.('tools_install');
      await sleepUntilAbort(signal!);
      throw new Error('aborted');
    }
  }

  it('fails a run whose workspace does not start, with the runner and the phase', async () => {
    const t = await open({ runner: simulatedRunner({ name: 'stuck', setupSeconds: 0.05 }, StuckRunner) });
    const error =
      'The setup of the workspace on runner stuck did not end in 0.05 seconds. Phase: the installation of the tools.';
    await expect(t.run(t.stepInput('code'))).rejects.toMatchObject({
      type: SETUP_LIMIT_FAILURE,
      nonRetryable: true,
      message: error,
    });
    expect(t.runs[0]).toMatchObject({ state: 'failed', error });
  });

  it('does not count the wait for a runner slot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const limitSeconds = 60;
    const t = await open({
      agents: scripted(() => ({})),
      runner: simulatedRunner({ setupSeconds: limitSeconds }),
      pipeline: defaultPipeline('scripted'),
    });
    const other = await t.pool.acquire(new AbortController().signal, () => undefined);
    const run = t.run(t.stepInput('code', { agent: 'scripted' }));
    const settled = vi.fn();
    void run.then(settled, settled);
    await vi.waitFor(() => expect(t.runs).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(limitSeconds * 2000);
    expect(settled).not.toHaveBeenCalled();
    expect(t.runs[0]!.state).toBe('running');
    await other.release();
    await vi.waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: 10_000 });
    await expect(run).resolves.toMatchObject({ outcome: 'succeeded' });
  });

  it('does not count the prepare script', async () => {
    const limitSeconds = 60;
    let preparing = false;
    const runner = simulatedRunner({
      setupSeconds: limitSeconds,
      responder: (cmd) => {
        const prepare = cmd.join(' ').includes('prepare-run.sh');
        preparing ||= prepare;
        return { stdout: [], exitCode: 0, durationMs: prepare ? limitSeconds * 3000 : 0 };
      },
    });
    const agent = new ClaudeCodeAgent(
      { models: { 'x-strong': 'a', strong: 'a', base: 'a', light: 'a' }, credentialEnv: ['A'], image: 'x' },
      await PromptService.create(),
      () => 30,
      () => true,
      { A: 'a' },
    );
    const pipeline = defaultPipeline('claude-code');
    const t = await open({
      agents: { 'claude-code': agent },
      runner: Object.defineProperty(runner, 'type', { value: 'docker' }),
      pipeline: { ...pipeline, prepare: { script: 'npm ci', source: 'command', maxSeconds: limitSeconds * 10 } },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = t.run(t.stepInput('code', pipeline.code));
    const settled = run.then(
      () => null,
      (e: unknown) => e,
    );
    await vi.waitFor(() => expect(preparing).toBe(true), { timeout: 10_000 });
    await vi.advanceTimersByTimeAsync(limitSeconds * 4000);
    vi.useRealTimers();
    expect(await settled).toBeNull();
  });
});

describe('a simulated runner with no options', () => {
  afterEach(() => vi.useRealTimers());

  class SlowStartRunner extends SimulatedRunner {
    started = false;
    override async start(...args: Parameters<SimulatedRunner['start']>) {
      this.started = true;
      await abortableSleep(60_000, args[2]);
      return super.start(...args);
    }
  }

  it('does not stop a start that is shorter than the setup limit', async () => {
    const runner = new SlowStartRunner('bare', 'local', 1, { setupSeconds: 3600 });
    const t = await open({ agents: scripted(() => ({})), runner, pipeline: defaultPipeline('scripted') });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = t.run(t.stepInput('code', { agent: 'scripted' }));
    const settled = run.then(
      (r) => r.outcome,
      (e: unknown) => e,
    );
    await vi.waitFor(() => expect(runner.started).toBe(true), { timeout: 10_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(await settled).toBe('succeeded');
  });
});

describe('the setup limit of a run with no repository', () => {
  it('ends when the workspace started, so a longer run of the agent succeeds', async () => {
    const limitSeconds = 0.05;
    const agent = new ScriptedAgent(async () => {
      await new Promise((r) => setTimeout(r, limitSeconds * 4000));
      return {};
    });
    const t = await open({
      agents: { scripted: agent },
      runner: simulatedRunner({ setupSeconds: limitSeconds }),
      pipeline: defaultPipeline('scripted'),
    });
    await expect(t.run(t.stepInput('code', { agent: 'scripted' }))).resolves.toMatchObject({ outcome: 'succeeded' });
  });
});
