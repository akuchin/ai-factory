import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@temporalio/client';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { CodeHost } from '../src/github/code-host';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { asStore, fakeStore } from './helpers/typed-fakes';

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
  let bootstrapExists: boolean;
  let alreadyRunning: boolean;
  const start = vi.fn();

  beforeEach(() => {
    process.env.ONE_TOKEN = 'one';
    process.env.FACTORY_DATABASE_URL = 'postgres://u:p@x/db';
    started = null;
    bootstrapExists = true;
    alreadyRunning = false;
    start.mockReset();
    start.mockResolvedValue({});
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
          if (alreadyRunning) return false;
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
      temporal: { workflow: { start } } as unknown as Client,
      codeHost: { branchExists: async () => bootstrapExists } as unknown as CodeHost,
      recheckRepositories: async () => undefined,
      settings: new SettingsService({ holder, path, env: process.env }),
      changes: { subscribe: () => () => undefined },
    });
  }

  const post = (http: Awaited<ReturnType<typeof app>>, name: string, payload?: object) =>
    http.inject({ method: 'POST', url: `/api/repositories/${name}/environment-check`, payload });

  it('R1: starts a run and answers 202 with the running report', async () => {
    const http = await app();
    const r = await post(http, 'org/one');
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ repo: 'org/one', branch: 'default', state: 'running' });
    expect(start).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workflowId: 'environment-check/org/one',
        args: [{ repo: 'org/one', branch: 'default' }],
      }),
    );
  });

  it('R1: 404 for an unknown repository, 409 while a run is running', async () => {
    const http = await app();
    expect((await post(http, 'org/none')).statusCode).toBe(404);
    alreadyRunning = true;
    const r = await post(http, 'org/one');
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('An environment check of this repository is running.');
    alreadyRunning = false;
    start.mockRejectedValue(
      new WorkflowExecutionAlreadyStartedError('x', 'environment-check/org/one', 'environmentCheckWorkflow'),
    );
    expect((await post(http, 'org/one')).statusCode).toBe(409);
  });

  it('R2: 409 when the bootstrap branch does not exist', async () => {
    const http = await app();
    bootstrapExists = false;
    const r = await post(http, 'org/one', { branch: 'bootstrap' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('The bootstrap branch does not exist.');
    bootstrapExists = true;
    expect((await post(http, 'org/one', { branch: 'bootstrap' })).json()).toMatchObject({ branch: 'bootstrap' });
  });

  it('R3: GET gives the last report or null, and 404 for an unknown repository', async () => {
    const http = await app();
    const url = '/api/repositories/org/one/environment-check';
    expect((await http.inject({ url })).json()).toBeNull();
    await post(http, 'org/one');
    expect((await http.inject({ url })).json()).toMatchObject({ state: 'running' });
    expect((await http.inject({ url: '/api/repositories/org/none/environment-check' })).statusCode).toBe(404);
  });
});
