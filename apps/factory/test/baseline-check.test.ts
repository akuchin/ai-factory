import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Finding, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent, AgentInput, AgentResult } from '../src/agent/types';
import { Redactor } from '../src/events/log';
import { SimulatedRunner } from '../src/runner/simulated';
import { activityEnv } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

const SECRET = 'project-secret';
const finding: Finding = { source: 'check', severity: 'blocking', title: 'The earlier check failed' };

interface Row {
  repo: string;
  baseSha: string;
  passed: boolean;
  findings: Finding[];
  logTail: string[];
  seconds: number;
  checkedAt: Date;
}

class CheckOnlyAgent implements Agent {
  readonly id = 'check-only';
  readonly requiredRunnerType = null;
  readonly usesWorkspaceInputs = true;
  readonly defaultImage = 'test/check-only';
  readonly inputs: AgentInput[] = [];
  constructor(readonly usesRepository: boolean) {}
  modelFor(): string | null {
    return null;
  }
  async run(input: AgentInput): Promise<AgentResult> {
    this.inputs.push(input);
    return { outcome: 'succeeded', summary: 'ok', checkpoint: null, outputs: {}, findings: [], usage: ZERO_USAGE };
  }
}

type Env = Awaited<ReturnType<typeof activityEnv>>;
let env: Env | null = null;
afterEach(() => {
  env?.cleanup();
  env = null;
  vi.restoreAllMocks();
});

async function setup(o: { check?: boolean; repository?: boolean; exitCode?: number; earlier?: boolean } = {}) {
  let checks = 0;
  const runner = new SimulatedRunner('test-sim', 'local', 2, (cmd) => {
    if (!cmd.join(' ').includes('/work/check/check.sh')) return { stdout: [], exitCode: 0, durationMs: 0 };
    checks++;
    return { stdout: ['line 1', `token ${SECRET}`], exitCode: o.exitCode ?? 0, durationMs: 0 };
  });
  const agent = new CheckOnlyAgent(o.repository !== false);
  const e = await activityEnv({
    agents: { 'check-only': agent },
    runner,
    pipeline: {
      ...defaultPipeline('check-only'),
      check: o.check === false ? null : { script: 'true', source: 'c.sh', maxSeconds: 60 },
    },
  });
  env = e;
  const { sha } = await e.mirror
    .fetch({ repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } })
    .then((base) => ({ sha: base.baseSha }));
  const rows = new Map<string, Row>();
  if (o.earlier !== undefined) {
    rows.set(sha, {
      repo: 'test/demo',
      baseSha: sha,
      passed: o.earlier,
      findings: o.earlier ? [] : [finding],
      logTail: [],
      seconds: 1,
      checkedAt: new Date('2026-01-01T00:00:00Z'),
    });
  }
  Object.assign(e.store, {
    getBaselineCheck: async (repo: string, baseSha: string) => {
      const row = rows.get(baseSha);
      return row?.repo === repo ? row : null;
    },
    setBaselineCheck: async (row: Row) => void rows.set(row.baseSha, row),
  });
  const run = (force = false) => e.env.run(e.activities.runBaselineCheck, { taskId: 1, force });
  return { run, rows, sha, agent, checks: () => checks };
}

describe('runBaselineCheck', () => {
  it('runs the check on the base commit and stores the result with no secret value', async () => {
    const redact = Redactor.prototype.redact;
    vi.spyOn(Redactor.prototype, 'redact').mockImplementation(function (this: Redactor, text: string) {
      return redact.call(this, text).replaceAll(SECRET, '***');
    });
    const { run, rows, sha, agent, checks } = await setup({ exitCode: 1 });
    const r = await run();
    expect(checks()).toBe(1);
    expect(agent.inputs[0]?.repository).toMatchObject({ baseSha: sha, branchTip: null });
    expect(r).toMatchObject({ result: 'failed', cached: false, baseSha: sha, baseBranch: 'main' });
    const row = rows.get(sha)!;
    expect(row).toMatchObject({ repo: 'test/demo', passed: false });
    expect(row.findings[0]).toMatchObject({ severity: 'blocking' });
    expect(row.logTail).toEqual(['line 1', 'token ***']);
    expect(JSON.stringify([row, r])).not.toContain(SECRET);
  });

  it.each([true, false])('uses a stored result (passed %s) with no run', async (passed) => {
    const { run, checks } = await setup({ earlier: passed });
    expect(await run()).toMatchObject({ result: passed ? 'passed' : 'failed', cached: true });
    expect(checks()).toBe(0);
  });

  it('force runs the check and replaces a stored failed result', async () => {
    const { run, rows, sha, checks } = await setup({ earlier: false });
    expect(await run(true)).toMatchObject({ result: 'passed', cached: false });
    expect(checks()).toBe(1);
    expect(rows.get(sha)?.passed).toBe(true);
  });

  it.each([
    { missing: 'check in the pipeline', o: { check: false } },
    { missing: 'repository of the agent', o: { repository: false } },
  ])('skips with no $missing', async ({ o }) => {
    const { run, rows, checks } = await setup(o);
    expect((await run()).result).toBe('skipped');
    expect(checks()).toBe(0);
    expect(rows.size).toBe(0);
  });
});
