import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { onRepositoriesReplaced } from '../src/startup/listeners';

const cfg = (repositories: unknown[] = [], extra: object = {}) => ({ repositories, ...extra }) as unknown as Config;

describe('ConfigHolder', () => {
  it('gives the initial and the new config; a listener sees next as current', async () => {
    const a = cfg();
    const b = cfg();
    const holder = new ConfigHolder(a);
    expect(holder.current()).toBe(a);
    const seen: unknown[] = [];
    holder.onReplace((next, prev) => void seen.push([next, prev, holder.current()]));
    await holder.replace(b);
    expect(holder.current()).toBe(b);
    expect(seen).toEqual([[b, a, b]]);
  });

  it('awaits listeners in sequence and survives errors', async () => {
    const holder = new ConfigHolder(cfg());
    const order: string[] = [];
    holder.onReplace(async () => {
      await new Promise((r) => setTimeout(r, 10));
      order.push('1');
    });
    holder.onReplace(() => {
      throw new Error('sync');
    });
    holder.onReplace(() => Promise.reject(new Error('async')));
    holder.onReplace(() => void order.push('4'));
    await expect(holder.replace(cfg())).resolves.toBeUndefined();
    expect(order).toEqual(['1', '4']);
  });

  it('the remove function stops the calls', async () => {
    const holder = new ConfigHolder(cfg());
    const fn = vi.fn();
    const off = holder.onReplace(fn);
    await holder.replace(cfg());
    off();
    await holder.replace(cfg());
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('onRepositoriesReplaced', () => {
  const repo = (name: string, label = 'factory') => ({ repo: name, label, auth: { kind: 'token', tokenEnv: 'T' } });
  const deps = () => ({
    store: { repositories: { syncRepositories: vi.fn(async () => {}) } },
    checker: { checkRepos: vi.fn(async (_repos: string[]) => {}) },
    tokens: { missingEnv: vi.fn(() => null) },
  });

  it('syncs and checks only the added and the changed repositories', async () => {
    const d = deps();
    const prev = cfg([repo('o/a'), repo('o/b'), repo('o/c')]);
    const next = cfg([repo('o/a'), repo('o/b', 'other'), repo('o/d')]);
    await onRepositoriesReplaced(d, next, prev);
    expect(d.store.repositories.syncRepositories).toHaveBeenCalledTimes(1);
    expect(d.checker.checkRepos.mock.calls.map(([repos]) => repos.toSorted())).toEqual([['o/b', 'o/d']]);
  });

  it('checks nothing for an unchanged config', async () => {
    const d = deps();
    await onRepositoriesReplaced(d, cfg([repo('o/a')]), cfg([repo('o/a')]));
    expect(d.store.repositories.syncRepositories).toHaveBeenCalledTimes(1);
    expect(d.checker.checkRepos).not.toHaveBeenCalled();
  });
});
