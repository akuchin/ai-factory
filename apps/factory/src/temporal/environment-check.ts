import { randomUUID } from 'node:crypto';
import {
  type Emit,
  type EnvironmentCheckReport,
  type EnvironmentCheckStep,
  type EnvironmentCheckStepId,
  type Finding,
  type Pipeline,
  resolvePipeline,
  scriptRef,
  shortSha,
} from '@ai-factory/shared';
import { environmentInputBundle, installSecretsCommand, removeSecretsCommand } from '../agent/inputs';
import type { Agent, AgentContext, RepositoryInput } from '../agent/types';
import { copyInputs, copySecrets, runPrepareScript, scriptEnv, type ScriptRun, workspaceEnv } from '../agent/workspace';
import type { RepoConfig } from '../config';
import { BOOTSTRAP_BRANCH } from '../domain/branches';
import { originRef } from '../git/mirror';
import { PIPELINE_PATH } from '../pipeline/load';
import { buildRepoPipeline } from '../pipeline/repo-pipeline';
import { execWithTimeout } from '../runner/exec-with-timeout';
import { lockedToolsSpec } from '../runner/locked-tools';
import { NO_SECRETS, type StepSecrets } from '../secrets';
import { errorMessage, log } from '../util';
import { loadSecrets } from './agent-input';
import { runCheckDetailed } from './check';
import { type Deps, repoOf } from './deps';
import { withSlot } from './run-slot';
import { workspaceSpec } from './workspace-spec';

export type EnvironmentCheckBranch = 'default' | 'bootstrap';

export interface EnvironmentCheckIo {
  signal: AbortSignal;
  heartbeat: () => void;
}

const TAIL_LINES = 50;
const MAX_NOT_FOUND = 20;
const SETUP_SECONDS = 900;
const SECRETS_SECONDS = 60;
const SANDBOX_BRANCH = 'ai-factory/environment-check';
const NOT_FOUND = /command not found|: not found$/;

const stepTail = (lines: string[]) => lines.slice(-TAIL_LINES);

const secondsSince = (t: number) => Math.round((Date.now() - t) / 1000);

export function startedReport(repo: string, branch: EnvironmentCheckBranch, startedAt: string): EnvironmentCheckReport {
  return {
    repo,
    branch,
    sha: null,
    state: 'running',
    startedAt,
    finishedAt: null,
    runner: null,
    image: null,
    secrets: false,
    steps: [],
    notFound: [],
    error: null,
  };
}

type Redact = (text: string) => string;

const redactFindings = (findings: Finding[], redact: Redact): Finding[] =>
  findings.map((f) => ({
    ...f,
    title: redact(f.title),
    ...(f.detail === undefined ? {} : { detail: redact(f.detail) }),
  }));

function redactReport(report: EnvironmentCheckReport, redact: Redact): EnvironmentCheckReport {
  return {
    ...report,
    steps: report.steps.map((s) => ({
      ...s,
      detail: redact(s.detail),
      tail: s.tail.map(redact),
      findings: redactFindings(s.findings, redact),
    })),
    notFound: report.notFound.map(redact),
    error: report.error === null ? null : redact(report.error),
  };
}

const STEP_ORDER: EnvironmentCheckStepId[] = ['runner', 'workspace', 'repository', 'prepare', 'check'];

class Steps {
  readonly list: EnvironmentCheckStep[] = [];
  failed = false;

  add(id: EnvironmentCheckStepId, status: EnvironmentCheckStep['status'], o: Partial<EnvironmentCheckStep> = {}) {
    if (status === 'fail') this.failed = true;
    this.list.push({ id, status, exitCode: null, seconds: 0, detail: '', tail: [], findings: [], ...o });
  }

  async attempt<T>(id: EnvironmentCheckStepId, run: (started: number) => Promise<T>): Promise<T | null> {
    const started = Date.now();
    try {
      return await run(started);
    } catch (err) {
      this.add(id, 'fail', { seconds: secondsSince(started), detail: errorMessage(err) });
      return null;
    }
  }

