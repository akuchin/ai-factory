import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Context } from '@temporalio/activity';
import {
  type Emit,
  type OnboardingCommand,
  type OnboardingReport,
  type Usage,
  resolvePipeline,
  ZERO_USAGE,
} from '@ai-factory/shared';
import { type AgentInput, type AgentResult, agentTraits, type OnboardingInput } from '../agent/types';
import { commitBootstrapFiles, openBootstrapPr } from '../bootstrap/bootstrap';
import { onboardingPrBody } from '../bootstrap/pr-body';
import { readProposal } from '../bootstrap/proposal';
import { type Config, permittedAgents, pipelineLayers } from '../config';
import { EMPTY_WORK, type OnboardingWork } from '../db/onboarding';
import { RunEventLog } from '../events/log';
import { PIPELINE_PATH, repoMcpServers, tryBuildPipeline } from '../pipeline/load';
import { grantedSecrets } from '../secrets';
import { errorMessage, log } from '../util';
import { type Deps, repoOf } from './deps';
import { checkoutRepository, failEnvironmentCheck, runEnvironmentCheck, startedReport } from './environment-check';
import { decideAbort, startControl } from './run-control';
import { withSlot } from './run-slot';
import { lockedToolsSpec } from './tool-locks';
import { workspaceSpec } from './workspace-spec';

export interface OnboardingLimits {
  model: Config['onboarding']['model'];
  maxSeconds: number;
  maxCostUsd: number;
}

export type AgentRoundResult = { kind: 'valid' } | { kind: 'invalid' } | { kind: 'stop'; reason: string };
export type CommitResult = { ok: true; sha: string } | { ok: false; reason: string };
export type SmokeResult = { kind: 'passed' } | { kind: 'failed' } | { kind: 'stop'; reason: string };

const LOCAL_BRANCH = 'ai-factory/onboarding';
const SHELL_TOOL = /^(bash|shell)$/i;
const MAX_COMMANDS = 200;
const EXISTS = `${PIPELINE_PATH} already exists on the default branch.`;

export function startedOnboarding(repo: string, maxRounds: number): OnboardingReport {
  return {
    repo,
    state: 'running',
    phase: 'agent',
    round: 1,
    maxRounds,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    rounds: [],
    problems: [],
    decisions: [],
    commands: [],
    usage: { ...ZERO_USAGE },
    pr: null,
    error: null,
  };
}

async function load(deps: Deps, repo: string): Promise<{ report: OnboardingReport; work: OnboardingWork }> {
  const row = await deps.store.getOnboarding(repo);
  if (!row) throw new Error(`The repository ${repo} has no onboarding run.`);
  return row;
}

function feedbackOf({ errors, smoke }: OnboardingWork): OnboardingInput['feedback'] {
  if (errors.length) return { errors };
  return smoke ? { smoke } : null;
}

function buildOptions(deps: Deps, name: string) {
  const { config, agents } = deps;
  const repo = repoOf(config, name);
  return {
    layers: pipelineLayers(config, repo),
    limits: repo.pipelineLimits,
    agents: Object.keys(agents),
    permittedAgents: permittedAgents(config, repo, Object.keys(agents)),
    grantedSecrets: grantedSecrets(config, repo),
    mcpServers: repoMcpServers(config.mcpServers, repo.mcp),
  };
}

const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  costUsd: a.costUsd + b.costUsd,
});

