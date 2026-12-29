import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { Poller } from '../src/poller/poller';

const config = {
  pollIntervalSeconds: 30,
  temporal: { taskQueue: 'q' },
  github: { write: true, branchLabelPrefix: 'base:' },
  repositories: [
    { repo: 'o/a', label: 'factory', branches: [], branchPrefix: 'factory', commitMessage: {}, with: [] },
    { repo: 'o/b', label: 'factory', branches: [], branchPrefix: 'factory', commitMessage: {} },
  ],
} as unknown as Config;

function setup(opts: { setRepoPoll?: () => Promise<void> } = {}) {
  const store = {
    repositories: {
      setRepoPoll: vi.fn((_repo: string, _err: string | null) =>
        opts.setRepoPoll ? opts.setRepoPoll() : Promise.resolve(),
      ),
    },
  };
  const holder = new ConfigHolder(config);
  const intake = { poll: vi.fn(async () => {}) };
  const follower = { follow: vi.fn(async () => {}) };
  return { poller: new Poller(holder, store, intake, follower), intake, follower, store, holder };
}

const logged = (spy: { mock: { calls: unknown[][] } }, text: string) =>
  spy.mock.calls.some((c) => String(c[0]).includes('[poller]') && String(c[0]).includes(text));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Poller', () => {
  it('continues when setRepoPoll fails', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake, follower } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    await expect(poller.pollAll()).resolves.toBeUndefined();
    expect(intake.poll).toHaveBeenCalledTimes(2);
    expect(follower.follow).toHaveBeenCalledTimes(2);
    expect(logged(spy, 'db down')).toBe(true);
  });

  it('polls again on the next tick after a failed poll', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake } = setup({ setRepoPoll: () => Promise.reject(new Error('db down')) });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(intake.poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(intake.poll).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it('runs one poll for two polls at the same time, and the next poll works', async () => {
    const { poller, intake } = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    intake.poll.mockImplementation(() => gate);
    const polls = [poller.pollAll(), poller.pollAll()];
    release();
    await Promise.all(polls);
    expect(intake.poll).toHaveBeenCalledTimes(2);
    await poller.pollAll();
    expect(intake.poll).toHaveBeenCalledTimes(4);
  });

  it('saves the error of the intake as the poll result, and polls the next repository', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake, store } = setup();
    intake.poll.mockRejectedValueOnce(new Error('temporal down'));
    await poller.pollAll();
    expect(store.repositories.setRepoPoll.mock.calls).toEqual([
      ['o/a', 'temporal down'],
      ['o/b', null],
    ]);
  });

  it('saves the result of the poll of each repository', async () => {
    const { poller, store } = setup();
    await poller.pollAll();
    expect(store.repositories.setRepoPoll.mock.calls).toEqual([
      ['o/a', null],
      ['o/b', null],
    ]);
  });

  it('goes on with the next repository after an error of the follower', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { poller, intake, follower } = setup();
    follower.follow.mockRejectedValueOnce(new Error('db down'));
    await poller.pollAll();
    expect(intake.poll).toHaveBeenCalledTimes(2);
    expect(follower.follow).toHaveBeenCalledTimes(2);
    expect(logged(spy, 'db down')).toBe(true);
  });

  it('polls at the new interval after a reload, and not after stop', async () => {
    vi.useFakeTimers();
    const { poller, intake, holder } = setup();
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await holder.replace({ ...config, pollIntervalSeconds: 100 });
    intake.poll.mockClear();
    await vi.advanceTimersByTimeAsync(99_000);
    expect(intake.poll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(intake.poll).toHaveBeenCalled();
    poller.stop();
    intake.poll.mockClear();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(intake.poll).not.toHaveBeenCalled();
  });

  it('the next pollAll reads the new repository', async () => {
    const { poller, intake, holder } = setup();
    await holder.replace({ ...config, repositories: [{ repo: 'o/c' }] } as unknown as Config);
    await poller.pollAll();
    expect((intake.poll.mock.calls as unknown as { repo: string }[][]).map((c) => c[0]?.repo)).toEqual(['o/c']);
  });
});
