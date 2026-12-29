import { describe, expect, it } from 'vitest';
import type { OnboardingReport } from '@ai-factory/shared';
import { RepositoryBootstrap } from '../src/bootstrap/bootstrap';
import { createOnboardingCommands } from '../src/commands/onboarding-commands';
import type { Config, RepoConfig } from '../src/config';
import { MemoryCodeHost } from './helpers/memory-code-host';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const repo = { repo: 'org/one' } as RepoConfig;
const config = {
  onboarding: { model: 'm', maxRounds: 4, maxMinutes: 1.51, maxCostUsd: 2 },
} as unknown as Config;

function setup() {
  const host = new MemoryCodeHost();
  const running = { onboarding: null as string | null, check: null as string | null };
  const saved: OnboardingReport[] = [];
  const store = {
    onboarding: {
      getOnboarding: async () => (running.onboarding ? ({ report: { state: running.onboarding } } as never) : null),
      startOnboarding: async (_repo: string, _report: OnboardingReport) => {
        if (running.onboarding === 'running') return false;
        running.onboarding = 'running';
        return true;
      },
      saveOnboarding: async (_repo: string, report: OnboardingReport) => {
        saved.push(report);
      },
    },
    environmentChecks: {
      getEnvironmentCheck: async () => (running.check ? ({ state: running.check } as never) : null),
    },
  };
  const workflows = fakeWorkflowStarter();
  const commands = createOnboardingCommands({
    store,
    workflows,
    codeHost: host as never,
    bootstrap: new RepositoryBootstrap(host as never),
  });
  return { commands, host, running, saved, store, start: workflows.start };
}

type Setup = ReturnType<typeof setup>;

describe('the start of an onboarding run', () => {
  it('starts the workflow with the limits of the configuration and gives the running report', async () => {
    const { commands, start, saved } = setup();
    const result = await commands.start(repo, config);
    expect(result).toMatchObject({ ok: true, report: { repo: 'org/one', state: 'running', maxRounds: 4 } });
    expect(start).toHaveBeenCalledWith('onboarding/org/one', {
      repo: 'org/one',
      maxRounds: 4,
      limits: { model: 'm', maxCostUsd: 2, maxSeconds: 91 },
    });
    expect(saved).toEqual([]);
  });

  const openPr = { number: 1, url: 'u', open: true, head: 'ai-factory/bootstrap' } as never;

  it.each([
    [
      'GitHub writes are off',
      (t: Setup) => {
        t.host.write = false;
      },
      'github.write',
    ],
    [
      'an onboarding run is running',
      (t: Setup) => {
        t.running.onboarding = 'running';
      },
      'onboarding run',
    ],
    [
      'an environment check is running',
      (t: Setup) => {
        t.running.check = 'running';
      },
      'environment check',
    ],
    [
      'the pipeline exists',
      (t: Setup) => void t.host.defaultBranchFiles.set('.ai-factory/pipeline.yaml', 'x'),
      'already exists',
    ],
    ['a bootstrap PR is open', (t: Setup) => void t.host.prs.push(openPr), 'bootstrap PR is open'],
    [
      'the save finds a running run',
      (t: Setup) => {
        t.store.onboarding.startOnboarding = async () => false;
      },
      'onboarding run',
    ],
  ])('refuses the start when %s', async (_name, arrange, reason) => {
    const t = setup();
    arrange(t);
    expect(await t.commands.start(repo, config)).toEqual({
      ok: false,
      kind: 'conflict',
      error: expect.stringContaining(reason),
    });
    expect(t.start).not.toHaveBeenCalled();
  });

  it('starts one run for two starts at the same time', async () => {
    const { commands, start } = setup();
    const both = await Promise.all([commands.start(repo, config), commands.start(repo, config)]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('records the error and gives a conflict when the workflow runs already', async () => {
    const { commands, start, saved } = setup();
    start.mockResolvedValue({ started: false, error: 'already started' });
    expect(await commands.start(repo, config)).toMatchObject({
      ok: false,
      kind: 'conflict',
      error: expect.stringContaining('onboarding run'),
    });
    expect(saved).toEqual([expect.objectContaining({ state: 'error', error: 'already started' })]);
    expect(saved[0]?.finishedAt).not.toBeNull();
  });

  it('records another start error and throws it', async () => {
    const { commands, start, saved } = setup();
    start.mockRejectedValue(new Error('temporal down'));
    await expect(commands.start(repo, config)).rejects.toThrow('temporal down');
    expect(saved).toEqual([expect.objectContaining({ state: 'error', error: 'temporal down' })]);
    expect(saved[0]?.finishedAt).not.toBeNull();
  });
});