export async function runOnboardingAgent(
  deps: Deps,
  input: { repo: string; round: number; limits: OnboardingLimits },
  ctx: Context,
): Promise<AgentRoundResult> {
  const { config, redactor, store } = deps;
  const { report, work } = await load(deps, input.repo);
  report.phase = 'agent';
  report.round = input.round;
  await store.saveOnboarding(input.repo, report);

  const repo = repoOf(config, input.repo);
  const reader = await deps.codeHost.defaultBranchReader(repo);
  const stop = async (reason: string): Promise<AgentRoundResult> => {
    const safe = redactor.redact(reason);
    report.rounds.push({ round: input.round, result: 'error', sha: null, steps: [], errors: [safe] });
    await store.saveOnboarding(input.repo, report);
    return { kind: 'stop', reason: safe };
  };
  const built = await tryBuildPipeline(null, {
    ...buildOptions(deps, input.repo),
    readFile: reader.read,
    source: 'default',
  });
  if (!built.ok) return stop(built.error);
  const code = resolvePipeline(built.pipeline).code;
  const agent = deps.agents[code.agent];
  if (!agent) return stop(`The agent "${code.agent}" does not exist.`);

  const runId = `onboarding-${randomUUID()}`;
  const events = new RunEventLog(join(config.dataDir, 'onboarding', `${runId}.jsonl`), 0, runId, redactor);
  const control = startControl(ctx, input.limits, events, runId);
  const commands = new Map<string, OnboardingCommand>();
  const emit: Emit = (source, body) => {
    control.emit(source, body);
    if (body.type === 'tool.call' && SHELL_TOOL.test(body.name))
      commands.set(body.callId, { command: redactor.redact(body.input), ok: null });
    if (body.type === 'tool.result') {
      const called = commands.get(body.callId);
      if (called) called.ok = body.ok;
    }
  };

  let result: AgentResult | null = null;
  let thrown: unknown = null;
  try {
    const repository = await checkoutRepository(deps, repo, 'default');
    const agentInput: AgentInput = {
      taskId: 0,
      runId,
      step: {
        name: 'onboarding',
        role: 'onboarding',
        agent: code.agent,
        model: input.limits.model,
        state: 'coding',
        maxSeconds: input.limits.maxSeconds,
        maxCostUsd: input.limits.maxCostUsd,
      },
      round: input.round - 1,
      attempt: 1,
      previousOutcomes: [],
      issue: {
        repo: input.repo,
        number: 0,
        title: 'Onboarding',
        body: '',
        url: `https://github.com/${input.repo}`,
        comments: [],
        readAt: report.startedAt,
      },
      checkpoint: null,
      findings: [],
      spec: null,
      check: null,
      prepare: null,
      repository: {
        ...repository,
        branch: LOCAL_BRANCH,
        branchTip: null,
        gitAuthor: repo.gitAuthor ?? config.gitAuthor,
      },
      onboarding: {
        proposal: work.proposal,
        feedback: feedbackOf(work),
      },
    };
    result = await withSlot(
      deps,
      {
        labels: repo.runsOn,
        requiredType: agentTraits(agent).requiredRunnerType,
        signal: control.signal,
        heartbeat: () => ctx.heartbeat({ runId, line: control.line() }),
        onWaiting: () => undefined,
      },
      async (runner) => {
        const spec = await lockedToolsSpec(
          store,
          runner,
          workspaceSpec(config, repo, agent, 0, runId),
          'factory (onboarding)',
          `${config.publicUrl}/settings/tools`,
          control.signal,
        );
        const workspace = await runner.start(spec, emit, control.signal);
        try {
          return await agent.run(agentInput, { runner, workspace, emit, signal: control.signal });
        } finally {
          await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
        }
      },
    );
  } catch (err) {
    thrown = err;
  } finally {
    control.dispose();
  }

  const decision = decideAbort(control.reason(), thrown, result, input.limits);
  if (decision.kind === 'shutdown' || decision.kind === 'cancel')
    throw new Error('The factory stopped during the run.');
  report.usage = addUsage(report.usage, result?.usage ?? control.usage());
  report.commands = [...report.commands, ...commands.values()].slice(0, MAX_COMMANDS);
  if (decision.kind !== 'continue') return stop(decision.error);
  const done = decision.result;
  if (done.outcome !== 'succeeded') return stop(done.error ?? done.summary);

  const proposal = await readProposal(done.outputs, {
    redact: (text) => redactor.redact(text),
    build: (text, readProposed) =>
      tryBuildPipeline(text, {
        ...buildOptions(deps, input.repo),
        readFile: async (path) => readProposed(path) ?? (await reader.read(path)),
        source: PIPELINE_PATH,
      }),
  });
  report.problems = proposal.problems;
  report.decisions = proposal.decisions;
  const valid = proposal.errors.length === 0;
  if (!valid)
    report.rounds.push({ round: input.round, result: 'invalid', sha: null, steps: [], errors: proposal.errors });
  await store.saveOnboarding(input.repo, report, {
    proposal: { files: proposal.files, report: proposal.report },
    errors: proposal.errors,
    smoke: null,
  });
  return { kind: valid ? 'valid' : 'invalid' };
}

