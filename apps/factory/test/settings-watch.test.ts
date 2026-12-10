import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@temporalio/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { buildHttpApp } from '../src/http/server';
import { SettingsService } from '../src/settings/service';
import { asStore, fakeStore } from './helpers/typed-fakes';

const ENV = {
  FACTORY_DATABASE_URL: 'postgres://user:db-password-value@x/db',
  ONE_TOKEN: 'one-token-value',
};
const yaml = (extra = '', runner = 'sim-1') => `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
runners:
  - { name: ${runner}, type: simulated, host: local, slots: 1 }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN, label: factory }
${extra}`;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

function setup(readOnly = false, text = yaml()) {
  const dir = mkdtempSync(join(tmpdir(), 'settings-watch-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, text);
  const parsed = parseConfigText(text, ENV);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const holder = new ConfigHolder(parsed.config);
  const service = new SettingsService({ holder, path, env: ENV, readOnly });
  return { holder, service, path, dir, write: (t: string) => writeFileSync(path, t) };
}

async function http(s: ReturnType<typeof setup>) {
  return buildHttpApp({
    holder: s.holder,
    store: asStore(fakeStore({})),
    temporal: {} as unknown as Client,
    recheckRepositories: async () => undefined,
    settings: s.service,
    changes: { subscribe: () => () => undefined },
  });
}

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());

describe('read-only mode', () => {
  it('refuses a save and changes nothing (R3)', async () => {
    const s = setup(true);
    const app = await http(s);
    const before = readdirSync(s.dir);
    const config = s.holder.current();
    const r = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { text: yaml('pollIntervalSeconds: 55\n'), hash: sha(yaml()) },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({
      error: 'The configuration is read only. Change factory.config in the Helm values or the ConfigMap.',
      readOnly: true,
    });
    expect(readFileSync(s.path, 'utf8')).toBe(yaml());
    expect(readdirSync(s.dir)).toEqual(before);
    expect(s.holder.current()).toBe(config);
  });

  it('gives no history (R4)', async () => {
    const s = setup(true);
    const name = 'factory.20240101T000000Z.yaml';
    mkdirSync(join(s.dir, 'history'));
    writeFileSync(join(s.dir, 'history', name), 'old');
    const app = await http(s);
    expect((await app.inject({ method: 'GET', url: '/api/settings/history' })).json()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/api/settings/history/${name}` })).statusCode).toBe(404);
  });

  it('tells the mode in GET /api/settings (R2)', async () => {
    for (const readOnly of [true, false]) {
      const app = await http(setup(readOnly));
      const body = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
      expect(body).toMatchObject({ readOnly, restartNeeded: [] });
    }
  });
});

describe('checkFile', () => {
  it('does nothing for the same bytes, and applies a change (R7, R8)', async () => {
    const s = setup();
    await s.service.rememberFile();
    const replace = vi.spyOn(s.holder, 'replace');
    await s.service.checkFile();
    expect(replace).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
    s.write(yaml('pollIntervalSeconds: 55\n'));
    await s.service.checkFile();
    expect(s.holder.current().pollIntervalSeconds).toBe(55);
    expect(logs.join('\n')).toMatch(/changed on disk/);
    expect(logs.join('\n')).toMatch(/Changed: pollIntervalSeconds/);
    await s.service.checkFile();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('follows a swap of the ..data link (R7)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'settings-link-'));
    mkdirSync(join(dir, '..v1'));
    writeFileSync(join(dir, '..v1', 'factory.yaml'), yaml());
    symlinkSync('..v1', join(dir, '..data'));
    symlinkSync('..data/factory.yaml', join(dir, 'factory.yaml'));
    const path = join(dir, 'factory.yaml');
    const parsed = parseConfigText(yaml(), ENV);
    if (!parsed.ok) throw new Error('bad');
    const holder = new ConfigHolder(parsed.config);
    const service = new SettingsService({ holder, path, env: ENV, readOnly: true });
    await service.rememberFile();
    mkdirSync(join(dir, '..v2'));
    writeFileSync(join(dir, '..v2', 'factory.yaml'), yaml('pollIntervalSeconds: 77\n'));
    symlinkSync('..v2', join(dir, '..data.tmp'));
    renameSync(join(dir, '..data.tmp'), join(dir, '..data'));
    await service.checkFile();
    expect(holder.current().pollIntervalSeconds).toBe(77);
  });

  it('logs a file with errors one time (R8)', async () => {
    const s = setup();
    await s.service.rememberFile();
    const before = s.holder.current();
    s.write(yaml().replace('label: factory', 'label: 5'));
    await s.service.checkFile();
    expect(s.holder.current()).toBe(before);
    const count = logs.length;
    expect(logs.join('\n')).toMatch(/not applied/);
    await s.service.checkFile();
    expect(logs.length).toBe(count);
  });

  it('keeps the restart keys and tells them (R13)', async () => {
    const s = setup();
    const app = await http(s);
    await s.service.rememberFile();
    s.write(yaml('', 'sim-2'));
    await s.service.checkFile();
    expect(s.holder.current().runners[0]?.name).toBe('sim-1');
    expect(logs.join('\n')).toMatch(/Need a restart: runners/);
    const body = () => app.inject({ method: 'GET', url: '/api/settings' }).then((r) => r.json());
    expect((await body()).restartNeeded).toEqual(['runners']);
    s.write(yaml());
    await s.service.checkFile();
    expect((await body()).restartNeeded).toEqual([]);
  });

  it('does not apply a saved text again (R10)', async () => {
    const s = setup();
    await s.service.rememberFile();
    const text = yaml('pollIntervalSeconds: 55\n');
    await s.service.save(text, sha(yaml()));
    const replace = vi.spyOn(s.holder, 'replace');
    await s.service.checkFile();
    expect(replace).not.toHaveBeenCalled();
  });

  it('logs a read error one time and keeps the configuration (R9)', async () => {
    const s = setup();
    await s.service.rememberFile();
    const before = s.holder.current();
    rmSync(s.path);
    await s.service.checkFile();
    await s.service.checkFile();
    expect(logs.filter((l) => l.includes('Cannot read'))).toHaveLength(1);
    expect(s.holder.current()).toBe(before);
    expect(existsSync(s.path)).toBe(false);
  });
});
