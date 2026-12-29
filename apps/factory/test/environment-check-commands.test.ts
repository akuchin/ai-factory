import { describe, expect, it, vi } from 'vitest';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { RepositoryBootstrap } from '../src/bootstrap/bootstrap';
import { createEnvironmentCheckCommands } from '../src/commands/environment-check-commands';
import { createOnboardingCommands } from '../src/commands/onboarding-commands';
import type { Config, RepoConfig } from '../src/config';
import { MemoryCodeHost } from './helpers/memory-code-host';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const repo = { repo: 'org/one' } as RepoConfig;

function setup() {
  const state = { onboarding: null as string | null, bootstrapExists: true, checkRuns: false };
  const finished: EnvironmentCheckReport[] = [];
  const store = {
    onboarding: {
      getOnboarding: async () => (state.onboarding ? ({ report: { state: state.onboarding } } as never) : null),
      startOnboarding: async () => {
        state.onboarding = 'running';
        return true;
      },
      saveOnboarding: async () => undefined,
    },
    environmentChecks: {
      getEnvironmentCheck: async () => null,
      startEnvironmentCheck: async (_repo: string, _report: EnvironmentCheckReport) => !state.checkRuns,
      finishEnvironmentCheck: async (_repo: string, report: EnvironmentCheckReport) => {
        finished.push(report);
      },
    },
  };
  const host = new MemoryCodeHost();
  const bootstrap = new RepositoryBootstrap(host as never);
  const workflows = fakeWorkflowStarter();
  const commands = createEnvironmentCheckCommands({
    store,
    workflows,
    codeHost: { branchExists: async () => state.bootstrapExists },
    bootstrap,
  });
  return { commands, store, host, bootstrap, workflows, state, finished, start: workflows.start };
}

describe('the start of an environment check', () => {
  it.each(['default', 'bootstrap'] as const)('starts a check of the %s branch', async (branch) => {
    const { commands, start } = setup();
    expect(await commands.start(repo, branch)).toMatchObject({
      ok: true,
      report: { repo: 'org/one', branch, state: 'running' },
    });
    expect(start).toHaveBeenCalledWith('environment-check/org/one', { repo: 'org/one', branch });
  });

  it.each([
    ['the bootstrap branch does not exist', { bootstrapExists: false }, 'bootstrap branch does not exist'],
    ['an onboarding run is running', { onboarding: 'running' }, 'onboarding run'],
    ['an environment check is running', { checkRuns: true }, 'environment check'],
  ])('refuses the start when %s', async (_name, arrange, reason) => {
    const { commands, state, start } = setup();
    Object.assign(state, arrange);
    expect(await commands.start(repo, 'bootstrap')).toEqual({
      ok: false,
      kind: 'conflict',
      error: expect.stringContaining(reason),
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('gives a conflict and saves nothing again when the workflow runs already', async () => {
    const { commands, start, finished } = setup();
    start.mockResolvedValue({ started: false, error: 'already started' });
    expect(await commands.start(repo, 'default')).toMatchObject({
      ok: false,
      kind: 'conflict',
      error: expect.stringContaining('environment check'),
    });
    expect(finished).toEqual([]);
  });

  it('records another start error and throws it', async () => {
    const { commands, start, finished } = setup();
    start.mockRejectedValue(new Error('temporal down'));
    await expect(commands.start(repo, 'default')).rejects.toThrow('temporal down');
    expect(finished).toEqual([expect.objectContaining({ state: 'error', error: 'temporal down' })]);
    expect(finished[0]?.finishedAt).not.toBeNull();
  });

  it('waits for a running onboarding start of the same repository, and then refuses', async () => {
    const t = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const read = vi.fn(async () => {
      await gate;
      return { branch: 'main', sha: 's', read: async () => null };
    });
    const onboarding = createOnboardingCommands({
      store: t.store,
      workflows: t.workflows,
      codeHost: { write: true, defaultBranchReader: read },
      bootstrap: t.bootstrap,
    });
    const first = onboarding.start(repo, { onboarding: { maxRounds: 1, maxMinutes: 1 } } as unknown as Config);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    const check = t.commands.start(repo, 'default');
    await new Promise((r) => setImmediate(r));
    expect(t.start).not.toHaveBeenCalled();
    release();
    expect(await check).toMatchObject({ ok: false, error: expect.stringContaining('onboarding run') });
    expect(await first).toMatchObject({ ok: true });
    expect(t.start.mock.calls.map((c) => c[0])).toEqual(['onboarding/org/one']);
  });

  it('does not hold the chain of the repository during the workflow start', async () => {
    const { commands, bootstrap, start } = setup();
    let release = () => {};
    start.mockImplementation(async () => {
      await new Promise<void>((r) => (release = r));
      return { started: true };
    });
    const check = commands.start(repo, 'default');
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    await expect(bootstrap.serial('org/one', async () => 'ran')).resolves.toBe('ran');
    release();
    expect(await check).toMatchObject({ ok: true });
  });
});