  skipRest(): void {
    for (const id of STEP_ORDER.filter((i) => !this.list.some((s) => s.id === i))) {
      this.add(id, 'skipped', { detail: 'An earlier step failed.' });
    }
  }
}

interface CheckedRepository {
  deps: Deps;
  report: EnvironmentCheckReport;
  steps: Steps;
  repo: RepoConfig;
  agent: Agent;
  repository: RepositoryInput;
  pipeline: Pipeline;
  secrets: StepSecrets;
}

type StepScope = CheckedRepository & { ctx: AgentContext };

export async function checkoutRepository(
  { mirror, config }: Deps,
  repo: RepoConfig,
  branch: EnvironmentCheckBranch,
): Promise<RepositoryInput> {
  const main = await mirror.fetch({ repo: repo.repo, auth: repo.auth });
  let defaultBranch = main.defaultBranch;
  let baseSha = main.baseSha;
  if (branch === 'bootstrap') {
    const sha = await mirror.fetchBranch({ repo: repo.repo, auth: repo.auth }, BOOTSTRAP_BRANCH);
    if (!sha) throw new Error(`The branch ${BOOTSTRAP_BRANCH} does not exist.`);
    defaultBranch = BOOTSTRAP_BRANCH;
    baseSha = sha;
  }
  const bundle = await mirror.bundle(repo.repo, [originRef(defaultBranch)]);
  const withs: RepositoryInput['with'] = [];
  for (const w of repo.with) {
    const m = await mirror.fetch({ repo: w.repo, auth: w.auth });
    withs.push({
      repo: w.repo,
      path: w.path,
      bundle: await mirror.bundle(w.repo, [originRef(m.defaultBranch)]),
      defaultBranch: m.defaultBranch,
      baseSha: m.baseSha,
      branchTip: null,
    });
  }
  const gitAuthor = repo.gitAuthor ?? config.gitAuthor;
  return { defaultBranch, baseSha, bundle, branch: SANDBOX_BRANCH, branchTip: null, gitAuthor, with: withs };
}

export async function runEnvironmentCheck(
  deps: Deps,
  input: { repo: string; branch: EnvironmentCheckBranch },
  io: EnvironmentCheckIo,
): Promise<EnvironmentCheckReport> {
  const { store, redactor } = deps;
  const startedAt =
    (await store.environmentChecks.getEnvironmentCheck(input.repo))?.startedAt ?? new Date().toISOString();
  const report = startedReport(input.repo, input.branch, startedAt);
  const lines: string[] = [];
  const emit: Emit = (source, body) => {
    if (source === 'runner' && body.type === 'log' && !body.text.startsWith('[image] '))
      lines.push(body.text.replace(/^\[[a-z-]+\] /, ''));
  };
  try {
    await execute(deps, report, emit, io);
  } catch (err) {
    report.state = 'error';
    report.error = errorMessage(err);
    log('environment', `${input.repo}: ${report.error}`);
  }
  report.notFound = [...new Set(lines.filter((l) => NOT_FOUND.test(l)))].slice(0, MAX_NOT_FOUND);
  report.finishedAt = new Date().toISOString();
  const saved = redactReport(report, (t) => redactor.redact(t));
  await store.environmentChecks.finishEnvironmentCheck(input.repo, saved);
  return saved;
}

async function loadPipeline(
  { config, codeHost, agents }: Deps,
  repo: RepoConfig,
  branch: EnvironmentCheckBranch,
): Promise<Pipeline> {
  const reader =
    branch === 'bootstrap'
      ? await codeHost.branchReader(repo, BOOTSTRAP_BRANCH)
      : await codeHost.defaultBranchReader(repo);
  const built = await buildRepoPipeline(config, repo, Object.keys(agents), {
    text: await reader.read(PIPELINE_PATH),
    read: reader.read,
    sha: reader.sha,
  });
  if (!built.ok) throw new Error(built.error);
  return built.pipeline;
}

