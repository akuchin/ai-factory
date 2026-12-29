import { createHash } from 'node:crypto';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SettingsCheckDto, SettingsReloadDto } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { asStore, fakeStore } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const failRename = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: async (...args: Parameters<typeof real.rename>) => {
      if (failRename.on) throw new Error('disk full');
      return real.rename(...args);
    },
  };
});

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
  return { holder, service, path, dir, write: (t: string) => writeFileSync(path, t) };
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
    const before = holder.current();
    const kc = `authProviders:
  - { id: kc, name: KC, issuer: 'http://idp.test', clientId: x, clientSecretEnv: KC_SECRET, rolesClaims: [roles] }
`;
    const env = { ...ENV, FACTORY_SESSION_KEY: 'ab'.repeat(32) };
    const s2 = new SettingsService({ holder, path: '/none', env });
    const r = await s2.apply(
      `${yaml(kc).replace('slots: 1', 'slots: 2').replace('localhost:8080', 'x.test')}temporal: { namespace: other }
simulation: { stepSeconds: 99 }
runLogs: { store: azure-blob, azureBlob: { account: a, container: c } }
`,
    );
    expect(r.applied).toBe(true);
    const keys = ['authProviders', 'publicUrl', 'runLogs', 'runners', 'simulation', 'storage', 'temporal'] as const;
    expect(r.changed.toSorted()).toEqual(keys);
    expect(r.restart.toSorted()).toEqual(keys);
    const cur = holder.current();
    for (const key of [...keys, 'sessionKey'] as const) expect(cur[key], key).toEqual(before[key]);
  });

  it('applies a change of only docsUrl with no restart', async () => {
    const { holder } = setup();
    const s2 = new SettingsService({ holder, path: '/none', env: ENV });
    const r = await s2.apply(`${yaml('')}docsUrl: https://docs.example.com/\n`);
    expect(r.applied).toBe(true);
    expect(r.changed).toContain('docsUrl');
    expect(r.restart).toEqual([]);
    expect(holder.current().docsUrl).toBe('https://docs.example.com/');
  });

  it('applies a change of only the runner labels with no restart', async () => {
    const { holder } = setup();
    const service = new SettingsService({ holder, path: '/none', env: ENV });
    const r = await service.apply(yaml().replace('slots: 1 }', 'slots: 1, labels: [java] }'));
    expect(r.applied).toBe(true);
    expect(r.changed).toEqual(['runners']);
    expect(r.restart).toEqual([]);
    expect(holder.current().runners[0]?.labels).toEqual(['java']);
  });

  it('still needs a restart for a new runner or a change of the slots, and keeps the old runners', async () => {
    const { holder } = setup();
    const service = new SettingsService({ holder, path: '/none', env: ENV });
    const more = await service.apply(
      yaml().replace(sim, `${sim}  - { name: sim-2, type: simulated, host: local, slots: 1, labels: [x] }\n`),
    );
    expect(more.restart).toEqual(['runners']);
    const slots = await service.apply(yaml().replace('slots: 1 }', 'slots: 2, labels: [java] }'));
    expect(slots.restart).toEqual(['runners']);
    expect(holder.current().runners).toHaveLength(1);
    expect(holder.current().runners[0]).toMatchObject({ slots: 1, labels: [] });
  });

  it('applies a change of the repository runsOn with no restart', async () => {
    const { holder } = setup();
    const service = new SettingsService({ holder, path: '/none', env: ENV });
    const r = await service.apply(yaml().replace('label: factory', 'label: factory, runsOn: [sim-1]'));
    expect(r.changed).toEqual(['repositories.org/one']);
    expect(r.restart).toEqual([]);
    expect(holder.current().repositories[0]?.runsOn).toEqual(['sim-1']);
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

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

describe('SettingsService save', () => {
  const histDir = (dir: string) => join(dir, 'history');

  it('refuses a wrong hash and changes nothing (R1)', async () => {
    const { holder, service, path, dir } = setup();
    const before = holder.current();
    const r = await service.save(`${yaml()}pollIntervalSeconds: 5\n`, sha('other'));
    expect(r).toEqual({ kind: 'conflict', hash: sha(yaml()) });
    expect(readFileSync(path, 'utf8')).toBe(yaml());
    expect(existsSync(histDir(dir))).toBe(false);
    expect(holder.current()).toBe(before);
  });

  it('gives a conflict with no hash when the file is missing', async () => {
    const { holder } = setup();
    const gone = new SettingsService({ holder, path: '/no/such/factory.yaml', env: ENV });
    expect(await gone.save('a: 1', sha(''))).toEqual({ kind: 'conflict', hash: null });
  });

  it('refuses a text with errors and changes nothing (R2)', async () => {
    const { holder, service, path, dir } = setup();
    const replace = vi.spyOn(holder, 'replace');
    const r = await service.save(yaml().replace('label: factory', 'label: 5'), sha(yaml()));
    expect(r).toMatchObject({ applied: false });
    expect((r as SettingsReloadDto).errors.map((e) => e.key)).toContain('repositories.0.label');
    expect(readFileSync(path, 'utf8')).toBe(yaml());
    expect(existsSync(histDir(dir))).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it('writes the text as received and applies it (R3, R4)', async () => {
    const { holder, service, path } = setup();
    const text = `# keep me\n${yaml(undefined, 'ai')}pollIntervalSeconds: 77\n`;
    const r = await service.save(text, sha(yaml()));
    expect(r).toMatchObject({ applied: true, changed: ['pollIntervalSeconds', 'repositories.org/one'], restart: [] });
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(holder.current().repositories[0]?.label).toBe('ai');
    expect((r as { hash: string }).hash).toBe((await service.readFile()).hash);
  });

  it('keeps the last settingsHistory copies and names them in the order of the saves', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-19T10:15:00Z'));
      const start = yaml('settingsHistory: 3\n');
      const { service, dir } = setup(start);
      mkdirSync(histDir(dir));
      writeFileSync(join(histDir(dir), 'notes.txt'), 'x');
      const texts = [start];
      let hash = sha(start);
      for (let i = 1; i <= 4; i++) {
        const text = `${start}pollIntervalSeconds: ${10 + i}\n`;
        texts.push(text);
        const r = await service.save(text, hash);
        hash = (r as { hash: string }).hash;
      }
      const names = readdirSync(histDir(dir))
        .filter((n) => n.startsWith('factory.'))
        .sort();
      expect(names).toEqual([
        'factory.20261119T101501Z.yaml',
        'factory.20261119T101502Z.yaml',
        'factory.20261119T101503Z.yaml',
      ]);
      expect(existsSync(join(histDir(dir), 'notes.txt'))).toBe(true);
      expect(names.map((n) => readFileSync(join(histDir(dir), n), 'utf8'))).toEqual(texts.slice(1, 4));
      const list = await service.history();
      expect(list[0]).toEqual({ name: names.at(-1), time: '2026-11-19T10:15:03Z', size: texts[3]?.length });
      expect(list.map((i) => i.name)).toEqual([...names].reverse());
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the old file and deletes the temporary file when the rename fails (R7)', async () => {
    const { holder, service, path, dir } = setup();
    const before = holder.current();
    failRename.on = true;
    try {
      await expect(service.save(`${yaml()}pollIntervalSeconds: 5\n`, sha(yaml()))).rejects.toThrow('disk full');
    } finally {
      failRename.on = false;
    }
    expect(readFileSync(path, 'utf8')).toBe(yaml());
    expect(holder.current()).toBe(before);
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('gives the new file the mode of the old file (R8)', async () => {
    const { service, path } = setup();
    chmodSync(path, 0o640);
    await service.save(`${yaml()}pollIntervalSeconds: 5\n`, sha(yaml()));
    expect(statSync(path).mode & 0o777).toBe(0o640);
  });

  it('lets one of two saves with the same hash pass (R9)', async () => {
    const { service } = setup();
    const results = await Promise.all([
      service.save(`${yaml()}pollIntervalSeconds: 10\n`, sha(yaml())),
      service.save(`${yaml()}pollIntervalSeconds: 20\n`, sha(yaml())),
    ]);
    expect(results.filter((r) => 'kind' in r)).toHaveLength(1);
    expect(results.filter((r) => 'applied' in r && r.applied)).toHaveLength(1);
  });

  it('reads the history, and refuses a name that is not a copy (R11, R12)', async () => {
    const { service, dir } = setup();
    expect(await service.history()).toEqual([]);
    await service.save(`${yaml()}pollIntervalSeconds: 5\n`, sha(yaml()));
    const [item] = await service.history();
    expect((await service.historyFile(item?.name as string))?.text).toBe(yaml());
    expect(await service.historyFile('factory.20000101T000000Z.yaml')).toBeNull();
    for (const bad of ['../factory.yaml', 'factory.yaml', 'a/b']) expect(await service.historyFile(bad)).toBeNull();
    writeFileSync(join(histDir(dir), 'other.yaml'), 'x');
    expect(await service.history()).toHaveLength(1);
  });
});

describe('settings routes', () => {
  async function app() {
    const s = setup();
    const http = await buildHttpApp({
      holder: s.holder,
      store: asStore(fakeStore({})),
      signals: fakeWorkflowSignals().signals,
      workflows: fakeWorkflowStarter(),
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
    expect(r.json()).toEqual({
      text: bytes.toString('utf8'),
      hash: createHash('sha256').update(bytes).digest('hex'),
      readOnly: false,
      restartNeeded: [],
    });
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

  it('saves, conflicts, and validates the body (R1, R2, R10)', async () => {
    const { http, holder, path } = await app();
    const put = (payload: unknown) => http.inject({ method: 'PUT', url: '/api/settings', payload: payload as object });
    for (const p of [
      {},
      { text: 'a' },
      { text: 'a', hash: 'ABC' },
      { hash: sha('x') },
      { text: 'x'.repeat(1_000_001), hash: sha('x') },
    ]) {
      expect((await put(p)).statusCode).toBe(400);
    }
    const conflict = await put({ text: yaml(), hash: sha('other') });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ hash: sha(yaml()) });
    expect((await put({ text: 'pollIntervalSeconds: 1', hash: sha(yaml()) })).statusCode).toBe(422);
    const text = `${yaml()}pollIntervalSeconds: 55\n`;
    const ok = await put({ text, hash: sha(yaml()) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ applied: true, changed: ['pollIntervalSeconds'], hash: sha(text) });
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(holder.current().pollIntervalSeconds).toBe(55);
    const list = await http.inject({ method: 'GET', url: '/api/settings/history' });
    const [item] = list.json() as { name: string }[];
    const one = await http.inject({ method: 'GET', url: `/api/settings/history/${item?.name}` });
    expect(one.json()).toEqual({ name: item?.name, text: yaml() });
  });

  it('refuses a bad history name and gives 404 for a missing copy (R12)', async () => {
    const { http } = await app();
    for (const name of ['factory.yaml', '..%2Ffactory.yaml', 'x.yaml']) {
      expect((await http.inject({ method: 'GET', url: `/api/settings/history/${name}` })).statusCode).toBe(400);
    }
    expect(
      (await http.inject({ method: 'GET', url: '/api/settings/history/factory.20000101T000000Z.yaml' })).statusCode,
    ).toBe(404);
    expect((await http.inject({ method: 'GET', url: '/api/settings/history' })).json()).toEqual([]);
  });
});
