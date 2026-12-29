import { simulatedRunner } from './helpers/runners';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import type { EnvironmentCheckReport, OnboardingReport } from '@ai-factory/shared';
import { SimulatedAgent } from '../src/agent/simulated';
import type { AgentContext, AgentInput, AgentResult } from '../src/agent/types';
import { EMPTY_WORK, type OnboardingWork } from '../src/db/onboarding';
import { Redactor } from '../src/events/log';
import { defaultResponder } from '../src/runner/simulated-responder';
import { createActivities } from '../src/temporal/activities';
import type { Deps } from '../src/temporal/deps';
import { startedOnboarding } from '../src/domain/onboarding';
import { onboardingWorkflow } from '../src/temporal/workflows';
import { activityEnv } from './helpers/activities-env';
import { MemoryCodeHost } from './helpers/memory-code-host';
import { installTestRuntime } from './helpers/temporal-runtime';
import { workflowBundle } from './helpers/workflow-bundle';

const BRANCH = 'ai-factory/bootstrap';
const SECRET = 'project-secret-value-123';
const enc = new TextEncoder();

let temporal: TestWorkflowEnvironment;
const cleanups: (() => void)[] = [];

beforeAll(async () => {
  installTestRuntime();
  temporal = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);
afterAll(async () => {
  await temporal?.teardown();
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

type Tamper = (result: AgentResult, run: number) => AgentResult;

async function setup(o: { tamper?: Tamper; withSecret?: boolean } = {}) {
  const seen: string[] = [];
  const inputs: AgentInput[] = [];
  const runner = simulatedRunner({
    slots: 2,
    responder: (cmd, ws) => {
      seen.push(JSON.stringify(ws.env), ...[...ws.files.values()].map((f) => new TextDecoder().decode(f)));
      return defaultResponder(cmd, ws);
    },
  });
  const env = await activityEnv({ runner });
  cleanups.push(env.cleanup);
  const host = new MemoryCodeHost();
  const simulated = new SimulatedAgent(0);
  const agent = Object.assign(new SimulatedAgent(0), {
    run: async (input: AgentInput, ctx: AgentContext) => {
      inputs.push(input);
      const result = await simulated.run(input, ctx);
      return o.tamper ? o.tamper(result, inputs.length) : result;
    },
  });
  const config = !o.withSecret
    ? env.config
    : {
        ...env.config,
        secrets: { 'deploy-key': { env: 'DEPLOY_KEY_SOURCE' } },
        mcpServers: { docs: { type: 'http' as const, url: 'https://mcp.example.test', readOnly: true } },
        environments: {
          tools: {
            image: 'i',
            volumes: [],
            files: [],
            env: { DEPLOY_KEY: { secret: 'deploy-key' } },
            docker: false,
            tools: {},
          },
        },
        repositories: env.config.repositories.map((r) => ({ ...r, environment: 'tools', mcp: ['docs'] })),
      };
  const repo = config.repositories[0]!.repo;

  let row: { report: OnboardingReport; work: OnboardingWork } | null = null;
  let check: EnvironmentCheckReport | null = null;
  const copy = <T>(value: T): T => structuredClone(value);
  const store = {
    onboarding: {
      getOnboarding: async () => copy(row),
      saveOnboarding: async (_repo: string, report: OnboardingReport, work?: OnboardingWork) => {
        row = { report: copy(report), work: copy(work ?? row!.work) };
      },
    },
    environmentChecks: {
      getEnvironmentCheck: async () => copy(check),
      startEnvironmentCheck: async (_repo: string, report: EnvironmentCheckReport) => {
        if (check?.state === 'running') return false;
        check = copy(report);
        return true;
      },
      finishEnvironmentCheck: async (_repo: string, report: EnvironmentCheckReport) => {
        check = copy(report);
      },
      setBaselineCheck: async () => undefined,
    },
  };
  const redactor = new Redactor([]);
  redactor.add([SECRET]);
  const mirror = {
    fetch: async () => ({ defaultBranch: 'main', baseSha: host.tip }),
    fetchBranch: async () => host.branches.get(BRANCH) ?? null,
    bundle: async () => enc.encode('bundle'),
  };
  const deps = {
    config,
    store,
    codeHost: host,
    mirror,
    pool: env.pool,
    agents: { simulated: agent },
    redactor,
  } as unknown as Deps;

  const run = async (maxRounds = 3) => {
    row = { report: startedOnboarding(repo, maxRounds), work: EMPTY_WORK };
    const taskQueue = `onboarding-${Math.random().toString(36).slice(2)}`;
    const worker = await Worker.create({
      connection: temporal.nativeConnection,
      taskQueue,
      workflowBundle: await workflowBundle(),
      activities: createActivities(deps),
    });
    const limits = { model: 'strong' as const, maxSeconds: 600, maxCostUsd: 5 };
    const failure = await worker
      .runUntil(
        temporal.client.workflow.execute(onboardingWorkflow, {
          taskQueue,
          workflowId: taskQueue,
          args: [{ repo, maxRounds, limits }],
        }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    return { report: row!.report, check, failure };
  };
  return { run, host, inputs, seen, store, deps };
}

const output =
  (name: string, content: Uint8Array | string | null): Tamper =>
  (result) => {
    const outputs = { ...result.outputs };
    if (content === null) delete outputs[name];
    else outputs[name] = typeof content === 'string' ? enc.encode(content) : content;
    return { ...result, outputs };
  };
const PIPELINE = 'out/ai-factory/pipeline.yaml';
const CHECK = 'version: 1\ncheck:\n  run: .ai-factory/check.sh\n';

describe('onboarding run', () => {
  it('passes in the second round and opens a normal PR with the files and both rounds', async () => {
    const t = await setup();
    const { report, check, failure } = await t.run();
    expect(failure).toBeNull();
    expect(report.state).toBe('passed');
    expect(report.rounds.map((r) => r.result)).toEqual(['failed', 'passed']);
    expect(check).toMatchObject({ branch: 'bootstrap', state: 'passed', sha: t.host.branches.get(BRANCH) });
    expect(t.inputs[1]!.onboarding!.feedback).toMatchObject({ smoke: { state: 'failed' } });
    expect(t.inputs[1]!.onboarding!.proposal!.files['check.sh']).toContain('sim-env:check-fail');
    expect(t.host.prs).toHaveLength(1);
    expect(t.host.prs[0]).toMatchObject({ head: BRANCH, base: 'main', draft: false, open: true });
    expect(t.host.prs[0]!.body).toContain('### Round 1: failed');
    expect(t.host.prs[0]!.body).toContain('### Round 2: passed');
    expect(t.host.prs[0]!.body).toContain('./gradlew test');
    const commit = t.host.commits.get(t.host.branches.get(BRANCH)!)!;
    expect(commit.parent).toBe(t.host.tip);
    expect(commit.files.map((f) => [f.path, f.executable])).toEqual([
      ['.ai-factory/pipeline.yaml', false],
      ['.ai-factory/check.sh', true],
    ]);
    expect(t.host.branches.get('main')).toBe(t.host.tip);
  });

  it('does not count the build of the image against the limit of the agent run', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    cleanups.push(() => vi.useRealTimers());
    const t = await setup();
    const runner = t.deps.pool.runners[0]!;
    const start = runner.start.bind(runner);
    runner.start = async (spec, emit, signal, onSetup) => {
      onSetup?.('image_build');
      await vi.advanceTimersByTimeAsync(700_000);
      onSetup?.('container');
      return start(spec, emit, signal);
    };
    const { report, failure } = await t.run();
    expect(failure).toBeNull();
    expect(report.state).toBe('passed');
  });

  it.each([
    ['both rounds give it', [5, 7], 12],
    ['only the first round gives it', [5, undefined], 5],
    ['only the second round gives it', [undefined, 7], 7],
    ['no round gives it', [undefined, undefined], undefined],
  ])('keeps the cache write in the usage of the report when %s', async (_name, writes, total) => {
    const t = await setup({
      tamper: (result, run) => ({
        ...result,
        usage: { ...result.usage, cacheWriteTokens: writes[run - 1] },
      }),
    });
    const { report } = await t.run();
    expect(report.rounds).toHaveLength(2);
    expect(report.usage.cacheWriteTokens).toBe(total);
  });

  it('opens a draft PR when the round limit ends the run', async () => {
    const t = await setup();
    const { report } = await t.run(1);
    expect(report).toMatchObject({ state: 'unresolved', pr: { draft: true } });
    expect(t.inputs).toHaveLength(1);
    expect(t.inputs[0]!.issue.url).toMatch(/^https:\/\/code\.test\//);
    expect(t.host.prs[0]).toMatchObject({ draft: true });
    expect(t.host.prs[0]!.body).toMatch(/^\*\*The smoke run did not pass\.\*\*/);
  });

  it('gives the agent no project secret and no MCP server of the repository', async () => {
    process.env.DEPLOY_KEY_SOURCE = SECRET;
    cleanups.push(() => delete process.env.DEPLOY_KEY_SOURCE);
    const t = await setup({ withSecret: true });
    const { report } = await t.run();
    expect(report.state).toBe('passed');
    for (const input of t.inputs) {
      expect(input.secrets).toBeUndefined();
      expect(input.mcp).toBeUndefined();
    }
    expect(t.seen.join('\n')).not.toContain(SECRET);
  });

  it.each([
    ['a missing check.sh', output('out/ai-factory/check.sh', null), 'out/ai-factory/check.sh is missing'],
    ['a missing pipeline.yaml', output(PIPELINE, null), 'out/ai-factory/pipeline.yaml is missing'],
    ['another file', output('out/ai-factory/gates/x.ts', 'x'), 'not permitted: gates/x.ts'],
    ['a large file', output('out/ai-factory/prepare.sh', 'x'.repeat(65537)), 'prepare.sh is larger than 64 KiB'],
    ['a binary file', output('out/ai-factory/check.sh', new Uint8Array([0xff, 0xfe])), 'check.sh is not UTF-8'],
    ['an unknown key', output(PIPELINE, `${CHECK}bogus: 1\n`), 'bogus'],
    ['no check', output(PIPELINE, 'version: 1\n'), 'The pipeline has no check'],
    ['an automatic approval', output(PIPELINE, `${CHECK}specApproval: auto\n`), 'specApproval only to manual'],
    ['a wrong report', output('out/report.json', '{"problems": []}'), 'out/report.json is missing or does not have'],
    ['a secret', output('out/ai-factory/check.sh', `echo ${SECRET}\n`), 'check.sh contains a value of a secret'],
  ])('does not commit %s and tells the next agent run', async (_name, tamper, error) => {
    const t = await setup({ tamper });
    const { report } = await t.run(2);
    expect(report).toMatchObject({ state: 'error', pr: null });
    expect(report.rounds.map((r) => r.result)).toEqual(['invalid', 'invalid']);
    expect(t.host.writeCalls).toBe(0);
    expect(JSON.stringify(t.inputs[1]!.onboarding!.feedback)).toContain(error);
    expect(JSON.stringify([report, t.inputs[1]!.onboarding])).not.toContain(SECRET);
  });

  it('does not pass with a skipped check', async () => {
    const t = await setup();
    t.host.branchReader = async () => ({
      branch: BRANCH,
      sha: t.host.branches.get(BRANCH)!,
      read: async (path: string) => (path === '.ai-factory/pipeline.yaml' ? 'version: 1\n' : null),
    });
    const { report, check } = await t.run(1);
    expect(check).toMatchObject({ state: 'passed' });
    expect(report.state).toBe('unresolved');
  });

  it('ends the rounds when the smoke run has another commit', async () => {
    const t = await setup();
    const commit = t.host.commitFiles.bind(t.host);
    t.host.commitFiles = async (r, o) => {
      const sha = await commit(r, o);
      t.host.branches.set(BRANCH, 'd'.repeat(40));
      return sha;
    };
    const { report } = await t.run();
    expect(t.inputs).toHaveLength(1);
    expect(report.state).toBe('unresolved');
    expect(report.error).toContain('changed during the smoke run');
  });

  const failed: Tamper = (result, run) =>
    run === 2 ? { ...result, outcome: 'failed', error: 'The model is gone.' } : result;

  it('opens a draft PR when a later agent run fails', async () => {
    const t = await setup({ tamper: failed });
    const { report } = await t.run();
    expect(t.inputs).toHaveLength(2);
    expect(report).toMatchObject({ state: 'unresolved', error: 'The model is gone.', pr: { draft: true } });
  });

  it('opens no PR when the first agent run fails', async () => {
    const t = await setup({ tamper: (r) => ({ ...r, outcome: 'blocked', error: 'No build files.' }) });
    const { report } = await t.run();
    expect(report).toMatchObject({ state: 'error', error: 'No build files.', pr: null });
    expect(t.host.writeCalls).toBe(0);
  });

  it('does not change the branch when the default branch got a pipeline', async () => {
    const t = await setup({
      tamper: (r) => {
        t.host.defaultBranchFiles.set('.ai-factory/pipeline.yaml', 'version: 1\n');
        return r;
      },
    });
    const { report } = await t.run();
    expect(report.state).toBe('error');
    expect(report.error).toContain('already exists');
    expect(t.host.writeCalls).toBe(0);
  });

  it.each(['agent', 'commit', 'smoke', 'pr'])('leaves no running row when the %s phase fails', async (phase) => {
    const t = await setup();
    const boom = async () => {
      throw new Error(`boom in ${phase}`);
    };
    if (phase === 'agent') t.host.defaultBranchReader = boom;
    if (phase === 'commit') t.host.commitFiles = boom;
    if (phase === 'pr') t.host.upsertPullRequest = boom;
    if (phase === 'smoke') {
      const finish = t.store.environmentChecks.finishEnvironmentCheck;
      let broken = true;
      t.store.environmentChecks.finishEnvironmentCheck = async (repo, report) => {
        if (!broken) return finish(repo, report);
        broken = false;
        return boom();
      };
    }
    const { report, check, failure } = await t.run();
    expect(failure).not.toBeNull();
    expect(report).toMatchObject({ state: 'error', phase });
    expect(report.error).toContain(`boom in ${phase}`);
    expect(check?.state).not.toBe('running');
  });
});
