import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_PIPELINE, resolvePipeline, type Pipeline } from '@ai-factory/shared';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { simulatedPrRound, SimulatedPullRequestSource } from '../src/github/simulated-pr';
import { parseSimScript } from '../src/agent/sim-script';
import { mergePipeline } from '../src/pipeline/load';
import { checkRepository } from '../src/repo-checker';
import type { Deps } from '../src/temporal/deps';
import { startPrRound } from '../src/temporal/pr-review';
import { PromptService } from '../src/prompts/service';
import { activityEnv } from './helpers/activities-env';
import { DEFAULTS, defaultPipeline } from './helpers/defaults';

function load(yaml: string) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-ci-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x' });
}

const repoYaml = (pipeline: string) => `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN${pipeline} }
`;

describe('the pipeline keys of the CI checks', () => {
  it('has the defaults', () => {
    expect(defaultPipeline('simulated')).toMatchObject({
      prChecks: 'auto',
      maxCiRounds: 2,
      prChecksIgnore: [],
      prChecksTimeoutMinutes: 60,
    });
  });

  it('refuses wrong values', () => {
    const bad = (o: Record<string, unknown>) => () => mergePipeline([DEFAULTS.pipeline, o] as never);
    expect(bad({ prChecks: 'sometimes' })).toThrow();
    expect(bad({ maxCiRounds: 11 })).toThrow();
    expect(bad({ prChecksIgnore: [1] })).toThrow();
    expect(bad({ prChecksTimeoutMinutes: 0 })).toThrow();
    expect(bad({ prChecksTimeoutMinutes: 1441 })).toThrow();
  });

  it('gives "off" for a stored pipeline with no keys', () => {
    const stored = { ...defaultPipeline('simulated') } as Record<string, unknown>;
    for (const k of ['prChecks', 'maxCiRounds', 'prChecksIgnore', 'prChecksTimeoutMinutes']) delete stored[k];
    expect(resolvePipeline(stored as unknown as Pipeline)).toMatchObject({
      prChecks: 'off',
      maxCiRounds: 0,
      prChecksIgnore: [],
      prChecksTimeoutMinutes: 60,
    });
    expect(LEGACY_PIPELINE).not.toHaveProperty('prChecks');
  });
});

describe('startPrRound with the CI checks', () => {
  const make = (pipeline: Record<string, unknown> | null, ciFailures: () => Promise<string | null>) => {
    const startPrRoundStore = vi.fn(async (..._args: unknown[]) => undefined);
    const store = {
      getTask: async () => ({ id: 1, repo: 'o/a', prNumber: null, prRepo: null, prConflictBase: null, withPrs: [] }),
      getTaskExtra: async () => ({ pipeline }),
      lastIssueBody: async () => 'sim:prreply',
      startPrRound: startPrRoundStore,
    };
    const pullRequests = new SimulatedPullRequestSource(store);
    const spy = vi.fn(async (..._args: unknown[]) => ciFailures());
    pullRequests.ciFailures = spy;
    const deps = {
      store,
      config: { repositories: [{ repo: 'o/a', with: [] }], ciFailureContext: DEFAULTS.ciFailureContext },
      pullRequests,
    } as unknown as Deps;
    return { deps, startPrRoundStore, spy };
  };
  const run = (deps: Deps) => startPrRound(deps, { taskId: 1, prRound: 1, reviewIds: [] });
  const on = defaultPipeline('simulated') as unknown as Record<string, unknown>;

  it('saves the failure context with the round', async () => {
    const { deps, startPrRoundStore, spy } = make(on, async () => '# Failed CI checks');
    await run(deps);
    expect(startPrRoundStore.mock.calls[0]?.[4]).toBe('# Failed CI checks');
    expect(spy.mock.calls[0]?.[3]).toMatchObject({ ignore: [], limits: DEFAULTS.ciFailureContext });
  });

  it('reads nothing with prChecks off or with a pipeline with no key', async () => {
    for (const pipeline of [{ ...on, prChecks: 'off' }, { ...on, prChecks: undefined }, null]) {
      const { deps, startPrRoundStore, spy } = make(pipeline, async () => 'x');
      await run(deps);
      expect(spy).not.toHaveBeenCalled();
      expect(startPrRoundStore.mock.calls[0]?.[4]).toBeNull();
    }
  });

  it('logs a warning and saves no context after a read error', async () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { deps, startPrRoundStore } = make(on, async () => {
        throw new Error('forbidden');
      });
      await expect(run(deps)).resolves.toMatchObject({ conflictMark: false });
      expect(startPrRoundStore.mock.calls[0]?.[4]).toBeNull();
      expect(out.mock.calls.some((c) => String(c[0]).includes('warning') && String(c[0]).includes('forbidden'))).toBe(
        true,
      );
    } finally {
      out.mockRestore();
    }
  });
});

