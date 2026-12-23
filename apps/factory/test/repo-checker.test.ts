import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { checkRepository, diagnoseRepository, RepoChecker } from '../src/repo-checker';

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
    tracker: {} as never,
    codeHost: {} as never,
    diagnose: check as never,
    agentNames: () => ['simulated'],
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

describe('RepoChecker warning for authors: any', () => {
  const warnings = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter((c) => String(c[0]).includes('authors: any on a public repository'));

  function withMode(authors: string, isPrivate: boolean) {
    const cfg = { checkIntervalSeconds: 60, repositories: [{ repo: 'o/a', authors }] } as unknown as Config;
    const holder = new ConfigHolder(cfg);
    const diagnose = vi.fn(
      async (_g: unknown, _r: unknown, _v: unknown, _w: unknown, onVisibility?: (p: boolean) => void) => {
        onVisibility?.(isPrivate);
        return [];
      },
    );
    const checker = new RepoChecker({
      holder,
      store: { setRepoChecks: vi.fn(async () => {}) } as never,
      tracker: {} as never,
      codeHost: {} as never,
      diagnose: diagnose as never,
      agentNames: () => [],
    });
    return { checker, holder, cfg };
  }

  it('logs one warning over two checks and one more after a reload', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { checker, holder, cfg } = withMode('any', false);
    await checker.checkAll();
    await checker.checkAll();
    expect(warnings(spy)).toHaveLength(1);
    await holder.replace({ ...cfg });
    await checker.checkAll();
    expect(warnings(spy)).toHaveLength(2);
    spy.mockRestore();
  });

  it('logs no warning for a private repository or for trusted', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await withMode('any', true).checker.checkAll();
    await withMode('trusted', false).checker.checkAll();
    expect(warnings(spy)).toHaveLength(0);
    spy.mockRestore();
  });
});

describe('diagnoseRepository with Jira', () => {
  const codeHost = {
    write: false,
    missingEnv: () => null,
    probeUser: async () => ({ ok: true, value: { login: 'bot' } }),
    probeRepository: async () => ({ ok: true, value: { fullName: 'o/a', isPrivate: false, push: true } }),
    probeConfigFolder: async () => ({ ok: true, value: { entries: null, read: async () => null } }),
  } as never;
  const target = (jira?: object) => ({
    repo: 'o/a',
    auth: { kind: 'token' as const, tokenEnv: 'T' },
    label: 'factory',
    authors: 'trusted' as const,
    ...(jira ? { jira: jira as never } : {}),
  });

  it('shows the row "Jira" with the result of the tracker for a Jira repository', async () => {
    const tracker = { probeTrigger: async () => ({ ok: true, value: { notes: ['No issue is in the status "A".'] } }) };
    const checks = await diagnoseRepository({ tracker: tracker as never, codeHost }, target({ project: 'PROJ' }));
    const row = checks.find((c) => c.id === 'jira');
    expect(row).toMatchObject({ title: 'Jira', status: 'note' });
    expect(row?.detail).toContain('No issue is in the status "A".');
    expect(checks.some((c) => c.id === 'label_exists')).toBe(false);
  });

  it('shows the error of the tracker as a failure', async () => {
    const tracker = {
      probeTrigger: async () => ({ ok: false, status: undefined, message: 'jira.statuses.review "X" is bad' }),
    };
    const checks = await diagnoseRepository({ tracker: tracker as never, codeHost }, target({ project: 'PROJ' }));
    expect(checks.find((c) => c.id === 'jira')).toMatchObject({
      status: 'fail',
      detail: 'jira.statuses.review "X" is bad',
    });
  });

  it('R12: fails the check of a "with" repository whose branch does not exist', async () => {
    const tracker = { probeTrigger: async () => ({ ok: true, value: null }) };
    const branchExists = vi.fn(async (_r: unknown, b: string) => b === 'main');
    const host = { ...(codeHost as object), branchExists } as never;
    const auth = { kind: 'token' as const, tokenEnv: 'T' };
    const run = (branch: string | null) =>
      diagnoseRepository({ tracker: tracker as never, codeHost: host }, target(), undefined, [
        { repo: 'o/lib', auth, branch },
      ]);
    const gone = (await run('develop')).find((c) => c.id === 'with_access');
    expect(gone?.status).toBe('fail');
    expect(gone?.detail).toContain('o/lib: the branch develop does not exist.');
    expect((await run('main')).find((c) => c.id === 'with_access')?.status).toBe('ok');
    expect((await run(null)).find((c) => c.id === 'with_access')?.status).toBe('ok');
  });

  it('keeps the row "label" for a GitHub repository', async () => {
    const tracker = { probeTrigger: async () => ({ ok: true, value: null }) };
    const checks = await diagnoseRepository({ tracker: tracker as never, codeHost }, target());
    expect(checks.find((c) => c.id === 'label_exists')).toMatchObject({ status: 'ok', detail: 'Found.' });
  });
});

describe('checkRepository secrets', () => {
  const cfg = (secrets: boolean) =>
    ({
      secrets: { tok: { env: 'CHECK_TOK' } },
      mcpServers: {},
      environments: { e: { files: [], env: { A: { secret: 'tok' } } } },
      repositories: [{ repo: 'o/a', environment: secrets ? 'e' : undefined }],
    }) as unknown as Config;
  const run = (c: Config, diagnose: unknown, env: NodeJS.ProcessEnv) =>
    checkRepository(
      { tracker: {} as never, codeHost: {} as never, agentNames: () => [], diagnose: diagnose as never },
      c,
      c.repositories[0] as never,
      undefined,
      env,
    );
  const ok = async () => [{ id: 'token_valid', title: 't', status: 'ok', detail: '' }];

  it('fails with the secret and variable names', async () => {
    const checks = await run(cfg(true), ok, {});
    const s = checks.find((c) => c.id === 'secrets');
    expect(s?.status).toBe('fail');
    expect(s?.detail).toContain('tok');
    expect(s?.detail).toContain('CHECK_TOK');
  });

  it('is ok with no value in the detail, and absent with no secret', async () => {
    const s = (await run(cfg(true), ok, { CHECK_TOK: 'hunter2value' })).find((c) => c.id === 'secrets');
    expect(s?.status).toBe('ok');
    expect(s?.detail).not.toContain('hunter2value');
    expect((await run(cfg(false), ok, {})).some((c) => c.id === 'secrets')).toBe(false);
  });

  it('still adds the check when the diagnosis stops early', async () => {
    const early = async () => [{ id: 'token_valid', title: 't', status: 'fail', detail: 'x' }];
    expect((await run(cfg(true), early, {})).map((c) => c.id)).toEqual(['token_valid', 'secrets']);
  });
});
