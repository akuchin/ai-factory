import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { installTestRuntime } from './helpers/temporal-runtime';
import { prRoute, type TriageKind } from '@ai-factory/shared';
import { SimulatedAgent } from '../src/agent/simulated';
import type { AgentInput, AgentResult, CodeAgentInput } from '../src/agent/types';
import { simulatedReviewIds, simulatedPrRound } from '../src/github/simulated-pr';
import { checkMermaid } from '../src/pipeline/mermaid';
import { SimulatedRunner } from '../src/runner/simulated';
import { simulatedCheck } from '../src/runner/simulated-responder';
import type { StepResult } from '../src/temporal/activities';
import { prEventSignal } from '../src/temporal/signals';
import { taskWorkflow } from '../src/temporal/workflows';
import type { AnyStepInput } from './helpers/step-types';
import { DEFAULT_EPIC, defaultPipeline } from './helpers/defaults';

const block = (...lines: string[]) => `Do the task.\n\`\`\`sim\n${lines.join('\n')}\n\`\`\``;

type Role = 'spec' | 'code' | 'review' | 'qa' | 'plan' | 'triage';

interface Opts {
  round?: number;
  attempt?: number;
  previousOutcomes?: AgentInput['previousOutcomes'];
  spec?: string | null;
  instruction?: string | null;
  splitCheck?: boolean;
  prReview?: CodeAgentInput['prReview'];
}

const stepOf = (role: Role) => {
  const p = defaultPipeline('simulated');
  return role === 'review' || role === 'qa' ? p.checks.find((c) => c.role === role)! : p[role];
};

async function run(role: Role, body: string, opts: Opts = {}): Promise<AgentResult> {
  const runner = new SimulatedRunner('sim', 'local', 1);
  const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
  return new SimulatedAgent(0).run(
    {
      taskId: 1,
      runId: 'r',
      step: stepOf(role),
      round: opts.round ?? 0,
      attempt: opts.attempt ?? 1,
      previousOutcomes: opts.previousOutcomes ?? [],
      issue: { repo: 'a/b', number: 1, title: 'T', body, url: 'u', comments: [], readAt: '' },
      checkpoint: null,
      findings: [],
      spec: opts.spec ?? null,
      comments: [],
      problem: null,
      specBase: null,
      instruction: opts.instruction ?? null,
      check: null,
      prepare: null,
      ...(opts.splitCheck ? { splitCheck: true } : {}),
      ...(opts.prReview ? { prReview: opts.prReview } : {}),
    },
    { runner, workspace: ws, emit: () => undefined, signal: new AbortController().signal },
  );
}

const text = (r: AgentResult, path: string) => new TextDecoder().decode(r.outputs[path]);
const blocking = (r: AgentResult) => r.findings.filter((f) => f.severity === 'blocking');

describe('spec outcomes', () => {
  it('ok: a correct diagram and no questions', async () => {
    const r = await run('spec', block('spec: ok'));
    expect(r.outcome).toBe('succeeded');
    expect(await checkMermaid(text(r, 'out/spec.md'))).toEqual([]);
    expect(JSON.parse(text(r, 'out/questions.json'))).toEqual([]);
  });

  it('questions: two questions', async () => {
    const r = await run('spec', block('spec: questions'));
    expect(r.outcome).toBe('succeeded');
    expect(JSON.parse(text(r, 'out/questions.json'))).toHaveLength(2);
  });

  it('mermaid: the checker finds an error', async () => {
    const r = await run('spec', block('spec: mermaid'));
    expect(r.outcome).toBe('succeeded');
    expect((await checkMermaid(text(r, 'out/spec.md'))).length).toBeGreaterThan(0);
  });

  it('fail: the run fails', async () => {
    expect((await run('spec', block('spec: fail'))).outcome).toBe('failed');
  });
});

describe('code outcomes', () => {
  it('ok succeeds and fail fails', async () => {
    expect((await run('code', block('code: ok'))).outcome).toBe('succeeded');
    expect((await run('code', block('code: fail'))).outcome).toBe('failed');
  });

  it('blocked gives a problem report, until the spec has R5 or an instruction is given', async () => {
    const body = block('code: blocked');
    const r = await run('code', body);
    expect(r.outcome).toBe('blocked');
    expect(r.problem).toContain('R5');
    expect((await run('code', body, { spec: 'The spec.\n**R5** The error has a position.' })).outcome).toBe(
      'succeeded',
    );
    expect((await run('code', body, { instruction: 'Go on.' })).outcome).toBe('succeeded');
  });
});

