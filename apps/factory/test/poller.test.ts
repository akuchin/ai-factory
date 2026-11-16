import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config";
import { Poller } from "../src/poller";

const config = {
  pollIntervalSeconds: 30,
  temporal: { taskQueue: "q" },
  repositories: [{ repo: "o/a" }, { repo: "o/b" }],
} as unknown as Config;

function setup(
  opts: {
    setRepoPoll?: () => Promise<void>;
    notify?: () => Promise<void>;
  } = {},
) {
  const store = {
    setRepoPoll: vi.fn((_repo: string, _err: string | null) =>
      opts.setRepoPoll ? opts.setRepoPoll() : Promise.resolve(),
    ),
    notify: vi.fn((_topic: string) =>
      opts.notify ? opts.notify() : Promise.resolve(),
    ),
    syncLabelPresence: vi.fn(async () => false),
    ensureTask: vi.fn(),
    markWorkflowStarted: vi.fn(),
    setLabeledAt: vi.fn(),
    listFollowedPrs: vi.fn(async () => []),
  };
  const github = {
    listLabeledIssues: vi.fn(async () => []),
    labeledAt: vi.fn(),
    pullRequestEnd: vi.fn(),
  };
  const temporal = { workflow: { start: vi.fn() } };
  const poller = new Poller(
    config,
    store as never,
    github as never,
    temporal as never,
  );
  return { poller, store, github };
}

const logged = (spy: { mock: { calls: unknown[][] } }, text: string) =>
  spy.mock.calls.some(
    (c) => String(c[0]).includes("[poller]") && String(c[0]).includes(text),
  );

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Poller", () => {
  it("T1: continues when setRepoPoll fails", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { poller, github, store } = setup({
      setRepoPoll: () => Promise.reject(new Error("db down")),
    });
    await expect(poller.pollAll()).resolves.toBeUndefined();
    expect(github.listLabeledIssues).toHaveBeenCalledTimes(2);
    expect(store.listFollowedPrs).toHaveBeenCalledTimes(2);
    expect(logged(spy, "db down")).toBe(true);
  });

  it("T2: logs a failed poll and polls again on the next tick", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { poller, github } = setup({
      notify: () => Promise.reject(new Error("db down")),
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(logged(spy, "db down")).toBe(true);
    expect(github.listLabeledIssues).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(github.listLabeledIssues).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it("T3: saves the result and notifies when the database works", async () => {
    const { poller, store } = setup();
    await poller.pollAll();
    expect(store.setRepoPoll).toHaveBeenCalledWith("o/a", null);
    expect(store.setRepoPoll).toHaveBeenCalledWith("o/b", null);
    expect(store.setRepoPoll).toHaveBeenCalledTimes(2);
    expect(store.notify).toHaveBeenCalledTimes(1);
    expect(store.notify).toHaveBeenCalledWith("repositories");
  });
});
