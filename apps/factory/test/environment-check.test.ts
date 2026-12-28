import { simulatedRunner } from './helpers/runners';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { Redactor } from '../src/events/log';
import { runEnvironmentCheck } from '../src/temporal/environment-check';
import type { Deps } from '../src/temporal/deps';
import { SimulatedAgent } from '../src/agent/simulated';
import { defaultResponder } from '../src/runner/simulated-responder';
import { activityEnv } from './helpers/activities-env';

const PIPELINE = 'version: 1\ncheck:\n  run: .ai-factory/check.sh\nprepare:\n  run: .ai-factory/prepare.sh\n';

interface Options {
  files?: Record<string, string>;
  secret?: string;
  grantedSecret?: string;
}

const withGrantedSecret = (config: Deps['config'], variable: string): Deps['config'] => ({
  ...config,
  secrets: { 'deploy-key': { env: variable } },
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
  repositories: config.repositories.map((r) => ({ ...r, environment: 'tools' })),
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.unstubAllEnvs();
});

async function setup(o: Options = {}) {
  const prepareEnvs: Record<string, string>[] = [];
  const runner = simulatedRunner({
    slots: 2,
    responder: (cmd, ws) => {
      if (cmd.join(' ').includes('prepare-run.sh')) prepareEnvs.push(ws.env);
      return defaultResponder(cmd, ws);
    },
  });
  const env = await activityEnv({ runner });
  cleanups.push(env.cleanup);
  const files = o.files ?? {
    '.ai-factory/pipeline.yaml': PIPELINE,
    '.ai-factory/check.sh': 'make test\n',
    '.ai-factory/prepare.sh': 'make deps\n',
  };
  const reader = (all: Record<string, string>) => async () => ({
    branch: 'main',
    sha: 'a'.repeat(40),
    read: async (path: string) => all[path] ?? null,
  });
  let report: EnvironmentCheckReport | null = null;
  const baselines: { repo: string; baseSha: string; passed: boolean; findings: unknown[] }[] = [];
  const store = {
    environmentChecks: {
      getEnvironmentCheck: async () => report,
      finishEnvironmentCheck: async (_repo: string, r: EnvironmentCheckReport) => {
        report = r;
      },
      setBaselineCheck: async (row: (typeof baselines)[number]) => {
        const at = baselines.findIndex((b) => b.repo === row.repo && b.baseSha === row.baseSha);
        if (at >= 0) baselines.splice(at, 1);
        baselines.push(row);
      },
    },
  };
  const deps = {
    config: o.grantedSecret ? withGrantedSecret(env.config, o.grantedSecret) : env.config,
    store,
    codeHost: {
      defaultBranchReader: reader(files),
      branchReader: reader(files),
    },
    mirror: env.mirror,
    pool: env.pool,
    agents: {
      simulated: Object.assign(new SimulatedAgent(0), { usesWorkspaceInputs: o.grantedSecret !== undefined }),
    },
    redactor: new Redactor([]),
  } as unknown as Deps;
  if (o.secret) deps.redactor.add([o.secret]);
  const run = (branch: 'default' | 'bootstrap' = 'default') =>
    runEnvironmentCheck(
      deps,
      { repo: env.config.repositories[0]!.repo, branch },
      {
        signal: new AbortController().signal,
        heartbeat: () => undefined,
      },
    );
  return { run, baselines, env, deps, prepareEnvs };
}

const withScripts = (prepare: string, check: string) => ({
  '.ai-factory/pipeline.yaml': PIPELINE,
  '.ai-factory/check.sh': check,
  '.ai-factory/prepare.sh': prepare,
});