describe('the triage route with failed checks', () => {
  const open = async (failures: string | null) => {
    const e = await activityEnv({ issueBody: 'Do it. sim:prreply' });
    const round = simulatedPrRound('sim:prreply');
    e.prReviews.push(
      ...round.reviews.map((r) => ({
        ...r,
        prRound: 1,
        submittedAt: null,
        kind: null,
        kindReason: null,
        reply: null,
        comments: round.comments.map((c) => ({ ...c, reply: null, repliedAt: null, kind: null, kindReason: null })),
      })),
    );
    e.prRounds.push({ prRound: 1, route: null, override: null, kind: 'review', ciFailed: [] });
    if (failures) e.roundCiFailures.set(1, failures);
    return e;
  };

  it('changes "reply" to "code" when the round has a failure context', async () => {
    const e = await open('# Failed CI checks');
    const r = await e.run({ taskId: 1, step: defaultPipeline('simulated').triage, round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('code');
  });

  it('keeps "reply" with no failure context', async () => {
    const e = await open(null);
    const r = await e.run({ taskId: 1, step: defaultPipeline('simulated').triage, round: 0, prRound: 1, findings: [] });
    expect(r.prRoute).toBe('reply');
  });
});

describe('the repository check ci_read', () => {
  const tracker = {} as never;
  const run = (yaml: string, codeHost: object, valid = 'ok') => {
    const config = load(yaml);
    const diagnose = async () => [{ id: 'token_valid', title: 't', status: valid, detail: '' }];
    return checkRepository(
      { tracker, codeHost: codeHost as never, agentNames: () => ['simulated'], diagnose: diagnose as never },
      config,
      config.repositories[0] as never,
      undefined,
      {},
    );
  };
  const ci = (checks: { id: string }[]) =>
    checks.find((c) => c.id === 'ci_read') as never as {
      status: string;
      detail: string;
    };

  it('fails for a token with a 403 probe and names the permission', async () => {
    const host = { probeCiRead: async () => ({ ok: true, value: { forbidden: ['checks', 'actions'] } }) };
    const row = ci(await run(repoYaml(''), host));
    expect(row.status).toBe('fail');
    expect(row.detail).toContain('**Checks: Read**');
    expect(row.detail).toContain('**Actions: Read**');
    expect(row.detail).not.toContain('Commit statuses');
  });

  it('is ok for a token with no 403', async () => {
    const host = { probeCiRead: async () => ({ ok: true, value: { forbidden: [] } }) };
    expect(ci(await run(repoYaml(''), host)).status).toBe('ok');
  });

  it('fails for an App without the permissions', async () => {
    const yaml = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
github:
  apps:
    bot: { appIdEnv: APP_ID, privateKeyEnv: APP_KEY }
repositories:
  - { repo: org/one, app: bot }
`;
    const host = {
      probeInstallation: async () => ({ ok: true, value: { permissions: { checks: 'read', statuses: 'none' } } }),
    };
    const row = ci(await run(yaml, host));
    expect(row.status).toBe('fail');
    expect(row.detail).toContain('**Actions: Read**');
    expect(row.detail).toContain('**Commit statuses: Read**');
    expect(row.detail).not.toContain('Checks: Read');
  });

  it('is not in the list with prChecks off, or when the token is not valid', async () => {
    const host = { probeCiRead: vi.fn() };
    const off = await run(repoYaml(', pipeline: { prChecks: off }'), host);
    expect(off.some((c) => c.id === 'ci_read')).toBe(false);
    const bad = await run(repoYaml(''), host, 'fail');
    expect(bad.some((c) => c.id === 'ci_read')).toBe(false);
    expect(host.probeCiRead).not.toHaveBeenCalled();
  });
});

describe('the simulation of the CI checks', () => {
  const source = (body: string) => new SimulatedPullRequestSource({ lastIssueBody: async () => body });
  const task = { id: 1, repo: 'o/a' } as never;
  const settings = { limits: DEFAULTS.ciFailureContext, ignore: [] };

  it('sim:cifail gives a failed check with a summary and an annotation', async () => {
    const text = await source('sim:cifail').ciFailures({} as never, task, [], settings);
    expect(text).toContain('"build"');
    expect(text).toContain('Build failed');
    expect(text).toContain('src/index.ts:12 [failure]');
    expect(text).not.toContain('"lint"');
  });

  it('gives no failure for pass, pending, and no key', async () => {
    for (const body of ['', '```sim\nci: pass\n```', '```sim\nci: pending\n```']) {
      expect(await source(body).ciFailures({} as never, task, [], settings)).toBeNull();
    }
  });

  it('gives failed checks for the first head commit and passed checks after a CI round', async () => {
    const first = await source('sim:cifail').checks({} as never, { id: 1, prRound: 0 } as never);
    expect(first).toMatchObject({ result: 'failed', names: ['build'] });
    const after = await source('sim:cifail').checks({} as never, { id: 1, prRound: 1 } as never);
    expect(after).toMatchObject({ result: 'passed', names: [] });
    expect(after.headSha).not.toBe(first.headSha);
  });

  it('gives pending checks for ci: pending', async () => {
    const r = await source('```sim\nci: pending\n```').checks({} as never, { id: 1, prRound: 0 } as never);
    expect(r).toMatchObject({ result: 'pending', names: ['build'] });
  });

  it('accepts the key ci in a block', () => {
    expect(parseSimScript('```sim\nci: [fail, pass]\n```')).toMatchObject({
      ok: true,
      script: { ci: ['fail', 'pass'] },
    });
  });
});

describe('the prompts with failed checks', async () => {
  const prompts = await PromptService.create();
  const base = {
    branch: 'b',
    defaultBranch: 'main',
    round: 0,
    specBase: null,
    inputs: ['pr-review.json', 'ci-failures.md'],
  };

  it('has the block in the code and the triage contracts', () => {
    const code = prompts.render({ ...base, role: 'code' } as never).text;
    expect(code).toContain('/work/in/ci-failures.md');
    expect(code).toContain('Do not turn off, skip, or weaken');
    const triage = prompts.render({ ...base, role: 'triage' } as never).text;
    expect(triage).toContain('/work/in/ci-failures.md');
  });

  it('has no block with no failure file', () => {
    const code = prompts.render({ ...base, inputs: ['pr-review.json'], role: 'code' } as never).text;
    expect(code).not.toContain('ci-failures.md');
  });
});