describe.each(['review', 'qa'] as const)('%s outcomes', (role) => {
  it.each(['approve', 'ok'])('%s gives no blocking finding', async (o) => {
    const r = await run(role, block(`${role}: ${o}`));
    expect(r.outcome).toBe('succeeded');
    expect(blocking(r)).toEqual([]);
  });

  it('changes gives one blocking finding with the source of the role', async () => {
    const r = await run(role, block(`${role}: changes`));
    expect(blocking(r).map((f) => f.source)).toEqual([role]);
  });
});

describe('check outcomes', () => {
  it('ok gives exit code 0 and fail gives exit code 1', () => {
    expect(simulatedCheck(block('check: ok'), 0).exitCode).toBe(0);
    expect(simulatedCheck(block('check: fail'), 0).exitCode).toBe(1);
  });

  it('[fail, ok] fails in round 0 and passes in round 1', () => {
    const body = block('check: [fail, ok]');
    expect([0, 1, 2].map((round) => simulatedCheck(body, round).exitCode)).toEqual([1, 0, 0]);
  });
});

describe('plan outcomes', () => {
  it.each([
    ['task', true, 1],
    ['epic', true, 3],
    ['bigplan', true, 5],
    ['epic', false, 3],
  ] as const)('%s with splitCheck %s gives %i stories', async (o, splitCheck, n) => {
    const r = await run('plan', block(`plan: ${o}`), { splitCheck });
    expect(r.plan?.stories).toHaveLength(n);
  });
});

describe('plan questions', () => {
  it('questions gives 3 stories and two questions, then epic gives none', async () => {
    const first = await run('plan', block('plan: [questions, epic]'));
    expect(first.plan?.stories).toHaveLength(3);
    expect(JSON.parse(text(first, 'out/questions.json'))).toHaveLength(2);
    const second = await run('plan', block('plan: [questions, epic]'), { attempt: 2 });
    expect(JSON.parse(text(second, 'out/questions.json'))).toEqual([]);
  });

  it('the other plan outcomes write an empty list', async () => {
    const r = await run('plan', block('plan: epic'));
    expect(JSON.parse(text(r, 'out/questions.json'))).toEqual([]);
  });
});

describe('pr outcomes', () => {
  it('none gives no review', () => {
    expect(simulatedReviewIds(block('pr: none'), null)).toEqual([]);
  });

  it.each([
    ['prreview', 'code'],
    ['prspec', 'spec'],
    ['prreply', 'reply'],
  ] as const)('%s gives one review and the route %s', async (o, route) => {
    const body = block(`pr: ${o}`);
    expect(simulatedReviewIds(body, null)).toHaveLength(1);
    expect(simulatedReviewIds(body, 5)).toEqual([]);

    const round = simulatedPrRound(body);
    const prReview = {
      reviews: round.reviews.map((r) => ({ ...r, kind: null, kindReason: null, reply: null })),
      comments: round.comments.map((c) => ({ ...c, reply: null, repliedAt: null, kind: null, kindReason: null })),
    } as unknown as CodeAgentInput['prReview'];
    const r = await run('triage', body, { prReview });
    expect(r.outcome).toBe('succeeded');
    const kinds: TriageKind[] = [...r.triage!.reviews, ...r.triage!.threads].map((x) => x.kind);
    expect(prRoute(kinds, null)).toBe(route);
  });
});

describe('the index of a list', () => {
  it('spec and code use the attempt: the second item at attempt 2, the last item past the end', async () => {
    for (const role of ['spec', 'code'] as const) {
      const body = block(`${role}: [fail, ok]`);
      expect((await run(role, body, { attempt: 1 })).outcome).toBe('failed');
      expect((await run(role, body, { attempt: 2 })).outcome).toBe('succeeded');
      expect((await run(role, body, { attempt: 7 })).outcome).toBe('succeeded');
      const loop = block(`${role}: [ok, fail]`);
      expect((await run(role, loop, { attempt: 9 })).outcome).toBe('failed');
    }
  });

  it('review and qa use the round: the second item at round 1, the last item past the end', async () => {
    for (const role of ['review', 'qa'] as const) {
      const body = block(`${role}: [changes, approve]`);
      expect(blocking(await run(role, body, { round: 0 }))).toHaveLength(1);
      expect(blocking(await run(role, body, { round: 1 }))).toHaveLength(0);
      expect(blocking(await run(role, body, { round: 6 }))).toHaveLength(0);
      const loop = block(`${role}: [approve, changes]`);
      expect(blocking(await run(role, loop, { round: 6 }))).toHaveLength(1);
    }
  });
});

