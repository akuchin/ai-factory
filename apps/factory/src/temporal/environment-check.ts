import { randomUUID } from 'node:crypto';
import {
  type Emit,
  type EnvironmentCheckReport,
  type EnvironmentCheckStep,
  type EnvironmentCheckStepId,
  resolvePipeline,
  scriptRef,
  shortSha,
} from '@ai-factory/shared';
import { agentTraits, type RepositoryInput } from '../agent/types';
import {
  EXECUTABLE_INPUTS,
  environmentInputBundle,
  installSecretsCommand,
  removeSecretsCommand,
} from '../agent/inputs';
import { permittedAgents, pipelineLayers } from '../config';
import { BOOTSTRAP_BRANCH } from '../domain/branches';
import { originRef } from '../git/mirror';
import { PIPELINE_PATH, repoMcpServers, tryBuildPipeline } from '../pipeline/load';
import { execWithTimeout } from '../runner/exec-with-timeout';
import type { Runner, Workspace } from '../runner/types';
import { NO_SECRETS, grantedSecrets } from '../secrets';
import { errorMessage, log } from '../util';
import { runCheckDetailed } from './check';
import { type Deps, repoOf } from './deps';
import { loadSecrets } from './agent-input';
import { withSlot } from './run-slot';
import { lockedToolsSpec } from './tool-locks';
import { workspaceSpec } from './workspace-spec';

export type EnvironmentCheckBranch = 'default' | 'bootstrap';

export interface EnvironmentCheckIo {
  signal: AbortSignal;
  heartbeat: () => void;
}

const TAIL_LINES = 50;
const MAX_NOT_FOUND = 20;
const SETUP_SECONDS = 900;
const SANDBOX_BRANCH = 'ai-factory/environment-check';
const NOT_FOUND = /command not found|: not found$/;

const stepTail = (lines: string[]) => lines.slice(-TAIL_LINES);

