import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ConfigHolder } from '../src/config-holder';
import type { StoredToolLock } from '../src/db/tool-locks';
import { register } from '../src/http/routes/tool-locks';
import type { User } from '../src/access/access';
import type { ToolLock } from '../src/runner/types';

const admin: User = { providerId: 'p', sub: 'a', name: 'Ada', email: null, roles: ['admin'] };
const viewer: User = { providerId: 'p', sub: 'v', name: 'Vic', email: null, roles: [] };

const lock = (tool: string, request: string, version: string): ToolLock => ({
  tool,
  request,
  version,
  backend: tool,
  platforms: { 'linux-x64': { url: `u-${version}`, checksum: `sha256:${version}` } },
  options: null,
});

function setup(user: User, opts: { fail?: Error; skip?: string; replaceError?: { code: string } } = {}) {
  const rows: StoredToolLock[] = [];
  const add = (l: ToolLock, by: string, replacedAt: Date | null = null) =>
    rows.push({ ...l, id: rows.length + 1, lockedBy: by, lockedAt: new Date(), replacedAt });
  add(lock('node', '24', '24'), 'seed');
  add(lock('java', 'zulu-21', '21.0.1'), 'seed');
  add(lock('go', '1', '1.2.0'), 'seed', new Date());
  const calls: { image: string; tools: Record<string, string>; bump?: boolean }[] = [];
  const runner = {
    lockTools: async (image: string, tools: Record<string, string>, o: { bump?: boolean }) => {
      calls.push({ image, tools, bump: o.bump });
      if (opts.fail) throw opts.fail;
      return Object.entries(tools)
        .filter(([t]) => t !== opts.skip)
        .map(([t, r]) => lock(t, r, `${r}.new`));
    },
  };
  const toolLocks = {
    listToolLocks: async () => rows.map((r) => ({ ...r })),
    replaceToolLock: async (l: ToolLock, by: string) => {
      if (opts.replaceError) throw Object.assign(new Error('duplicate'), opts.replaceError);
      for (const r of rows)
        if (r.tool === l.tool && r.request === l.request && !r.replacedAt) r.replacedAt = new Date();
      add(l, by);
    },
  };
  const holder = new ConfigHolder({ admins: ['admin'], repositories: [], toolcache: { image: 'base' } } as never);
  const app = Fastify();
  app.decorateRequest('tokenUser', null);
  app.addHook('onRequest', async (req) => {
    req.tokenUser = user;
  });
  register(app, { holder, toolLocks, runner });
  return { app, rows, calls };
}

describe('tool lock routes', () => {
  it('gives all rows with floating to a non-admin', async () => {
    const { app } = setup(viewer);
    const res = await app.inject('/api/tool-locks');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.map((r: { floating: boolean }) => r.floating)).toEqual([false, true, true]);
    expect(body[0].platforms).toEqual([{ platform: 'linux-x64', checksum: 'sha256:24', url: 'u-24' }]);
    expect(body[2].replacedAt).not.toBeNull();
  });

  it('refuses both POST routes for a non-admin', async () => {
    const { app, calls, rows } = setup(viewer);
    for (const url of ['/api/tool-locks/2/relock', '/api/tool-locks/relock-floating']) {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('Only an admin can re-lock the tools.');
    }
    expect(calls).toEqual([]);
    expect(rows).toHaveLength(3);
  });

  it('re-locks one floating row for an admin', async () => {
    const { app, calls, rows } = setup(admin);
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/2/relock' });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([{ image: 'base', tools: { java: 'zulu-21' }, bump: true }]);
    expect(rows[1]?.replacedAt).not.toBeNull();
    expect(rows[3]).toMatchObject({ tool: 'java', version: 'zulu-21.new', lockedBy: 'Ada', replacedAt: null });
    expect(res.json()).toHaveLength(4);
  });

  it('gives 404, 409, and 400 and calls no runner', async () => {
    const { app, calls } = setup(admin);
    expect((await app.inject({ method: 'POST', url: '/api/tool-locks/99/relock' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/tool-locks/3/relock' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/tool-locks/1/relock' })).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('re-locks all floating rows in one call', async () => {
    const { app, calls, rows } = setup(admin);
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/relock-floating' });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([{ image: 'base', tools: { java: 'zulu-21' }, bump: true }]);
    expect(rows.filter((r) => !r.replacedAt).map((r) => r.tool)).toEqual(['node', 'java']);
  });

  it('calls no runner when no row is floating', async () => {
    const { app, calls, rows } = setup(admin);
    rows[1]!.replacedAt = new Date();
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/relock-floating' });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([]);
    expect(res.json()).toHaveLength(3);
  });

  it('gives 502 and no change when the runner fails', async () => {
    const { app, rows } = setup(admin, { fail: new Error('mise failed') });
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/2/relock' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('mise failed');
    expect(rows).toHaveLength(3);
  });

  it('gives 502 when the result has no lock for the pair', async () => {
    const { app, rows } = setup(admin, { skip: 'java' });
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/2/relock' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('java zulu-21');
    expect(rows).toHaveLength(3);
  });

  it('gives 409 on a unique violation', async () => {
    const { app } = setup(admin, { replaceError: { code: '23505' } });
    const res = await app.inject({ method: 'POST', url: '/api/tool-locks/2/relock' });
    expect(res.statusCode).toBe(409);
  });
});