describe('the task workflow with a sim block', () => {
  let env: TestWorkflowEnvironment;

  beforeAll(async () => {
    installTestRuntime();
    env = await TestWorkflowEnvironment.createTimeSkipping();
  }, 120_000);

  afterAll(async () => {
    await env?.teardown();
  });

  interface TaskOpts {
    until?: 'pr_ready' | 'failed';
    override?: (input: AnyStepInput, calls: number) => StepResult | null;
  }

  async function runTask(body: string, opts: TaskOpts = {}) {
    const pipeline = {
      ...defaultPipeline('simulated'),
      specApproval: 'auto' as const,
      baselineCheck: false,
      epic: { ...DEFAULT_EPIC, autoSplit: false },
    };
    const calls: { step: string; round: number }[] = [];
    const earlier: Record<string, AgentInput['previousOutcomes']> = {};
    const states: string[] = [];
    const errors: string[] = [];
    const added: string[][] = [];
    const stepCalls: Record<string, number> = {};
    const prs: { draft: boolean }[] = [];
    let specVersion = 0;
    const taskQueue = `sim-${Math.random().toString(36).slice(2)}`;
    const agent = new SimulatedAgent(0);

    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url)),
      activities: {
        async recordState(s: { state: string; error?: string }) {
          states.push(s.state);
          if (s.error) errors.push(s.error);
        },
        async addTaskWithRepos(i: { repos: string[] }) {
          added.push(i.repos);
        },
        async loadPipeline() {
          return { ok: true, pipeline };
        },
        async refreshScripts() {
          return { ok: true, changed: false };
        },
        async commitSpec() {
          return { path: 'docs/specs/1-t.md', sha: 'abc' };
        },
        async acceptRecommended() {
          return { accepted: true };
        },
        async recordDecision() {},
        async hasNoPrChecks() {
          return true;
        },
        async syncTaskBranch() {
          return { result: 'up_to_date', note: 'The base branch has no new commits.', check: null, repos: [] };
        },
        async openPullRequest(i: { draft: boolean }) {
          prs.push({ draft: i.draft });
          return { note: i.draft ? 'draft' : 'pr' };
        },
        async startPrRound() {
          return { reviewers: [], comments: 0, override: null };
        },
        async answerPrRound() {
          return { note: 'replies' };
        },
        async runAgentStep(input: AnyStepInput): Promise<StepResult> {
          calls.push({ step: input.step.name, round: input.round });
          stepCalls[input.step.name] = (stepCalls[input.step.name] ?? 0) + 1;
          const overridden = opts.override?.(input, stepCalls[input.step.name] ?? 0);
          if (overridden) return overridden;
          const prev = earlier[input.step.name] ?? [];
          earlier[input.step.name] = prev;
          const runner = new SimulatedRunner('sim', 'local', 1);
          const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
          const r = await agent.run(
            {
              taskId: 1,
              runId: 'r',
              step: input.step,
              round: input.round,
              attempt: prev.length + 1,
              previousOutcomes: [...prev],
              issue: { repo: 'a/b', number: 1, title: 'T', body, url: 'u', comments: [], readAt: '' },
              checkpoint: null,
              findings: input.findings,
              spec: null,
              comments: [],
              problem: null,
              specBase: null,
              instruction: null,
              check: null,
              prepare: null,
            },
            { runner, workspace: ws, emit: () => undefined, signal: new AbortController().signal },
          );
          if (r.outcome !== 'blocked') prev.push(r.outcome === 'needs_repos' ? 'failed' : r.outcome);
          return {
            step: input.step.name,
            outcome: r.outcome,
            summary: r.summary,
            findings: r.findings,
            ...(r.outcome === 'needs_repos' ? { neededRepos: ['lib'] } : {}),
            ...(input.step.role === 'spec' && r.outcome === 'succeeded'
              ? { specVersion: ++specVersion, mermaidErrors: 0 }
              : {}),
          };
        },
      },
    });

    const result = await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(taskWorkflow, {
        taskQueue,
        workflowId: `wf-${taskQueue}`,
        args: [{ taskId: 1 }],
      });
      const until = opts.until ?? 'pr_ready';
      for (let i = 0; i < 400 && states.at(-1) !== until; i++) await new Promise((r) => setTimeout(r, 25));
      if (until === 'failed') {
        await handle.terminate();
        return null;
      }
      await handle.signal(prEventSignal, { kind: 'merged' });
      return handle.result();
    });
    return { result, calls, states, prs, pipeline, errors, added };
  }

  const rounds = (calls: { step: string; round: number }[], step: string) =>
    calls.filter((c) => c.step === step).map((c) => c.round);

  it('review: [changes, changes, approve] gives two fix rounds and a normal PR', async () => {
    const { result, calls, states, prs } = await runTask(block('review: [changes, changes, approve]'));
    expect(rounds(calls, 'code')).toEqual([0, 1, 2]);
    expect(rounds(calls, 'review')).toEqual([0, 1, 2]);
    expect(prs).toEqual([{ draft: false }]);
    expect(result).toMatchObject({ draft: false, rounds: 2, merged: true });
    expect(states.at(-1)).toBe('merged');
  });

  it('review: [changes] gives a draft PR after maxFixRounds fix rounds', async () => {
    const { result, calls, prs, pipeline } = await runTask(block('review: [changes]'));
    const max = pipeline.maxFixRounds;
    expect(rounds(calls, 'code')).toEqual(Array.from({ length: max + 1 }, (_, i) => i));
    expect(prs).toEqual([{ draft: true }]);
    expect(result).toMatchObject({ draft: true, rounds: max });
  });

  const asking = (step: string, repos = ['lib']): StepResult => ({
    step,
    outcome: 'needs_repos',
    summary: 'Needs repositories.',
    findings: [],
    neededRepos: repos,
  });
  const failing = (step: string): StepResult => ({
    step,
    outcome: 'failed',
    summary: 'The QA run failed.',
    error: 'QA broke.',
    findings: [],
  });

  it('needs_repos: the code step runs again in the same round and the task goes on', async () => {
    const { calls, states, added, result } = await runTask(block('code: [needs_repos, ok]'));
    expect(rounds(calls, 'code')).toEqual([0, 0]);
    expect(rounds(calls, 'review')).toEqual([0]);
    expect(added).toEqual([['lib']]);
    expect(states).not.toContain('failed');
    expect(result).toMatchObject({ rounds: 0, merged: true });
  });

  it('needs_repos: a second request of the same pass fails the task', async () => {
    const { errors, calls, added } = await runTask(block('code: [needs_repos, needs_repos]'), { until: 'failed' });
    expect(rounds(calls, 'code')).toEqual([0, 0]);
    expect(added).toEqual([['lib']]);
    expect(errors.at(-1)).toBe(
      'code: the agent asked again for repositories (lib) after a restart. Only one restart is permitted for each run.',
    );
  });

  it('needs_repos: review asks and QA succeeds: only review runs again', async () => {
    const { calls, added } = await runTask(block('code: ok'), {
      override: (input, n) => {
        if (input.step.role === 'review' && n === 1) return asking(input.step.name);
        return null;
      },
    });
    expect(calls.filter((c) => c.step === 'review')).toHaveLength(2);
    expect(calls.filter((c) => c.step === 'qa')).toHaveLength(1);
    expect(added).toEqual([['lib']]);
  });

  it('needs_repos: review asks and QA fails: the phase fails and the repositories are added', async () => {
    const { calls, added, errors } = await runTask(block('code: ok'), {
      until: 'failed',
      override: (input) => {
        if (input.step.role === 'review') return asking(input.step.name);
        if (input.step.role === 'qa') return failing(input.step.name);
        return null;
      },
    });
    expect(calls.filter((c) => c.step === 'review')).toHaveLength(1);
    expect(added).toEqual([['lib']]);
    expect(errors.at(-1)).toContain('QA broke.');
  });
});