describe('environment check', () => {
  it('passes with five ok steps and writes the baseline row', async () => {
    const t = await setup();
    const report = await t.run();
    expect(report.state).toBe('passed');
    expect(report.steps.map((s) => [s.id, s.status])).toEqual([
      ['runner', 'ok'],
      ['workspace', 'ok'],
      ['repository', 'ok'],
      ['prepare', 'ok'],
      ['check', 'ok'],
    ]);
    expect(report.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(t.baselines).toHaveLength(1);
    expect(t.baselines[0]).toMatchObject({ baseSha: report.sha, passed: true });
    await t.run();
    expect(t.baselines).toHaveLength(1);
  });

  it('fails the prepare step, skips the check, and lists the command not found line', async () => {
    const t = await setup({ files: withScripts('sim-env:prepare-fail\n', 'make test\n') });
    const report = await t.run();
    expect(report.state).toBe('failed');
    const prepare = report.steps.find((s) => s.id === 'prepare');
    expect(prepare).toMatchObject({ status: 'fail', exitCode: 2 });
    expect(prepare?.tail).toContain('sh: 3: pnpm: command not found');
    expect(report.steps.find((s) => s.id === 'check')?.status).toBe('skipped');
    expect(report.notFound).toEqual(['sh: 3: pnpm: command not found']);
    expect(t.baselines).toHaveLength(0);
  });

  it('fails the check step with the tail and writes a failed baseline row', async () => {
    const t = await setup({ files: withScripts('make deps\n', 'sim-env:check-fail\n') });
    const report = await t.run();
    expect(report.state).toBe('failed');
    const check = report.steps.find((s) => s.id === 'check');
    expect(check).toMatchObject({ status: 'fail', exitCode: 1 });
    expect(check?.tail.join('\n')).toContain('1 test failed');
    expect(t.baselines[0]).toMatchObject({ passed: false });
  });

  it('skips prepare and check when the pipeline has none', async () => {
    const t = await setup({ files: { '.ai-factory/pipeline.yaml': 'version: 1\n' } });
    const report = await t.run();
    expect(report.state).toBe('passed');
    expect(report.steps.find((s) => s.id === 'prepare')).toMatchObject({
      status: 'skipped',
      detail: 'The pipeline has no prepare script.',
    });
    expect(report.steps.find((s) => s.id === 'check')).toMatchObject({
      status: 'skipped',
      detail: 'The pipeline has no check.',
    });
    expect(t.baselines).toHaveLength(0);
  });

  it('fails the workspace step with the output of a failed build, and lists no command of it', async () => {
    const t = await setup();
    t.env.pool.runners[0]!.start = async (_spec, emit) => {
      emit('runner', { type: 'log', level: 'info', text: '[image] sh: 1: foo: not found' });
      throw new Error('The build of the image of the environment "rust" failed: sh: 1: foo: not found');
    };
    const report = await t.run();
    expect(report.state).toBe('failed');
    const workspace = report.steps.find((s) => s.id === 'workspace');
    expect(workspace).toMatchObject({ status: 'fail' });
    expect(workspace?.detail).toContain('environment "rust" failed');
    expect(report.notFound).toEqual([]);
  });

  it('redacts secret values in the report', async () => {
    const t = await setup({ files: withScripts('make deps\n', 'sim-env:check-fail\n'), secret: 'ParserTest' });
    const report = await t.run();
    const text = JSON.stringify(report);
    expect(text).not.toContain('ParserTest');
    expect(text).toContain('***');
  });

  it('gives the project secrets to the default branch only, and writes no baseline row for bootstrap', async () => {
    vi.stubEnv('DEPLOY_KEY_SOURCE', 'deploy-key-value');
    const t = await setup({
      grantedSecret: 'DEPLOY_KEY_SOURCE',
      files: {
        ...withScripts('make deps\n', 'make test\n'),
        '.ai-factory/pipeline.yaml': `${PIPELINE}steps:\n  code: { secrets: [deploy-key] }\n`,
      },
    });
    execFileSync('git', [
      '--git-dir',
      t.env.origin,
      'update-ref',
      'refs/heads/ai-factory/bootstrap',
      'refs/heads/main',
    ]);
    expect(await t.run('bootstrap')).toMatchObject({ branch: 'bootstrap', state: 'passed', secrets: false });
    expect(t.baselines).toHaveLength(0);
    expect(await t.run('default')).toMatchObject({ branch: 'default', state: 'passed', secrets: true });
    expect(t.prepareEnvs.map((vars) => vars.DEPLOY_KEY)).toEqual([undefined, 'deploy-key-value']);
  });

  it('gives state error when the run throws', async () => {
    const t = await setup();
    (t.deps.codeHost as unknown as { defaultBranchReader: () => Promise<never> }).defaultBranchReader = async () => {
      throw new Error('boom');
    };
    const report = await t.run();
    expect(report).toMatchObject({ state: 'error', error: 'boom' });
  });
});