function emptyReport(repo: string, branch: EnvironmentCheckBranch, startedAt: string): EnvironmentCheckReport {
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

export function redactReport(report: EnvironmentCheckReport, redact: (text: string) => string): EnvironmentCheckReport {
  return {
    ...report,
    steps: report.steps.map((s) => ({
      ...s,
      detail: redact(s.detail),
      tail: s.tail.map(redact),
      findings: s.findings.map((f) => ({
        ...f,
        title: redact(f.title),
        ...(f.detail === undefined ? {} : { detail: redact(f.detail) }),
      })),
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

  skipRest(): void {
    for (const id of STEP_ORDER.filter((i) => !this.list.some((s) => s.id === i))) {
      this.add(id, 'skipped', { detail: 'An earlier step failed.' });
    }
  }
}

export async function checkoutRepository(deps: Deps, repo: ReturnType<typeof repoOf>, branch: EnvironmentCheckBranch) {
  const { mirror } = deps;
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
  return { defaultBranch, baseSha, bundle, with: withs };
}

export async function runEnvironmentCheck(
  deps: Deps,
  input: { repo: string; branch: EnvironmentCheckBranch },
  io: EnvironmentCheckIo,
): Promise<EnvironmentCheckReport> {
  const { store, redactor } = deps;
  const startedAt = (await store.getEnvironmentCheck(input.repo))?.startedAt ?? new Date().toISOString();
  const report = emptyReport(input.repo, input.branch, startedAt);
  const lines: string[] = [];
  const emit: Emit = (source, body) => {
    if (source === 'runner' && body.type === 'log') lines.push(body.text.replace(/^\[[a-z-]+\] /, ''));
  };
  try {
    await execute(deps, report, emit, io);
  } catch (err) {
    report.state = 'error';
    report.error = errorMessage(err);
    log('environment', `${input.repo}: ${report.error}`);
  }
  const found = [...new Set(lines.filter((l) => NOT_FOUND.test(l)))].slice(0, MAX_NOT_FOUND);
  report.notFound = found;
  report.finishedAt = new Date().toISOString();
  const saved = redactReport(report, (t) => redactor.redact(t));
  await store.finishEnvironmentCheck(input.repo, saved);
  return saved;
}

async function execute(deps: Deps, report: EnvironmentCheckReport, emit: Emit, io: EnvironmentCheckIo): Promise<void> {
  const { config, codeHost, agents } = deps;
  const repo = repoOf(config, report.repo);
  const reader =
    report.branch === 'bootstrap'
      ? await codeHost.branchReader(repo, BOOTSTRAP_BRANCH)
      : await codeHost.defaultBranchReader(repo);
  const text = await reader.read(PIPELINE_PATH);
  const built = await tryBuildPipeline(text, {
    layers: pipelineLayers(config, repo),
    limits: repo.pipelineLimits,
    agents: Object.keys(agents),
    permittedAgents: permittedAgents(config, repo, Object.keys(agents)),
    readFile: reader.read,
    sha: shortSha(reader.sha),
    source: text === null ? 'default' : `${PIPELINE_PATH}@${shortSha(reader.sha)}`,
    grantedSecrets: grantedSecrets(config, repo),
    mcpServers: repoMcpServers(config.mcpServers, repo.mcp),
  });
  if (!built.ok) throw new Error(built.error);
  const { pipeline } = built;
  const step = resolvePipeline(pipeline).code;
  const agent = agents[step.agent];
  if (!agent) throw new Error(`The agent "${step.agent}" does not exist.`);
  const { signal } = io;

  const repository = await checkoutRepository(deps, repo, report.branch);
  report.sha = repository.baseSha;
  const secrets = report.branch === 'default' ? loadSecrets(deps, repo, step, agent, emit) : NO_SECRETS;
  report.secrets = secrets.files.length > 0 || Object.keys(secrets.env).length > 0;

  const steps = new Steps();
  const waitStart = Date.now();
  const runId = `environment-check-${randomUUID()}`;
  try {
    await withSlot(
      deps,
      {
        labels: repo.runsOn,
        requiredType: agentTraits(agent).requiredRunnerType,
        signal,
        heartbeat: io.heartbeat,
        onWaiting: () => undefined,
      },
      async (runner) => {
        report.runner = runner.name;
        steps.add('runner', 'ok', { seconds: secondsSince(waitStart), detail: `Runner ${runner.name}.` });
        await inWorkspace(deps, { runner, report, steps, emit, io, repo, agent, runId, repository, pipeline, secrets });
      },
    );
  } catch (err) {
    if (!steps.list.some((s) => s.id === 'runner')) {
      steps.add('runner', 'fail', { seconds: secondsSince(waitStart), detail: errorMessage(err) });
    } else {
      throw err;
    }
  }
  steps.skipRest();
  report.steps = STEP_ORDER.map((id) => steps.list.find((s) => s.id === id)).filter(
    (s): s is EnvironmentCheckStep => !!s,
  );
  report.state = steps.failed ? 'failed' : 'passed';
}

const secondsSince = (t: number) => Math.round((Date.now() - t) / 1000);

async function inWorkspace(
  deps: Deps,
  o: {
    runner: Runner;
    report: EnvironmentCheckReport;
    steps: Steps;
    emit: Emit;
    io: EnvironmentCheckIo;
    repo: ReturnType<typeof repoOf>;
    agent: Deps['agents'][string];
    runId: string;
    repository: Awaited<ReturnType<typeof checkoutRepository>>;
    pipeline: Parameters<typeof resolvePipeline>[0];
    secrets: typeof NO_SECRETS;
  },
): Promise<void> {
  const { runner, report, steps, emit, repo } = o;
  const { signal } = o.io;
  const { config, store } = deps;
  let workspace: Workspace | null = null;
  const workspaceStart = Date.now();
  try {
    const spec = await lockedToolsSpec(
      store,
      runner,
      workspaceSpec(config, repo, o.agent, 0, o.runId),
      'factory (environment check)',
      `${config.publicUrl}/settings/tools`,
      signal,
    );
    report.image = spec.image;
    workspace = await runner.start(spec, emit, signal);
    steps.add('workspace', 'ok', { seconds: secondsSince(workspaceStart), detail: `Image ${spec.image}.` });
  } catch (err) {
    steps.add('workspace', 'fail', { seconds: secondsSince(workspaceStart), detail: errorMessage(err) });
    return;
  }
  try {
    await runSteps(deps, { ...o, workspace, signal });
  } finally {
    await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
  }
}

async function runSteps(
  deps: Deps,
  o: Parameters<typeof inWorkspace>[1] & { workspace: Workspace; signal: AbortSignal },
): Promise<void> {
  const { runner, workspace, report, steps, emit, signal, repository, pipeline, secrets } = o;
  const files = environmentInputBundle({ repo: repository, prepare: pipeline.prepare?.script ?? null });
  const scripts = Object.fromEntries(Object.entries(files).filter(([k]) => EXECUTABLE_INPUTS.includes(k)));
  const plain = Object.fromEntries(Object.entries(files).filter(([k]) => !EXECUTABLE_INPUTS.includes(k)));
  const names = repository.with.map((w) => w.path);
  const factoryEnv = {
    FACTORY_GIT_NAME: o.repo.gitAuthor?.name ?? deps.config.gitAuthor.name,
    FACTORY_GIT_EMAIL: o.repo.gitAuthor?.email ?? deps.config.gitAuthor.email,
    FACTORY_REPO_URL: `https://github.com/${report.repo}.git`,
    FACTORY_BASE: repository.defaultBranch,
    FACTORY_BRANCH: SANDBOX_BRANCH,
    FACTORY_BRANCH_TIP: '',
    FACTORY_START: repository.baseSha,
    FACTORY_MAIN: '',
    FACTORY_BASE_SHA: repository.baseSha,
    FACTORY_ROUND: '0',
    FACTORY_STEP: 'environment',
    FACTORY_WITH: names.join(' '),
  };
  const run = (cmd: string[], prefix: string, maxSeconds: number, env: Record<string, string>) =>
    execWithTimeout(runner, workspace, cmd, {
      maxSeconds,
      signal,
      emit,
      prefix,
      tailLines: 200,
      skipBlankLines: true,
      env,
    });

  const repositoryStart = Date.now();
  try {
    await runner.copyIn(workspace, plain, { signal });
    if (Object.keys(scripts).length) await runner.copyIn(workspace, scripts, { mode: 0o755, signal });
    const setup = await run(['sh', '/work/in/setup.sh'], 'setup', SETUP_SECONDS, factoryEnv);
    if (setup.exitCode !== 0) {
      const why = setup.timedOut ? `Went above the limit of ${SETUP_SECONDS} s.` : `Exit code ${setup.exitCode}.`;
      steps.add('repository', 'fail', {
        exitCode: setup.exitCode,
        seconds: setup.seconds,
        detail: `The checkout failed. ${why}`,
        tail: stepTail(setup.tail),
      });
      return;
    }
    steps.add('repository', 'ok', {
      exitCode: 0,
      seconds: setup.seconds,
      detail: `Checked out ${shortSha(repository.baseSha)}.`,
    });
  } catch (err) {
    steps.add('repository', 'fail', { seconds: secondsSince(repositoryStart), detail: errorMessage(err) });
    return;
  }

  const prepare = pipeline.prepare;
  if (!prepare) {
    steps.add('prepare', 'skipped', { detail: 'The pipeline has no prepare script.' });
  } else {
    const secretPaths = secrets.files.map((f) => f.path);
    const started = Date.now();
    try {
      if (secrets.files.length) {
        const staged = Object.fromEntries(secrets.files.map((f, i) => [`in/secrets/${i}`, f.content]));
        await runner.copyIn(workspace, staged, { mode: 0o600, signal });
        const installed = await run(installSecretsCommand(secretPaths), 'secrets', 60, {});
        if (installed.exitCode !== 0) throw new Error('Cannot put the secret files in the container.');
      }
      const r = await run(['sh', '/work/in/prepare-run.sh'], 'prepare', prepare.maxSeconds, {
        ...secrets.env,
        ...factoryEnv,
      });
      const ref = scriptRef(prepare);
      if (r.timedOut || r.exitCode !== 0) {
        steps.add('prepare', 'fail', {
          exitCode: r.exitCode,
          seconds: r.seconds,
          detail: r.timedOut
            ? `The prepare script ${ref} went above its limit of ${prepare.maxSeconds} s.`
            : `The prepare script ${ref} failed with exit code ${r.exitCode}.`,
          tail: stepTail(r.tail),
        });
      } else {
        steps.add('prepare', 'ok', { exitCode: 0, seconds: r.seconds, detail: `The prepare script ${ref}.` });
      }
    } catch (err) {
      steps.add('prepare', 'fail', { seconds: secondsSince(started), detail: errorMessage(err) });
    } finally {
      if (secretPaths.length) await run(removeSecretsCommand(secretPaths), 'secrets', 60, {}).catch(() => undefined);
    }
    if (steps.failed) return;
  }

  const check = pipeline.check;
  if (!check) {
    steps.add('check', 'skipped', { detail: 'The pipeline has no check.' });
    return;
  }
  const started = Date.now();
  try {
    const result = await runCheckDetailed(runner, workspace, check, {
      baseSha: repository.baseSha,
      branch: SANDBOX_BRANCH,
      round: 0,
      step: 'environment',
      withPaths: names,
      signal,
      emit,
    });
    const ref = scriptRef(check);
    const { run: r } = result;
    steps.add('check', result.passed ? 'ok' : 'fail', {
      exitCode: r.timedOut ? null : r.exitCode,
      seconds: r.seconds,
      detail: result.passed ? `The check ${ref}.` : (result.findings[0]?.title ?? `The check ${ref} failed.`),
      ...(result.passed ? {} : { tail: stepTail(r.tail), findings: result.findings.slice(1) }),
    });
    if (report.branch === 'default') {
      await deps.store.setBaselineCheck({
        repo: report.repo,
        baseSha: repository.baseSha,
        passed: result.passed,
        findings: result.findings.map((f) => ({
          ...f,
          title: deps.redactor.redact(f.title),
          ...(f.detail === undefined ? {} : { detail: deps.redactor.redact(f.detail) }),
        })),
        logTail: stepTail(r.tail).map((l) => deps.redactor.redact(l)),
        seconds: r.seconds,
        checkedAt: new Date(),
      });
    }
  } catch (err) {
    steps.add('check', 'fail', { seconds: secondsSince(started), detail: errorMessage(err) });
  }
}

export async function failEnvironmentCheck(
  deps: Pick<Deps, 'store' | 'redactor'>,
  input: { repo: string; error: string },
): Promise<void> {
  const current = await deps.store.getEnvironmentCheck(input.repo);
  if (current?.state !== 'running') return;
  const failed: EnvironmentCheckReport = {
    ...current,
    state: 'error',
    error: deps.redactor.redact(input.error),
    finishedAt: new Date().toISOString(),
  };
  await deps.store.finishEnvironmentCheck(input.repo, failed);
}

export const startedReport = emptyReport;
