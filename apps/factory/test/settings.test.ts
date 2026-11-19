import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@temporalio/client';
import type { SettingsCheckDto, SettingsReloadDto } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { asStore, fakeStore } from './helpers/typed-fakes';

const ENV = {
  FACTORY_DATABASE_URL: 'postgres://user:db-password-value@x/db',
  ONE_TOKEN: 'one-token-value',
  KC_SECRET: 'kc-secret-value',
};
const sim = 'runners:\n  - { name: sim-1, type: simulated, host: local, slots: 1 }\n';
const yaml = (extra = '', label = 'factory') => `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
${sim}repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN, label: ${label} }
${extra}`;

function setup(text = yaml(), env: NodeJS.ProcessEnv = ENV) {
  const dir = mkdtempSync(join(tmpdir(), 'settings-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, text);
  const parsed = parseConfigText(text, env);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const holder = new ConfigHolder(parsed.config);
  const service = new SettingsService({ holder, path, env });
  return { holder, service, path, write: (t: string) => writeFileSync(path, t) };
}

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());

describe('SettingsService', () => {
  it('refuses a text with errors and keeps the configuration', async () => {
    const { holder, service } = setup();
    const before = holder.current();
    const replace = vi.spyOn(holder, 'replace');
    for (const [text, key] of [
      [yaml().replace('label: factory', 'label: 5'), 'repositories.0.label'],
      [yaml().replace('publicUrl: http://localhost:8080', ''), 'publicUrl'],
      [`${yaml()}pipelineLimits: { steps: { code: { maxCostUsd: 4 } } }\n`, 'repositories.0.pipeline'],
    ] as const) {
      const r = await service.apply(text);
      expect(r.applied).toBe(false);
      expect(r.errors.map((e) => e.key)).toContain(key);
    }
    expect(holder.current()).toBe(before);
    expect(replace).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('not applied');
  });

  it('applies a change of a setting and of a repository', async () => {
    const { holder, service } = setup();
    const r = await service.apply(`${yaml(undefined, 'ai')}pollIntervalSeconds: 77\n`);
    expect(r).toMatchObject({
      applied: true,
      errors: [],
      changed: ['pollIntervalSeconds', 'repositories.org/one'],
      restart: [],
    });
    expect(holder.current().pollIntervalSeconds).toBe(77);
    expect(holder.current().repositories[0]?.label).toBe('ai');
    expect(logs.join('\n')).toContain('pollIntervalSeconds, repositories.org/one');
  });

  it('keeps the values of the restart keys', async () => {
    const { holder } = setup();
    const kc = `authProviders:
  - { id: kc, name: KC, issuer: 'http://idp.test', clientId: x, clientSecretEnv: KC_SECRET, rolesClaims: [roles] }
`;
    const env = { ...ENV, FACTORY_SESSION_KEY: 'ab'.repeat(32) };
    const s2 = new SettingsService({ holder, path: '/none', env });
    const r = await s2.apply(
      `${yaml(kc).replace('slots: 1', 'slots: 2').replace('localhost:8080', 'x.test')}temporal: { namespace: other }\n`,
    );
    expect(r.applied).toBe(true);
    expect(r.changed).toEqual(expect.arrayContaining(['runners', 'authProviders', 'temporal', 'publicUrl']));
    expect(r.restart).toEqual(expect.arrayContaining(['runners', 'authProviders', 'temporal', 'publicUrl']));
    const cur = holder.current();
    expect(cur.runners[0]?.slots).toBe(1);
    expect(cur.authProviders).toEqual([]);
    expect(cur.sessionKey).toBeNull();
    expect(cur.temporal.namespace).toBe('default');
    expect(cur.publicUrl).toBe('http://localhost:8080');
  });

  it('tells the missing variables by name only', async () => {
    const { service } = setup();
    const text = `${yaml()}  - { repo: org/two, tokenEnv: TWO_TOKEN }\n`;
    const r = await service.apply(text);
    expect(r.missingEnv).toEqual(['TWO_TOKEN']);
    const all = JSON.stringify(r) + logs.join('\n');
    for (const v of Object.values(ENV)) expect(all).not.toContain(v);
  });

  it('does not call the listeners when nothing changed', async () => {
    const { holder, service } = setup();
    const listener = vi.fn();
    holder.onReplace(listener);
    const r = await service.apply(yaml());
    expect(r).toMatchObject({ applied: true, changed: [] });
    expect(listener).not.toHaveBeenCalled();
  });

  it('refuses a real agent when the running factory has no Docker runner', async () => {
    const { service } = setup();
    const text = `${yaml()}agent: claude-code\n`;
    const withDocker = text.replace(sim, `${sim}  - { name: d, type: docker, host: local, slots: 1 }\n`);
    const r = service.validate(withDocker);
    expect(r.errors.map((e) => e.key)).toEqual(['agent']);
    expect((await service.apply(withDocker)).applied).toBe(false);
  });

  it('runs two apply calls one after the other', async () => {
    const { holder, service } = setup();
    const order: string[] = [];
    holder.onReplace(async (next) => {
      order.push(`start ${next.pollIntervalSeconds}`);
      await new Promise((r) => setTimeout(r, 20));
      order.push(`end ${next.pollIntervalSeconds}`);
    });
    await Promise.all([
      service.apply(`${yaml()}pollIntervalSeconds: 10\n`),
      service.apply(`${yaml()}pollIntervalSeconds: 20\n`),
    ]);
    expect(order).toEqual(['start 10', 'end 10', 'start 20', 'end 20']);
  });

  it('reloads the file, and keeps the old configuration when the file is broken', async () => {
    const { holder, service, write } = setup();
    write(`${yaml()}pollIntervalSeconds: 33\n`);
    expect((await service.reload()).applied).toBe(true);
    expect(holder.current().pollIntervalSeconds).toBe(33);
    write('a: [');
    const r = await service.reload();
    expect(r.applied).toBe(false);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]?.key).toBe('');
    expect(holder.current().pollIntervalSeconds).toBe(33);
    const gone = new SettingsService({ holder, path: '/no/such/file', env: ENV });
    expect((await gone.reload()).errors[0]?.key).toBe('');
  });
});

