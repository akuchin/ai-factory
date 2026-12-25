import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@temporalio/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepositoryBootstrap } from '../src/bootstrap/bootstrap';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { CodeHost } from '../src/github/code-host';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { MemoryCodeHost } from './helpers/memory-code-host';
import { asStore, fakeStore } from './helpers/typed-fakes';

const TEXT = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
runners:
  - { name: sim-1, type: simulated, host: local, slots: 1 }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN }
`;

describe('bootstrap routes', () => {
  const saved = { ...process.env };
  let dir = '';
  let host: MemoryCodeHost;
  const calls: { repo: string; token: string }[] = [];

  beforeEach(() => {
    process.env.FACTORY_DATABASE_URL = 'postgres://u:p@x/db';
    process.env.ONE_TOKEN = 'one';
    process.env.TWO_TOKEN = 'two';
    dir = mkdtempSync(join(tmpdir(), 'bootstrap-'));
    host = new MemoryCodeHost();
    calls.length = 0;
    Object.assign(running, { onboarding: null, check: null });
    started.length = 0;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  const running = { onboarding: null as string | null, check: null as string | null };
  const started: string[] = [];
  const store = {
    onboarding: {
      getOnboarding: async () => (running.onboarding ? { report: { state: running.onboarding } } : null),
      startOnboarding: async () => {
        if (running.onboarding === 'running') return false;
        running.onboarding = 'running';
        return true;
      },
      saveOnboarding: async (_repo: string, report: { state: string }) => {
        running.onboarding = report.state;
      },
    },
    environmentChecks: {
      getEnvironmentCheck: async () => (running.check ? { state: running.check } : null),
      startEnvironmentCheck: async () => true,
    },
  };
  const temporal = {
    workflow: {
      start: async (_workflow: unknown, o: { workflowId: string }) => {
        started.push(o.workflowId);
      },
    },
  };

  async function app() {
    const path = join(dir, 'factory.yaml');
    writeFileSync(path, TEXT);
    const parsed = parseConfigText(TEXT);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const holder = new ConfigHolder(parsed.config);
    const real = host.upsertPullRequest.bind(host);
    host.upsertPullRequest = async (r, pr) => {
      calls.push({ repo: r.repo, token: JSON.stringify(r.auth) });
      return real(r, pr);
    };
    return buildHttpApp({
      holder,
      store: asStore(fakeStore(store as never)),
      temporal: temporal as unknown as Client,
      codeHost: host as unknown as CodeHost,
      recheckRepositories: async () => undefined,
      settings: new SettingsService({ holder, path, env: process.env }),
      bootstrap: new RepositoryBootstrap(host as unknown as CodeHost),
      changes: { subscribe: () => () => undefined },
    });
  }

  const post = (http: Awaited<ReturnType<typeof app>>, name: string, payload?: object) =>
    http.inject({ method: 'POST', url: `/api/repositories/${name}/bootstrap`, payload });

  const onboard = (http: Awaited<ReturnType<typeof app>>) => post(http, 'org/one', { mode: 'agent' });

  it('starts an onboarding run', async () => {
    const r = await onboard(await app());
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ repo: 'org/one', state: 'running', round: 1 });
    expect(started).toEqual(['onboarding/org/one']);
  });

  it.each([
    ['GitHub writes are off', () => (host.write = false), 'github.write'],
    ['the pipeline exists', () => host.defaultBranchFiles.set('.ai-factory/pipeline.yaml', 'x'), 'already exists'],
    [
      'a bootstrap PR is open',
      () => host.prs.push({ number: 1, url: 'u', open: true, head: 'ai-factory/bootstrap' } as never),
      'bootstrap PR is open',
    ],
    ['an onboarding run is running', () => (running.onboarding = 'running'), 'onboarding run'],
    ['an environment check is running', () => (running.check = 'running'), 'environment check'],
  ])('refuses the agent mode when %s', async (_name, arrange, reason) => {
    const http = await app();
    arrange();
    const r = await onboard(http);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain(reason);
    expect(started).toEqual([]);
  });

  it('refuses the agent mode for a repository that is not saved or not known', async () => {
    const http = await app();
    const item = { repo: 'org/two', tokenEnv: 'TWO_TOKEN' };
    expect((await post(http, 'org/two', { mode: 'agent', item })).statusCode).toBe(400);
    expect((await post(http, 'org/none', { mode: 'agent' })).statusCode).toBe(404);
    expect(started).toEqual([]);
  });

  it('starts one run for two starts at the same time', async () => {
    const http = await app();
    const both = await Promise.all([onboard(http), onboard(http)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    expect(started).toHaveLength(1);
  });

  it('refuses the template mode and the environment check during a run', async () => {
    const http = await app();
    await onboard(http);
    const template = await post(http, 'org/one');
    const check = await http.inject({ method: 'POST', url: '/api/repositories/org/one/environment-check' });
    for (const r of [template, check]) {
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toContain('onboarding run');
    }
    expect(host.writeCalls).toBe(0);
  });

  it('R8, R13: opens the PR of a saved repository, and 404 for an unknown one', async () => {
    const http = await app();
    const r = await post(http, 'org/one');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ created: true, pr: { number: 1, url: 'https://github.test/org/a/pull/1' } });
    expect((await post(http, 'org/none')).statusCode).toBe(404);
  });

  it('R16: GET gives the link or null and writes nothing', async () => {
    const http = await app();
    const url = '/api/repositories/org/one/bootstrap';
    expect((await http.inject({ url })).json()).toEqual({ pr: null });
    await post(http, 'org/one');
    const writes = host.writeCalls;
    expect((await http.inject({ url })).json()).toEqual({ pr: { number: 1, url: 'https://github.test/org/a/pull/1' } });
    expect(host.writeCalls).toBe(writes);
    expect((await http.inject({ url: '/api/repositories/org/none/bootstrap' })).statusCode).toBe(404);
  });

  it('R9: a candidate item uses its own auth and does not change factory.yaml', async () => {
    const http = await app();
    const r = await post(http, 'org/two', { item: { repo: 'org/two', tokenEnv: 'TWO_TOKEN' } });
    expect(r.statusCode).toBe(200);
    expect(calls).toEqual([{ repo: 'org/two', token: expect.stringContaining('TWO_TOKEN') }]);
    expect(readFileSync(join(dir, 'factory.yaml'), 'utf8')).toBe(TEXT);
  });

  it('R9: a wrong candidate gives 400', async () => {
    const http = await app();
    const other = await post(http, 'org/two', { item: { repo: 'org/three', tokenEnv: 'TWO_TOKEN' } });
    expect(other.statusCode).toBe(400);
    const bad = await post(http, 'org/two', { item: { repo: 'org/two', tokenEnv: 'TWO_TOKEN', bogus: 1 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('bogus');
    expect((await post(http, 'org/one', { other: 1 })).statusCode).toBe(400);
    expect(host.writeCalls).toBe(0);
  });

  it('R10, R12: 409 with the messages', async () => {
    const http = await app();
    host.write = false;
    const off = await post(http, 'org/one');
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toContain('github.write');
    host.write = true;
    host.defaultBranchFiles.set('.ai-factory/pipeline.yaml', 'x');
    const exists = await post(http, 'org/one');
    expect(exists.statusCode).toBe(409);
    expect(exists.json().error).toContain('.ai-factory/pipeline.yaml');
    expect(host.writeCalls).toBe(0);
  });

  it('R17: a GitHub error gives 502 with the message', async () => {
    const http = await app();
    host.resetBranch = async () => {
      throw new Error('Bad credentials');
    };
    const r = await post(http, 'org/one');
    expect(r.statusCode).toBe(502);
    expect(r.json()).toEqual({ error: 'Bad credentials' });
  });
});