async function execute(deps: Deps, report: EnvironmentCheckReport, emit: Emit, io: EnvironmentCheckIo): Promise<void> {
  const repo = repoOf(deps.config, report.repo);
  const pipeline = await loadPipeline(deps, repo, report.branch);
  const step = resolvePipeline(pipeline).code;
  const agent = deps.agents[step.agent];
  if (!agent) throw new Error(`The agent "${step.agent}" does not exist.`);

  const repository = await checkoutRepository(deps, repo, report.branch);
  report.sha = repository.baseSha;
  const secrets = report.branch === 'default' ? loadSecrets(deps, repo, step, agent, emit) : NO_SECRETS;
  report.secrets = secrets.files.length > 0 || Object.keys(secrets.env).length > 0;

  const steps = new Steps();
  const checked: CheckedRepository = { deps, report, steps, repo, agent, repository, pipeline, secrets };
  const waitStart = Date.now();
  const slot = {
    labels: repo.runsOn,
    requiredType: agent.requiredRunnerType,
    signal: io.signal,
    heartbeat: io.heartbeat,
    onWaiting: () => undefined,
  };
  try {
    await withSlot(deps, slot, async (runner) => {
      report.runner = runner.name;
      steps.add('runner', 'ok', { seconds: secondsSince(waitStart), detail: `Runner ${runner.name}.` });
      await inWorkspace(checked, { runner, emit, signal: io.signal });
    });
  } catch (err) {
    if (steps.list.some((s) => s.id === 'runner')) throw err;
    steps.add('runner', 'fail', { seconds: secondsSince(waitStart), detail: errorMessage(err) });
  }
  steps.skipRest();
  report.steps = STEP_ORDER.map((id) => steps.list.find((s) => s.id === id)).filter(
    (s): s is EnvironmentCheckStep => !!s,
  );
  report.state = steps.failed ? 'failed' : 'passed';
}

async function inWorkspace(checked: CheckedRepository, base: Omit<AgentContext, 'workspace'>): Promise<void> {
  const { deps, report, steps, repo, agent } = checked;
  const { runner, emit, signal } = base;
  const workspace = await steps.attempt('workspace', async (started) => {
    const spec = await lockedToolsSpec(
      deps.store,
      runner,
      workspaceSpec(deps.config, repo, agent, 0, `environment-check-${randomUUID()}`),
      'factory (environment check)',
      `${deps.config.publicUrl}/settings/tools`,
      signal,
    );
    report.image = spec.image;
    const workspace = await runner.start(spec, emit, signal);
    steps.add('workspace', 'ok', { seconds: secondsSince(started), detail: `Image ${spec.image}.` });
    return workspace;
  });
  if (!workspace) return;
  const scope = { ...checked, ctx: { ...base, workspace } };
  try {
    for (const run of [setupRepository, prepareProject, checkProject]) {
      await run(scope);
      if (steps.failed) return;
    }
  } finally {
    await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
  }
}

const scriptRun = ({ baseSha, branch, with: withs }: RepositoryInput): ScriptRun => ({
  baseSha,
  branch,
  round: 0,
  step: 'environment',
  withPaths: withs.map((w) => w.path),
});

const factoryEnv = ({ report, repository }: StepScope) => ({
  ...workspaceEnv(report.repo, repository),
  ...scriptEnv(scriptRun(repository)),
});

const run = (ctx: AgentContext, cmd: string[], prefix: string, maxSeconds: number, env: Record<string, string>) =>
  execWithTimeout(ctx.runner, ctx.workspace, cmd, {
    maxSeconds,
    signal: ctx.signal,
    emit: ctx.emit,
    prefix,
    tailLines: TAIL_LINES,
    skipBlankLines: true,
    env,
  });