export async function commitOnboardingFiles(deps: Deps, input: { repo: string }): Promise<CommitResult> {
  const { report, work } = await load(deps, input.repo);
  if (!work.proposal) throw new Error('The onboarding run has no files.');
  report.phase = 'commit';
  await deps.store.saveOnboarding(input.repo, report);
  const repo = repoOf(deps.config, input.repo);
  const base = await deps.codeHost.defaultBranchReader(repo);
  if ((await base.read(PIPELINE_PATH)) !== null) return { ok: false, reason: EXISTS };
  const files = Object.entries(work.proposal.files).map(([name, content]) => ({
    path: `.ai-factory/${name}`,
    content,
    executable: name.endsWith('.sh'),
  }));
  const author = repo.gitAuthor ?? deps.config.gitAuthor;
  return { ok: true, sha: await commitBootstrapFiles(deps.codeHost, repo, { sha: base.sha, author, files }) };
}

export async function runOnboardingSmoke(
  deps: Deps,
  input: { repo: string; round: number; sha: string },
  io: { signal: AbortSignal; heartbeat: () => void },
): Promise<SmokeResult> {
  const { store } = deps;
  const { report, work } = await load(deps, input.repo);
  const round: OnboardingReport['rounds'][number] = {
    round: input.round,
    result: 'error',
    sha: input.sha,
    steps: [],
    errors: [],
  };
  report.phase = 'smoke';
  report.rounds.push(round);
  await store.saveOnboarding(input.repo, report);
  const started = startedReport(input.repo, 'bootstrap', new Date().toISOString());
  if (!(await store.startEnvironmentCheck(input.repo, started))) {
    const reason = 'An environment check of this repository is running.';
    round.errors = [reason];
    await store.saveOnboarding(input.repo, report);
    return { kind: 'stop', reason };
  }
  const check = await runEnvironmentCheck(deps, { repo: input.repo, branch: 'bootstrap' }, io);
  if (io.signal.aborted) throw new Error('The factory stopped during the smoke run.');

  let result: SmokeResult;
  if (check.state === 'error') result = { kind: 'stop', reason: check.error ?? 'The smoke run had an error.' };
  else if (check.sha !== input.sha)
    result = { kind: 'stop', reason: 'The bootstrap branch changed during the smoke run.' };
  else if (check.state === 'passed' && check.steps.some((s) => s.id === 'check' && s.status === 'ok'))
    result = { kind: 'passed' };
  else result = { kind: 'failed' };

  round.result = result.kind === 'stop' ? 'error' : result.kind;
  round.steps = check.steps;
  round.errors = result.kind === 'stop' ? [result.reason] : [];
  await store.saveOnboarding(input.repo, report, { ...work, errors: [], smoke: check });
  return result;
}

export async function openOnboardingPullRequest(
  deps: Deps,
  input: { repo: string; passed: boolean; reason: string | null; abort: boolean },
): Promise<void> {
  const { store, redactor } = deps;
  const { report } = await load(deps, input.repo);
  if (input.abort || !report.rounds.some((r) => r.sha !== null)) {
    await finish(deps, report, 'error', input.reason ?? 'The run made no files.');
    return;
  }
  report.phase = 'pr';
  await store.saveOnboarding(input.repo, report);
  const repo = repoOf(deps.config, input.repo);
  const base = await deps.codeHost.defaultBranchReader(repo);
  const reason = input.passed ? null : (input.reason ?? 'No round passed.');
  const body = onboardingPrBody(report, reason, (text) => redactor.redact(text));
  const draft = !input.passed;
  const pr = await openBootstrapPr(deps.codeHost, repo, { base: base.branch, body, draft });
  report.pr = { ...pr, draft };
  await finish(deps, report, input.passed ? 'passed' : 'unresolved', reason);
}

async function finish(
  deps: Pick<Deps, 'store' | 'redactor'>,
  report: OnboardingReport,
  state: OnboardingReport['state'],
  error: string | null,
): Promise<void> {
  const safe = error === null ? null : deps.redactor.redact(error);
  const done = { ...report, state, error: safe, finishedAt: new Date().toISOString() };
  await deps.store.saveOnboarding(report.repo, done, EMPTY_WORK);
}

export async function failOnboarding(
  deps: Pick<Deps, 'store' | 'redactor'>,
  input: { repo: string; error: string },
): Promise<void> {
  const row = await deps.store.getOnboarding(input.repo);
  if (row?.report.state !== 'running') return;
  if (row.report.phase === 'smoke') await failEnvironmentCheck(deps, input);
  await finish(deps, row.report, 'error', input.error);
}