describe('settings routes', () => {
  async function app() {
    const s = setup();
    const http = await buildHttpApp({
      holder: s.holder,
      store: asStore(fakeStore({})),
      temporal: {} as unknown as Client,
      recheckRepositories: async () => undefined,
      settings: s.service,
      changes: { subscribe: () => () => undefined },
    });
    return { ...s, http };
  }

  it('gives the text and the SHA-256 of the file', async () => {
    const { http, path } = await app();
    const r = await http.inject({ method: 'GET', url: '/api/settings' });
    expect(r.statusCode).toBe(200);
    const { createHash } = await import('node:crypto');
    const { readFileSync } = await import('node:fs');
    const bytes = readFileSync(path);
    expect(r.json()).toEqual({ text: bytes.toString('utf8'), hash: createHash('sha256').update(bytes).digest('hex') });
  });

  it('validates without a change, and refuses a wrong body', async () => {
    const { http, holder } = await app();
    const before = holder.current();
    const r = await http.inject({
      method: 'POST',
      url: '/api/settings/validate',
      payload: { text: `${yaml()}pollIntervalSeconds: 99\n` },
    });
    expect(r.statusCode).toBe(200);
    expect((r.json() as SettingsCheckDto).changed).toEqual(['pollIntervalSeconds']);
    expect(holder.current()).toBe(before);
    for (const payload of [{}, { text: 5 }, { text: 'x'.repeat(1_000_001) }]) {
      expect((await http.inject({ method: 'POST', url: '/api/settings/validate', payload })).statusCode).toBe(400);
    }
  });

  it('reloads with 200, and gives 422 for a broken file', async () => {
    const { http, holder, write } = await app();
    write(`${yaml()}pollIntervalSeconds: 44\n`);
    const ok = await http.inject({ method: 'POST', url: '/api/settings/reload' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ applied: true, errors: [], changed: ['pollIntervalSeconds'] });
    write('pollIntervalSeconds: 1');
    const bad = await http.inject({ method: 'POST', url: '/api/settings/reload' });
    expect(bad.statusCode).toBe(422);
    expect((bad.json() as SettingsReloadDto).applied).toBe(false);
    expect(holder.current().pollIntervalSeconds).toBe(44);
  });
});