async function setupRepository(scope: StepScope): Promise<void> {
  const { ctx, steps, repository, pipeline } = scope;
  await steps.attempt('repository', async () => {
    await copyInputs(ctx, environmentInputBundle(repository, pipeline.prepare));
    const setup = await run(ctx, ['sh', '/work/in/setup.sh'], 'setup', SETUP_SECONDS, factoryEnv(scope));
    const { exitCode, seconds } = setup;
    if (exitCode === 0) {
      steps.add('repository', 'ok', { exitCode, seconds, detail: `Checked out ${shortSha(repository.baseSha)}.` });
      return;
    }
    const why = setup.timedOut ? `Went above the limit of ${SETUP_SECONDS} s.` : `Exit code ${exitCode}.`;
    steps.add('repository', 'fail', {
      exitCode,
      seconds,
      detail: `The checkout failed. ${why}`,
      tail: stepTail(setup.tail),
    });
  });
}

async function prepareProject(scope: StepScope): Promise<void> {
  const { ctx, steps, pipeline, secrets } = scope;
  const { prepare } = pipeline;
  if (!prepare) {
    steps.add('prepare', 'skipped', { detail: 'The pipeline has no prepare script.' });
    return;
  }
  const paths = secrets.files.map((f) => f.path);
  await steps.attempt('prepare', async () => {
    if (paths.length) {
      await copySecrets(ctx, secrets.files);
      const installed = await run(ctx, installSecretsCommand(paths), 'secrets', SECRETS_SECONDS, {});
      if (installed.exitCode !== 0) throw new Error('Cannot put the secret files in the container.');
    }
    const r = await runPrepareScript(ctx, prepare, { ...secrets.env, ...factoryEnv(scope) });
    steps.add('prepare', r.failure ? 'fail' : 'ok', {
      exitCode: r.exitCode,
      seconds: r.seconds,
      detail: `${r.failure ?? `The prepare script ${scriptRef(prepare)}`}.`,
      ...(r.failure ? { tail: stepTail(r.tail) } : {}),
    });
  });
  if (paths.length) await run(ctx, removeSecretsCommand(paths), 'secrets', SECRETS_SECONDS, {}).catch(() => undefined);
}

async function checkProject({ deps, ctx, report, steps, repository, pipeline }: StepScope): Promise<void> {
  const { check } = pipeline;
  if (!check) {
    steps.add('check', 'skipped', { detail: 'The pipeline has no check.' });
    return;
  }
  await steps.attempt('check', async () => {
    const { signal, emit } = ctx;
    const options = { ...scriptRun(repository), signal, emit };
    const { passed, findings, run: r } = await runCheckDetailed(ctx.runner, ctx.workspace, check, options);
    const ref = scriptRef(check);
    steps.add('check', passed ? 'ok' : 'fail', {
      exitCode: r.timedOut ? null : r.exitCode,
      seconds: r.seconds,
      detail: passed ? `The check ${ref}.` : (findings[0]?.title ?? `The check ${ref} failed.`),
      ...(passed ? {} : { tail: stepTail(r.tail), findings: findings.slice(1) }),
    });
    if (report.branch !== 'default') return;
    const redact: Redact = (t) => deps.redactor.redact(t);
    await deps.store.environmentChecks.setBaselineCheck({
      repo: report.repo,
      baseSha: repository.baseSha,
      passed,
      findings: redactFindings(findings, redact),
      logTail: stepTail(r.tail).map(redact),
      seconds: r.seconds,
      checkedAt: new Date(),
    });
  });
}

export async function failEnvironmentCheck(
  deps: Pick<Deps, 'store' | 'redactor'>,
  input: { repo: string; error: string },
): Promise<void> {
  const current = await deps.store.environmentChecks.getEnvironmentCheck(input.repo);
  if (current?.state !== 'running') return;
  const failed: EnvironmentCheckReport = {
    ...current,
    state: 'error',
    error: deps.redactor.redact(input.error),
    finishedAt: new Date().toISOString(),
  };
  await deps.store.environmentChecks.finishEnvironmentCheck(input.repo, failed);
}
