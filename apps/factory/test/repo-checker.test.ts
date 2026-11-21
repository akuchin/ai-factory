import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { RepoChecker } from '../src/repo-checker';

const config = {
  checkIntervalSeconds: 60,
  repositories: [{ repo: 'o/a' }, { repo: 'o/b' }],
} as unknown as Config;

function setup(opts: { check?: (repo: string) => Promise<unknown>; set?: () => Promise<void> } = {}) {
  const check = vi.fn((_github: unknown, r: { repo: string }) =>
    opts.check ? opts.check(r.repo) : Promise.resolve({ repo: r.repo }),
  );
  const setRepoChecks = vi.fn((_repo: string, _res: unknown) => (opts.set ? opts.set() : Promise.resolve()));
  const holder = new ConfigHolder(config);
  const checker = new RepoChecker({
    holder,
    store: { setRepoChecks } as never,
    github: {} as never,
    diagnose: check as never,
    agentNames: ['simulated'],
  });
  return { checker, check, setRepoChecks, holder };
}

afterEach(() => vi.useRealTimers());

describe('RepoChecker', () => {
  it('T1: shares the running check', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { checker, check } = setup({
      check: async (repo) => {
        await gate;
        return { repo };
      },
    });
    const p1 = checker.checkAll();
    const p2 = checker.checkAll();
    expect(p2).toBe(p1);
    release();
    await p1;
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('T2: starts a new check after the end', async () => {
    const { checker, check } = setup();
    await checker.checkAll();
    await checker.checkAll();
    expect(check).toHaveBeenCalledTimes(4);
  });

  it('T3: continues after an error of one repository', async () => {
    const { checker, setRepoChecks } = setup({
      check: async (repo) => {
        if (repo === 'o/a') throw new Error('boom');
        return { repo };
      },
    });
    await expect(checker.checkAll()).resolves.toBeUndefined();
    expect(setRepoChecks).toHaveBeenCalledTimes(1);
    expect(setRepoChecks.mock.calls[0]?.[0]).toBe('o/b');
  });

  it('T4: clears the guard when the store fails', async () => {
    const { checker, check } = setup({ set: () => Promise.reject(new Error('db')) });
    await expect(checker.checkAll()).resolves.toBeUndefined();
    await checker.checkAll();
    expect(check).toHaveBeenCalledTimes(4);
  });

  it('T5: start and stop control the timer', async () => {
    vi.useFakeTimers();
    const { checker, check } = setup();
    checker.start();
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check.mock.calls.length).toBeGreaterThan(2);
    const n = check.mock.calls.length;
    checker.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(check).toHaveBeenCalledTimes(n);
  });

  it('R7: restarts the timer at the new interval', async () => {
    vi.useFakeTimers();
    const { checker, check, holder } = setup();
    checker.start();
    await vi.advanceTimersByTimeAsync(0);
    const n0 = check.mock.calls.length;
    await holder.replace({ ...config, checkIntervalSeconds: 100 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check.mock.calls.length).toBe(n0);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(check.mock.calls.length).toBeGreaterThan(n0);
    checker.stop();
    const n1 = check.mock.calls.length;
    await holder.replace({ ...config, checkIntervalSeconds: 10 });
    await vi.advanceTimersByTimeAsync(200_000);
    expect(check.mock.calls.length).toBe(n1);
  });

  it('R8: checkRepos checks only the named repositories', async () => {
    const { checker, check } = setup();
    await checker.checkRepos(['o/a']);
    expect(check.mock.calls.map((c) => c[1].repo)).toEqual(['o/a']);
  });
});
