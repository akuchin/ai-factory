import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Finding } from '@ai-factory/shared';
import { defaultPipeline } from './helpers/defaults';
import type { Deps } from '../src/temporal/deps';

const runCheckOnly = vi.fn();
vi.mock('../src/temporal/agent-step', () => ({ runCheckOnly: (...a: unknown[]) => runCheckOnly(...a) }));

const { runBaselineCheck } = await import('../src/temporal/baseline-check');

const SHA = 'c'.repeat(40);
const finding: Finding = { source: 'check', severity: 'blocking', title: 'bad token abc123' };

interface Row {
  repo: string;
  baseSha: string;
  passed: boolean;
  findings: Finding[];
  logTail: string[];
  seconds: number;
  checkedAt: Date;
}

function setup(o: { check?: boolean; repository?: boolean; row?: Row } = {}) {
  const rows = new Map<string, Row>();
  if (o.row) rows.set(`${o.row.repo}@${o.row.baseSha}`, o.row);
  const set = vi.fn(async (row: Row) => {
    rows.set(`${row.repo}@${row.baseSha}`, row);
  });
  const pipeline = {
    ...defaultPipeline('simulated'),
    check: o.check === false ? null : { script: 'true', source: 'c.sh', maxSeconds: 60 },
  };
  const deps = {
    config: { repositories: [{ repo: 'acme/web', with: [] }] },
    store: {
      getTask: async () => ({ id: 1, repo: 'acme/web', baseBranch: null, targetBranch: null, kind: 'task' }),
      getTaskExtra: async () => ({ pipeline }),
      getBaselineCheck: async (repo: string, sha: string) => rows.get(`${repo}@${sha}`) ?? null,
      setBaselineCheck: set,
    },
    mirror: { fetch: async () => ({ defaultBranch: 'main', baseSha: SHA }) },
    agents: { simulated: { id: 'simulated', usesRepository: o.repository !== false } },
    redactor: { redact: (t: string) => t.replace('abc123', '***') },
  } as unknown as Deps;
  return { deps, set, rows };
}

vi.mock('../src/temporal/deps', async (orig) => {
  const m = await orig<typeof import('../src/temporal/deps')>();
  return {
    ...m,
    requireTask: async (store: { getTask: () => Promise<unknown> }) => store.getTask(),
    forTask: (d: unknown) => d,
  };
});
vi.mock('../src/agent/types', async (orig) => {
  const m = await orig<typeof import('../src/agent/types')>();
  return { ...m, agentTraits: (a: { usesRepository: boolean }) => ({ usesRepository: a.usesRepository }) };
});

beforeEach(() => {
  runCheckOnly.mockReset();
  runCheckOnly.mockResolvedValue({ passed: false, findings: [finding], run: { tail: ['l1', 'abc123'], seconds: 4 } });
});

const stored = (passed: boolean): Row => ({
  repo: 'acme/web',
  baseSha: SHA,
  passed,
  findings: passed ? [] : [finding],
  logTail: [],
  seconds: 1,
  checkedAt: new Date('2026-01-01T00:00:00Z'),
});

describe('runBaselineCheck', () => {
  it('runs the check once, stores the redacted row, and returns cached false', async () => {
    const { deps, set } = setup();
    const r = await runBaselineCheck(deps, { taskId: 1, force: false });
    expect(runCheckOnly).toHaveBeenCalledTimes(1);
    expect(runCheckOnly.mock.calls[0]![1]).toMatchObject({ baseline: true, bases: { 'acme/web': { baseSha: SHA } } });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]![0]).toMatchObject({ repo: 'acme/web', baseSha: SHA, passed: false, seconds: 4 });
    expect(set.mock.calls[0]![0].findings[0]?.title).toBe('bad token ***');
    expect(set.mock.calls[0]![0].logTail).toEqual(['l1', '***']);
    expect(r).toMatchObject({ result: 'failed', cached: false, baseSha: SHA, baseBranch: 'main' });
  });

  it.each([true, false])('uses a stored row (passed %s) with no run', async (passed) => {
    const { deps, set } = setup({ row: stored(passed) });
    const r = await runBaselineCheck(deps, { taskId: 1, force: false });
    expect(runCheckOnly).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(r).toMatchObject({ result: passed ? 'passed' : 'failed', cached: true });
  });

  it('force runs the check and replaces a stored failed row', async () => {
    runCheckOnly.mockResolvedValue({ passed: true, findings: [], run: { tail: [], seconds: 2 } });
    const { deps, set, rows } = setup({ row: stored(false) });
    const r = await runBaselineCheck(deps, { taskId: 1, force: true });
    expect(runCheckOnly).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
    expect(rows.get(`acme/web@${SHA}`)?.passed).toBe(true);
    expect(r).toMatchObject({ result: 'passed', cached: false });
  });

  it('skips with no check in the pipeline', async () => {
    const { deps } = setup({ check: false });
    expect((await runBaselineCheck(deps, { taskId: 1, force: false })).result).toBe('skipped');
    expect(runCheckOnly).not.toHaveBeenCalled();
  });

  it('skips when the agent has no repository', async () => {
    const { deps } = setup({ repository: false });
    expect((await runBaselineCheck(deps, { taskId: 1, force: false })).result).toBe('skipped');
    expect(runCheckOnly).not.toHaveBeenCalled();
  });
});
