import { mkdtempSync, writeFileSync } from 'node:fs';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { CodeHost } from '../src/code-host/code-host';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { asStore, fakeStore } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const TEXT = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
runners:
  - { name: sim-1, type: simulated, host: local, slots: 1 }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN }
`;

describe('environment check routes', () => {
  let started: EnvironmentCheckReport | null;
  let workflows: ReturnType<typeof fakeWorkflowStarter>;

  beforeEach(() => {
    process.env.ONE_TOKEN = 'one';
    process.env.FACTORY_DATABASE_URL = 'postgres://u:p@x/db';
    started = null;
    workflows = fakeWorkflowStarter();
  });

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), 'environment-check-'));
    const path = join(dir, 'factory.yaml');
    writeFileSync(path, TEXT);
    const parsed = parseConfigText(TEXT);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const holder = new ConfigHolder(parsed.config);
    const store = fakeStore({
      environmentChecks: {
        startEnvironmentCheck: async (_repo: string, report: EnvironmentCheckReport) => {
          started = report;
          return true;
        },
        finishEnvironmentCheck: async () => undefined,
        getEnvironmentCheck: async () => started,
      },
      onboarding: { getOnboarding: async () => null },
    } as never);
    return buildHttpApp({
      holder,
      store: asStore(store),
      signals: fakeWorkflowSignals().signals,
      workflows,
      codeHost: { branchExists: async () => true } as unknown as CodeHost,
      recheckRepositories: async () => undefined,
      settings: new SettingsService({ holder, path, env: process.env }),
      changes: { subscribe: () => () => undefined },
    });
  }

  const post = (http: Awaited<ReturnType<typeof app>>, name: string, payload?: object) =>
    http.inject({ method: 'POST', url: `/api/repositories/${name}/environment-check`, payload });

  it('answers 202 with the running report as the body', async () => {
    const http = await app();
    const r = await post(http, 'org/one', { branch: 'bootstrap' });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual(started);
    expect(started).toMatchObject({ repo: 'org/one', branch: 'bootstrap', state: 'running' });
  });

  it('answers 404 for an unknown repository', async () => {
    expect((await post(await app(), 'org/none')).statusCode).toBe(404);
  });

  it('answers 409 with the text of a refusal', async () => {
    workflows.start.mockResolvedValue({ started: false, error: 'x' });
    const r = await post(await app(), 'org/one');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'An environment check of this repository is running.' });
  });

  it('answers 500 for an unexpected error', async () => {
    workflows.start.mockRejectedValue(new Error('temporal down'));
    const r = await post(await app(), 'org/one');
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: 'Internal server error.' });
  });

  it('GET gives the last report or null, and 404 for an unknown repository', async () => {
    const http = await app();
    const url = '/api/repositories/org/one/environment-check';
    expect((await http.inject({ url })).json()).toBeNull();
    await post(http, 'org/one');
    expect((await http.inject({ url })).json()).toMatchObject({ state: 'running' });
    expect((await http.inject({ url: '/api/repositories/org/none/environment-check' })).statusCode).toBe(404);
  });
});
