import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import {
  type Emit,
  type Finding,
  type MermaidError,
  type Pipeline,
  type PipelineCheck,
  type PipelineStep,
  type RunOutcome,
  splitBlocks,
  type SpecProblemAction,
  TASK_STATE_INFO,
  type TaskState,
  type Usage,
  ZERO_USAGE,
  DEFAULT_MODEL_TIER,
} from '@ai-factory/shared';
import { simulatedCheck } from '../agent/simulated';
import type { Agent, AgentInput, AgentResult, RepositoryInput, WithCheckoutInput } from '../agent/types';
import { buildPipeline, PIPELINE_PATH, PipelineError, specPathFor } from '../pipeline/load';
import { checkMermaid } from '../pipeline/mermaid';
import type { Runner, Workspace, WorkspaceSpec } from '../runner/types';
import { execWithTimeout, type ExecWithTimeoutResult } from '../runner/exec-with-timeout';
import { agentFor, type Config, type RepoConfig } from '../config';
import type { Store } from '../db/store';
import { type Redactor, RunEventLog, runLogPath } from '../events/log';
import type { GitMirror, MirrorRepo } from '../git/mirror';
import type { GitHubClient, RepoSettings } from '../github/github';
import { prBody, prEvidence } from '../github/pr';
import type { RunnerPool } from '../runner/pool';
import { describeSecrets, grantedSecrets, NO_SECRETS, resolveStepSecrets, SecretError, secretValues } from '../secrets';
import { errorMessage, log } from '../util';

export interface StepResult {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
  /** Code step: the project check failed. The findings contain its output. */
  checkFailed?: boolean;
  /** Spec step: the saved version and the number of Mermaid errors in it. */
  specVersion?: number;
  mermaidErrors?: number;
}

/** What a spec run works from. */
export type SpecMode = 'new' | 'revise' | 'problem';

export interface StepInput {
  taskId: number;
  step: PipelineStep;
  round: number;
  findings: Finding[];
  specMode?: SpecMode;
  /** Code step after "Continue". */
  instruction?: string | null;
  /** Code step: the check of the project from the pipeline. */
  check?: PipelineCheck | null;
}

/** Folders in which a change of the agent is a blocking finding. */
export const PROTECTED_PATHS = ['.ai-factory/', '.github/workflows/'];

/** The last lines of a failed check that go to the finding. */
const CHECK_TAIL_LINES = 200;

export interface Deps {
  config: Config;
  store: Store;
  github: GitHubClient;
  mirror: GitMirror;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
}

/** The task branch of an issue. */
export const branchFor = (issueNumber: number) => `factory/${issueNumber}`;

const dec = new TextDecoder();
const enc = new TextEncoder();
/** The maximum length of the evidence of one run. A GitHub PR body has a limit of 65536 characters. */
const EVIDENCE_MAX = 20_000;

export type AbortReason = 'stop' | 'shutdown' | 'time_limit' | 'cost_limit';

/** Adds a final "interrupted" event to the logs of runs that a stopped factory left open. */
export function closeInterruptedLogs(paths: string[], redactor: Redactor): void {
  for (const path of paths) {
    const taskId = Number(basename(dirname(path)));
    const runId = basename(path, '.jsonl');
    new RunEventLog(path, taskId, runId, redactor).emit('factory', {
      type: 'run.finished',
      outcome: 'interrupted',
      durationMs: 0,
      usage: ZERO_USAGE,
      error: 'The factory stopped during the run. Temporal starts the step again.',
    });
  }
}

export function createActivities(deps: Deps) {
  const { config, store, github, mirror, pool, agents, redactor } = deps;
  const taskUrl = (taskId: number) => `${config.publicUrl.replace(/\/$/, '')}/tasks/${taskId}`;
  const repoOf = (repo: string) => {
    const r = config.repositories.find((x) => x.repo === repo);
    if (!r) throw ApplicationFailure.nonRetryable(`The repository ${repo} is not in factory.yaml.`);
    return r;
  };

  /** Sets the status label and adds a comment on a failure. A GitHub error does not stop the task. */
  async function publishStatus(taskId: number, state: TaskState, error?: string): Promise<void> {
    if (!github.write) return;
    const task = await store.getTask(taskId);
    if (!task) return;
    const repo = repoOf(task.repo);
    const label = TASK_STATE_INFO[state].label;
    try {
      if (task.statusLabel !== label) {
        await github.setStatusLabel(repo, task.issueNumber, label);
        await store.setStatusLabel(taskId, label);
      }
      const comment = statusComment(state, error, taskUrl(taskId));
      if (comment) await github.comment(repo, task.issueNumber, comment);
    } catch (err) {
      log('github', `task ${taskId}: cannot publish the status "${state}": ${errorMessage(err)}`);
    }
  }

  /** The link to the approved spec file for the PR description. */
  async function approvedSpecLink(taskId: number, repo: string, branch: string | null) {
    const { approvedSpec } = await store.getTaskExtra(taskId);
    if (!approvedSpec) return null;
    const url = branch ? `https://github.com/${repo}/blob/${branch}/${approvedSpec.path}` : null;
    return { version: approvedSpec.version, path: approvedSpec.path, url, historyUrl: `${taskUrl(taskId)}#spec` };
  }

  /** Loads a task, or stops with an error that a repeat does not fix. */
  async function requireTask(taskId: number): Promise<Task> {
    const task = await store.getTask(taskId);
    if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
    return task;
  }

  /**
   * Fetches a repository, reads the new commits of the branch, pushes it, and opens or updates the PR.
   * With skipEmpty and no new commits, it does nothing and returns null.
   */
  async function pushAndUpsert(
    settings: RepoSettings,
    branch: string,
    o: {
      title: string;
      draft: boolean;
      skipEmpty: boolean;
      body: (commits: { sha: string; subject: string }[]) => string;
    },
  ): Promise<{ number: number; url: string; created: boolean } | null> {
    const { defaultBranch } = await mirror.fetch(settings);
    const commits = await mirror.log(settings.repo, `refs/remotes/origin/${defaultBranch}`, branch);
    if (o.skipEmpty && !commits.length) return null;
    await mirror.push(settings, branch);
    return github.upsertPullRequest(settings, {
      head: branch,
      base: defaultBranch,
      title: o.title,
      draft: o.draft,
      body: o.body(commits),
    });
  }

  /** Sets the final label on the issue and comments on the new PRs. A GitHub error does not stop the task. */
  async function announcePullRequests(
    task: Task,
    all: { repo: string; url: string; created: boolean }[],
    draft: boolean,
  ): Promise<void> {
    try {
      const repo = repoOf(task.repo);
      await github.setStatusLabel(repo, task.issueNumber, TASK_STATE_INFO.pr_ready.label);
      await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
      const created = all.filter((x) => x.created);
      if (created.length) {
        const kind = draft ? 'draft PR' : 'PR';
        const list = created.map((x) => `- ${x.repo}: ${x.url}`).join('\n');
        await github.comment(
          repo,
          task.issueNumber,
          created.length === 1 && created[0]!.repo === task.repo
            ? `AI Factory opened ${draft ? 'a draft PR' : 'a PR'}: ${created[0]!.url}\n\nTask page: ${taskUrl(task.id)}`
            : `AI Factory opened a ${kind} in each changed repository:\n\n${list}\n\nTask page: ${taskUrl(task.id)}`,
        );
      }
    } catch (err) {
      log('github', `task ${task.id}: cannot publish the PR status: ${errorMessage(err)}`);
    }
  }

  /** The factory gets the repository from GitHub. The container gets only a bundle and no GitHub token. */
  async function prepareRepository(repo: RepoConfig, task: Task, emit: Emit): Promise<RepositoryInput> {
    const branch = branchFor(task.issueNumber);
    /** Fetches one repository and makes the bundle of its default branch and of the task branch. */
    const bundleFor = async (m: MirrorRepo) => {
      const { defaultBranch, baseSha } = await mirror.fetch(m);
      const tip = await mirror.tip(m.repo, branch);
      const bundle = await mirror.bundle(m.repo, [
        `refs/remotes/origin/${defaultBranch}`,
        ...(tip ? [`refs/heads/${branch}`] : []),
      ]);
      return { defaultBranch, baseSha, tip, bundle };
    };
    const main = await bundleFor(repo);
    const withCheckouts: WithCheckoutInput[] = [];
    for (const w of repo.with) {
      const f = await bundleFor(w);
      withCheckouts.push({
        repo: w.repo,
        path: w.path,
        bundle: f.bundle,
        defaultBranch: f.defaultBranch,
        baseSha: f.baseSha,
        branchTip: f.tip,
      });
      emit('factory', {
        type: 'log',
        level: 'info',
        text: `With ${w.repo} in /work/repo/${w.path}: ${describeCheckout(f, branch)}`,
      });
    }
    emit('factory', { type: 'log', level: 'info', text: `Repository: ${describeCheckout(main, branch)}` });
    return {
      bundle: main.bundle,
      defaultBranch: main.defaultBranch,
      baseSha: main.baseSha,
      branch,
      branchTip: main.tip,
      gitAuthor: repo.gitAuthor ?? config.gitAuthor,
      with: withCheckouts,
    };
  }

  /** The project secrets of the step. The factory reads them in each run, so a new file works with no restart. */
  function loadSecrets(repo: RepoConfig, step: PipelineStep, agent: Agent, emit: Emit) {
    const secrets = agent.needsRepository ? resolveStepSecrets(config, repo, step) : NO_SECRETS;
    for (const f of secrets.files) redactor.add(secretValues(dec.decode(f.content)));
    for (const v of Object.values(secrets.env)) redactor.add(secretValues(v));
    if (secrets.files.length || Object.keys(secrets.env).length) {
      emit('factory', { type: 'log', level: 'info', text: `Project secrets: ${describeSecrets(secrets)}.` });
    }
    return secrets;
  }

  /** Gets a runner slot, runs fn, and then releases the slot, also after an error. The caller owns the timers. */
  async function withRunnerSlot<T>(
    ctx: Context,
    run: RunContext,
    control: RunControl,
    fn: (runner: Runner) => Promise<T>,
  ): Promise<T> {
    let lease: Awaited<ReturnType<RunnerPool['acquire']>> | null = null;
    try {
      control.emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
      lease = await pool.acquire(
        control.signal,
        () => ctx.heartbeat({ runId: run.base.runId }),
        (r) => (run.agent.needsRepository ? r.type === 'docker' : true),
      );
      return await fn(lease.runner);
    } finally {
      await lease?.release();
    }
  }

  /** Reads what the agent works from. It marks the comments as sent. */
  async function collectInputs(run: RunContext, baseSha: string | null): Promise<CollectedInputs> {
    const { input, base } = run;
    const { taskId, step } = base;
    const checkpoint = await store.latestCheckpoint(taskId);
    const lastSpec = (await store.listSpecVersions(taskId)).at(-1) ?? null;
    // A new spec run gets no spec. A revision gets the last version. Other steps get the approved spec.
    const spec = step.role === 'spec' && (input.specMode ?? 'new') === 'new' ? null : lastSpec;
    const comments = step.role === 'spec' && input.specMode === 'revise' ? await store.openComments(taskId) : [];
    await store.markCommentsSent(
      comments.map((c) => c.id),
      base.runId,
    );
    const problem =
      step.role === 'spec' && input.specMode === 'problem'
        ? ((await store.latestProblem(taskId))?.content ?? null)
        : null;
    const specBase =
      step.role === 'spec' && spec && lastSpec?.baseSha && baseSha && lastSpec.baseSha !== baseSha
        ? { old: lastSpec.baseSha, current: baseSha }
        : null;
    const check = step.role === 'code' ? (input.check ?? null) : null;
    // The pipeline of the task, as loadPipeline saved it. A task from before the prepare setting has no value.
    const prepare = (await store.getTaskExtra(taskId)).pipeline?.prepare ?? null;
    return { checkpoint, spec, comments, problem, specBase, check, prepare };
  }

  /** The part of a run between the start and the end of the runner slot. */
  async function runInSlot(ctx: Context, run: RunContext, control: RunControl, exec: Execution): Promise<void> {
    const { input, task, repo, agent, base } = run;
    const { emit } = control;
    const repository = agent.needsRepository ? await prepareRepository(repo, task, emit) : undefined;
    exec.baseSha = repository?.baseSha ?? null;
    const secrets = loadSecrets(repo, base.step, agent, emit);
    await withRunnerSlot(ctx, run, control, async (runner) => {
      await store.setRunRunner(base.runId, runner.name);
      emit('factory', {
        type: 'run.started',
        step: base.step.name,
        role: base.step.role,
        agent: agent.id,
        runner: runner.name,
        round: base.round,
        attempt: base.attempt,
        modelTier: run.modelTier,
        model: run.model,
      });
      const inputs = await collectInputs(run, exec.baseSha);
      emit('factory', { type: 'log', level: 'info', text: describeInput(inputParts(inputs, input)) });
      const environment = repo.environment ? config.environments[repo.environment] : undefined;
      const spec: WorkspaceSpec = {
        taskId: base.taskId,
        runId: base.runId,
        image: environment?.image ?? agent.defaultImage,
        env: {},
        volumes: environment?.volumes ?? [],
        docker: environment?.docker ?? false,
      };
      await executeInWorkspace(
        runner,
        spec,
        buildAgentInput(run, inputs, secrets, repository),
        agent,
        inputs.check,
        control,
        exec,
        branchFor(task.issueNumber),
      );
    });
  }

  /** Writes the end of the run in the database and in the log. */
  function makeFinish(runId: string, control: RunControl, durationMs: number, model: string | undefined): FinishRun {
    return async (state, outcome, r) => {
      const usage = r.usage ?? control.usage();
      await store.finishRun(runId, {
        state,
        summary: r.summary,
        error: r.error,
        findings: r.findings ?? [],
        usage,
        durationMs,
        evidence: r.evidence,
        model,
      });
      control.emit('factory', { type: 'run.finished', outcome, durationMs, usage, error: r.error });
    };
  }

  /** Ends the run when it stopped, went above a limit, or failed. It throws, or returns the result. */
  async function classifyAbort(
    step: PipelineStep,
    control: RunControl,
    thrown: unknown,
    exec: Execution,
    finish: FinishRun,
  ): Promise<{ done: StepResult } | { result: AgentResult }> {
    const d = decideAbort(control.reason(), thrown, exec.result !== null, step);
    const failed = (error: string): { done: StepResult } => ({
      done: { step: step.name, outcome: 'failed', summary: error, findings: [], error },
    });
    switch (d.kind) {
      case 'cancel':
        await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
        throw new CancelledFailure('Stopped by a person.');
      case 'shutdown':
        await finish('interrupted', 'interrupted', { error: 'The factory stopped during the run.' });
        throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
      case 'limit': // The factory saves nothing from a run above a limit.
      // A problem of factory.yaml or of a secret file. A repeat gives the same error: a person fixes it and uses Retry.
      case 'secret':
        await finish('failed', 'failed', { error: d.error });
        return failed(d.error);
      case 'infra':
        // An infrastructure error. Temporal starts the step again.
        await finish('failed', 'failed', { error: d.error });
        throw thrown;
      case 'continue':
        if (exec.result) return { result: exec.result };
        throw thrown;
    }
  }

  /** Takes the branches of the agent, finds protected files, and saves the spec and the problem report. */
  async function persistResult(p: {
    task: Task;
    repo: RepoConfig;
    step: PipelineStep;
    runId: string;
    result: AgentResult;
    checkResult: CheckResult | null;
    baseSha: string | null;
    emit: Emit;
  }): Promise<SavedResult> {
    const { task, step, result, emit } = p;
    const findings = [...result.findings];
    const bad = keepsWork(result) ? await importBranches(task, p.repo, result, emit) : [];
    if (bad.length) {
      const f = protectedFinding(bad);
      findings.push(f);
      emit('factory', { type: 'finding', finding: f });
    }
    if (p.checkResult && !p.checkResult.passed) findings.push(...p.checkResult.findings);

    let saved: Omit<SavedResult, 'findings'> = { specVersion: undefined, mermaidErrors: [] };
    const specFile = result.outputs['out/spec.md'];
    if (result.outcome === 'succeeded' && step.role === 'spec' && specFile) {
      saved = await saveSpecOutput(task.id, p.runId, dec.decode(specFile), p.baseSha, result.replies ?? [], emit);
    }
    if (result.outcome === 'blocked' && step.role === 'code') {
      await store.addProblem(task.id, p.runId, result.problem ?? result.error ?? 'The agent gave no report.');
      emit('factory', {
        type: 'log',
        level: 'warn',
        text: 'Saved the problem report. The task needs a decision about the spec.',
      });
    }
    return { findings, ...saved };
  }

  /**
   * Imports the bundles of the main repository and of each "with" repository. It returns the changed protected files.
   */
  async function importBranches(task: Task, repo: RepoConfig, result: AgentResult, emit: Emit): Promise<string[]> {
    const branch = branchFor(task.issueNumber);
    const targets: { m: MirrorRepo; prefix: string; bundle: Uint8Array | undefined; main: boolean }[] = [
      { m: repo, prefix: '', bundle: result.branchBundle, main: true },
      ...repo.with.map((w) => ({ m: w, prefix: `${w.path}/`, bundle: result.withBundles?.[w.repo], main: false })),
    ];
    const bad: string[] = [];
    for (const x of targets) {
      if (!x.bundle) continue;
      const head = await mirror.importBranch(x.m.repo, x.bundle, branch);
      if (x.main) await store.setTaskBranch(task.id, branch, head);
      else await store.setTaskRepoBranch(task.id, x.m.repo, branch, head);
      emit('factory', {
        type: 'log',
        level: 'info',
        text: `Took the commits of the agent: ${branch} of ${x.m.repo} is at ${head.slice(0, 7)}.`,
      });
      const { defaultBranch } = await mirror.fetch(x.m);
      const changed = await mirror.changedFiles(x.m.repo, `refs/remotes/origin/${defaultBranch}`, branch);
      bad.push(...changed.filter((f) => PROTECTED_PATHS.some((p) => f.startsWith(p))).map((f) => `${x.prefix}${f}`));
    }
    return bad;
  }

  /**
   * Checks the Mermaid diagrams of a new spec, saves it with the replies, and adds a comment for each diagram error.
   */
  async function saveSpecOutput(
    taskId: number,
    runId: string,
    content: string,
    baseSha: string | null,
    replies: { id: number; reply: string }[],
    emit: Emit,
  ): Promise<{ specVersion: number; mermaidErrors: MermaidError[] }> {
    let mermaidErrors: MermaidError[] = [];
    try {
      mermaidErrors = await checkMermaid(content);
    } catch (err) {
      emit('factory', { type: 'log', level: 'warn', text: `Cannot check the Mermaid diagrams: ${errorMessage(err)}` });
    }
    const specVersion = await store.saveSpec(taskId, runId, content, { baseSha, mermaidErrors });
    await store.applyReplies(runId, specVersion, new Map(replies.map((r) => [r.id, r.reply])));
    for (const e of mermaidErrors) {
      const block = splitBlocksSafe(content).find((b) => b.id === e.blockId);
      await store.addComment({
        taskId,
        version: specVersion,
        blockId: e.blockId,
        blockText: block?.text ?? '',
        body: `Diagram ${e.index} is not correct Mermaid. Fix the syntax.\n\n${e.message}`,
        author: 'factory',
      });
    }
    const mermaidNote = mermaidErrors.length
      ? ` ${mermaidErrors.length} Mermaid diagrams are not correct. The factory added comments.`
      : '';
    emit('factory', {
      type: 'log',
      level: mermaidErrors.length ? 'warn' : 'info',
      text: `Saved spec v${specVersion}.${mermaidNote}`,
    });
    return { specVersion, mermaidErrors };
  }

  /** The evidence of a code run or a QA run goes to the PR. The log rules for secrets apply to it too. */
  function readEvidence(result: AgentResult, role: PipelineStep['role']): string | undefined {
    const file = role === 'code' || role === 'qa' ? result.outputs['out/evidence.md'] : undefined;
    if (!file) return undefined;
    const text = redactor.redact(dec.decode(file));
    return text.length > EVIDENCE_MAX
      ? `${text.slice(0, EVIDENCE_MAX)}\n\n(The factory cut the evidence at ${EVIDENCE_MAX} characters.)`
      : text;
  }

  return {
    async recordState(input: {
      taskId: number;
      state: TaskState;
      step: string | null;
      round: number;
      note?: string;
      error?: string;
    }): Promise<void> {
      await store.setTaskState(input.taskId, { ...input, final: TASK_STATE_INFO[input.state].final });
      // The PR activity publishes "pr_ready" with the PR link.
      if (input.state !== 'pr_ready') await publishStatus(input.taskId, input.state, input.error);
    },

    /**
     * Reads .ai-factory/pipeline.yaml from the default branch and saves the pipeline of the task.
     * A file that is not correct is a result, not an error: the workflow shows it and waits for "Retry".
     */
    async loadPipeline(input: {
      taskId: number;
    }): Promise<{ ok: true; pipeline: Pipeline } | { ok: false; error: string }> {
      const task = await requireTask(input.taskId);
      const repo = repoOf(task.repo);
      const reader = await github.defaultBranchReader(repo);
      const text = await reader.read(PIPELINE_PATH);
      try {
        const pipeline = await buildPipeline(text, {
          defaultAgent: agentFor(config, repo),
          agents: Object.keys(agents),
          readFile: reader.read,
          source: text === null ? 'default' : `${PIPELINE_PATH}@${reader.sha.slice(0, 7)}`,
          grantedSecrets: grantedSecrets(config, repo),
        });
        await store.setTaskPipeline(task.id, pipeline);
        log('pipeline', `task ${task.id}: pipeline from ${pipeline.source}.`);
        return { ok: true, pipeline };
      } catch (err) {
        if (err instanceof PipelineError) return { ok: false, error: err.message };
        throw err;
      }
    },

    /** Commits the approved spec to the task branch. The agent does not do this. */
    async commitSpec(input: { taskId: number; version: number }): Promise<{ path: string; sha: string }> {
      const task = await requireTask(input.taskId);
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== input.version) {
        throw ApplicationFailure.nonRetryable(
          `Spec v${input.version} is not the last version (v${latest?.version ?? 0}).`,
        );
      }
      const { pipeline } = await store.getTaskExtra(task.id);
      const path = specPathFor(pipeline?.specPath ?? '', task.issueNumber, task.title);
      const codeAgent = agents[pipeline?.code.agent ?? agentFor(config, repoOf(task.repo))];
      if (!codeAgent?.needsRepository) {
        // The simulated agent has no repository. Only record the approval.
        await store.setApprovedSpec(task.id, input.version, path, 'simulated');
        return { path, sha: 'simulated' };
      }
      const repo = repoOf(task.repo);
      const { defaultBranch } = await mirror.fetch(repo);
      const branch = branchFor(task.issueNumber);
      const sha = await mirror.commitFile(repo.repo, {
        branch,
        baseRef: `refs/remotes/origin/${defaultBranch}`,
        path,
        content: latest.content.endsWith('\n') ? latest.content : `${latest.content}\n`,
        message: `Add the approved spec v${input.version} for #${task.issueNumber}\n\nTask page: ${taskUrl(task.id)}`,
        author: repo.gitAuthor ?? config.gitAuthor,
      });
      await store.setTaskBranch(task.id, branch, sha);
      await store.setApprovedSpec(task.id, input.version, path, sha);
      log('spec', `task ${task.id}: committed spec v${input.version} to ${branch} as ${path} (${sha.slice(0, 7)}).`);
      return { path, sha };
    },

    /** Saves the decision of a person about a problem report and the number of spec changes. */
    async recordDecision(input: {
      taskId: number;
      action: SpecProblemAction;
      instruction: string | null;
      specChanges: number;
    }): Promise<void> {
      await store.resolveProblem(input.taskId, input.action, input.instruction);
      await store.setSpecChanges(input.taskId, input.specChanges);
    },

    /**
     * Pushes the task branch and opens the PR. With github.write: false, or with no branch
     * (the simulated agent), it only records what a real run would do.
     */
    async openPullRequest(input: { taskId: number; draft: boolean; findings: Finding[] }): Promise<{ note: string }> {
      const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
      const notes = input.findings.length - blocking;
      const task = await requireTask(input.taskId);

      const withBranches = await store.listTaskRepos(task.id);
      const branch = task.branch ?? withBranches[0]?.branch ?? null;
      if (!github.write || !branch) {
        const why = !branch ? 'no task branch' : 'GitHub writes are off';
        const note = input.draft
          ? `Simulated draft PR (${why}). Open findings: ${blocking}. Review notes: ${notes}.`
          : `Simulated PR (${why}). Review notes: ${notes}.`;
        log('pr', `task ${input.taskId}: ${note}`);
        // No PR, but the issue still gets the final status label.
        await publishStatus(input.taskId, 'pr_ready');
        return { note };
      }

      const repo = repoOf(task.repo);
      const runs = await store.listRuns(task.id);
      const common = {
        issueNumber: task.issueNumber,
        taskUrl: taskUrl(task.id),
        draft: input.draft,
        codeSummaries: runs
          .filter((r) => r.role === 'code' && r.state === 'succeeded')
          .map((r) => ({ round: r.round, summary: r.summary ?? '' })),
        spec: await approvedSpecLink(task.id, task.repo, task.branch),
        instructions: (await store.listProblems(task.id))
          .filter((p) => p.action === 'continue' && p.instruction)
          .map((p) => p.instruction!),
      };
      const opened: { repo: string; number: number; url: string; created: boolean }[] = [];

      // First the "with" repositories, so the PR of the main repository can list them.
      for (const w of repo.with) {
        if (!withBranches.some((x) => x.repo === w.repo)) continue;
        const pr = await pushAndUpsert({ repo: w.repo, tokenEnv: w.tokenEnv, label: repo.label }, branch, {
          title: task.title,
          draft: input.draft,
          skipEmpty: true,
          body: (commits) => prBody({ ...common, partOf: `${task.repo}#${task.issueNumber}`, findings: [], commits }),
        });
        if (!pr) continue;
        await store.setTaskRepoPr(task.id, w.repo, pr.number, pr.url);
        opened.push({ repo: w.repo, ...pr });
      }

      const evidence = prEvidence(runs);
      const related = opened.map((o) => ({ repo: o.repo, number: o.number, url: o.url }));
      const main = task.branch
        ? await pushAndUpsert(repo, task.branch, {
            title: task.title,
            draft: input.draft,
            skipEmpty: false,
            body: (commits) => prBody({ ...common, findings: input.findings, commits, evidence, related }),
          })
        : null;
      // The task links to the PR of the main repository, or to the first other PR.
      const first = main ?? opened[0];
      if (!first) {
        const note = 'No PR: the task branches have no new commits.';
        log('pr', `task ${task.id}: ${note}`);
        await publishStatus(input.taskId, 'pr_ready');
        return { note };
      }
      await store.setTaskPr(task.id, first.number, first.url);
      const all = [...(main ? [{ repo: task.repo, ...main }] : []), ...opened];
      await announcePullRequests(task, all, input.draft);
      const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
      const open = input.draft ? blocking : 0;
      const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${open}. Review notes: ${notes}.`;
      log('pr', `task ${task.id}: ${note}`);
      return { note };
    },

    /** One agent run in one workspace. */
    async runAgentStep(input: StepInput): Promise<StepResult> {
      const ctx = Context.current();
      const { taskId, step, round } = input;

      const task = await requireTask(taskId);
      const repo = repoOf(task.repo);
      const agent = agents[step.agent];
      if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);

      closeInterruptedLogs(await store.markInterrupted(taskId, step.name), redactor);
      const previousOutcomes = await store.previousOutcomes(taskId, step.name);

      // Each run reads the current issue text. The factory saves the text that the run used.
      const issue = await github.issueSnapshot(repo, task.issueNumber);

      const runId = randomUUID();
      const logPath = runLogPath(config.dataDir, taskId, runId);
      const events = new RunEventLog(logPath, taskId, runId, redactor);
      const attempt = previousOutcomes.length + 1;
      // A task from before the model levels has steps with no level.
      const modelTier = step.model ?? DEFAULT_MODEL_TIER;
      const model = agent.modelFor(modelTier);
      await store.startRun({
        id: runId,
        taskId,
        step: step.name,
        role: step.role,
        round,
        attempt,
        agent: agent.id,
        modelTier,
        model,
        issueSnapshot: issue,
        logPath,
      });

      const started = Date.now();
      const control = startControl(ctx, step, events, runId);
      try {
        const exec: Execution = { result: null, checkResult: null, baseSha: null };
        let thrown: unknown = null;
        try {
          const base = { taskId, runId, step, round, attempt, previousOutcomes, issue };
          await runInSlot(ctx, { input, task, repo, agent, base, modelTier, model }, control, exec);
        } catch (err) {
          thrown = err;
        } finally {
          control.stopTimeLimit();
        }

        const finish = makeFinish(runId, control, Date.now() - started, exec.result?.model);
        const verdict = await classifyAbort(step, control, thrown, exec, finish);
        if ('done' in verdict) return verdict.done;
        const { result } = verdict;

        let saved: SavedResult;
        try {
          saved = await persistResult({
            task,
            repo,
            step,
            runId,
            result,
            checkResult: exec.checkResult,
            baseSha: exec.baseSha,
            emit: control.emit,
          });
        } catch (err) {
          await finish('failed', 'failed', { error: `Cannot save the result: ${errorMessage(err)}` });
          throw err;
        }

        if (keepsWork(result) && result.checkpoint) {
          const version = await store.saveCheckpoint(taskId, runId, result.checkpoint);
          control.emit('factory', { type: 'log', level: 'info', text: `Saved checkpoint v${version}.` });
        }
        await finish(result.outcome === 'succeeded' ? 'succeeded' : 'failed', result.outcome, {
          summary: result.summary,
          error: result.error,
          findings: saved.findings,
          usage: result.usage,
          evidence: readEvidence(result, step.role),
        });
        return {
          step: step.name,
          outcome: result.outcome,
          summary: result.summary,
          findings: saved.findings,
          error: result.error,
          checkFailed: exec.checkResult ? !exec.checkResult.passed : undefined,
          specVersion: saved.specVersion,
          mermaidErrors: saved.specVersion !== undefined ? saved.mermaidErrors.length : undefined,
        };
      } finally {
        control.dispose();
      }
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;

type Task = NonNullable<Awaited<ReturnType<Store['getTask']>>>;
type CheckResult = { passed: boolean; findings: Finding[] };

/** What one run works with. `base` is the part that all runs of the agent input share. */
interface RunContext {
  input: StepInput;
  task: Task;
  repo: RepoConfig;
  agent: Agent;
  base: Pick<AgentInput, 'taskId' | 'runId' | 'step' | 'round' | 'attempt' | 'previousOutcomes' | 'issue'>;
  modelTier: NonNullable<PipelineStep['model']>;
  model: string | null;
}

/** What the agent step reads before it starts the workspace. */
interface CollectedInputs {
  checkpoint: { version: number; content: Uint8Array } | null;
  spec: { version: number; content: string } | null;
  comments: { id: number; blockText: string; body: string; author: string }[];
  problem: string | null;
  specBase: { old: string; current: string } | null;
  check: PipelineCheck | null;
  prepare: AgentInput['prepare'];
}

/** What the run produced. The workspace code fills it, so the code after a failure can read it. */
interface Execution {
  result: AgentResult | null;
  checkResult: CheckResult | null;
  baseSha: string | null;
}

interface SavedResult {
  findings: Finding[];
  specVersion: number | undefined;
  mermaidErrors: MermaidError[];
}

type FinishRun = (
  state: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
  outcome: RunOutcome | 'interrupted',
  r: { summary?: string; error?: string; findings?: Finding[]; usage?: Usage; evidence?: string },
) => Promise<void>;

/** The stop reason, the usage, and the timers of one run. */
export interface RunControl {
  signal: AbortSignal;
  /** The first reason wins. */
  stop(r: AbortReason): void;
  reason(): AbortReason | null;
  /** The last usage event. */
  usage(): Usage;
  /** Writes the event, tracks the usage, and stops the run above the cost limit. */
  emit: Emit;
  /** Clears the time limit. Safe to call more than one time. */
  stopTimeLimit(): void;
  /** Clears the heartbeat and the time limit. The owner calls it one time, when the activity ends. */
  dispose(): void;
}

export function startControl(ctx: Context, step: PipelineStep, events: RunEventLog, runId: string): RunControl {
  const abort = new AbortController();
  let reason: AbortReason | null = null;
  let usage: Usage = ZERO_USAGE;
  const stop = (r: AbortReason) => {
    if (!abort.signal.aborted) {
      reason = r;
      abort.abort(r);
    }
  };
  ctx.cancellationSignal.addEventListener('abort', () =>
    stop(ctx.cancellationDetails?.cancelRequested ? 'stop' : 'shutdown'),
  );
  const heartbeat = setInterval(() => ctx.heartbeat({ runId }), 2000);
  const timeLimit = setTimeout(() => stop('time_limit'), step.maxSeconds * 1000);
  return {
    signal: abort.signal,
    stop,
    reason: () => reason,
    usage: () => usage,
    emit: (source, body) => {
      events.emit(source, body);
      if (body.type === 'usage') {
        usage = body.usage;
        if (body.usage.costUsd > step.maxCostUsd) stop('cost_limit');
      }
    },
    stopTimeLimit: () => clearTimeout(timeLimit),
    dispose: () => {
      clearInterval(heartbeat);
      clearTimeout(timeLimit);
    },
  };
}

/** "main at abc1234, branch factory/5 (new). Bundle: 1.2 MB." */
function describeCheckout(
  f: { defaultBranch: string; baseSha: string; tip: string | null; bundle: Uint8Array },
  branch: string,
): string {
  const tip = f.tip ? `at ${f.tip.slice(0, 7)}` : '(new)';
  const mb = (f.bundle.length / 1024 / 1024).toFixed(1);
  return `${f.defaultBranch} at ${f.baseSha.slice(0, 7)}, branch ${branch} ${tip}. Bundle: ${mb} MB.`;
}

/** The text of the "Input: ..." log line. */
export function describeInput(parts: string[]): string {
  return `Input: ${parts.join(', ')}.`;
}

/** The parts of the "Input: ..." log line, in the order of the line. */
export function inputParts(
  c: {
    checkpoint: { version: number } | null;
    spec: { version: number } | null;
    comments: unknown[];
    problem: string | null;
    specBase: { old: string } | null;
    check: { source: string } | null;
    prepare: { source: string } | null;
  },
  input: { findings: unknown[]; instruction?: string | null },
): string[] {
  return [
    'issue text',
    c.checkpoint ? `checkpoint v${c.checkpoint.version}` : 'no checkpoint',
    c.spec ? `spec v${c.spec.version}` : 'no spec',
    ...(input.findings.length ? [`${input.findings.length} findings`] : []),
    ...(c.comments.length ? [`${c.comments.length} comments`] : []),
    ...(c.problem ? ['problem report'] : []),
    ...(input.instruction ? ['instruction of a person'] : []),
    ...(c.check ? [`check (${c.check.source})`] : []),
    ...(c.prepare ? [`prepare (${c.prepare.source})`] : []),
    ...(c.specBase ? [`base moved from ${c.specBase.old.slice(0, 7)}`] : []),
  ];
}

function buildAgentInput(
  run: RunContext,
  c: CollectedInputs,
  secrets: AgentInput['secrets'],
  repository: RepositoryInput | undefined,
): AgentInput {
  return {
    ...run.base,
    checkpoint: c.checkpoint?.content ?? null,
    findings: run.input.findings,
    spec: c.spec?.content ?? null,
    comments: c.comments.map((x) => ({ id: x.id, blockText: x.blockText, body: x.body, author: x.author })),
    problem: c.problem,
    specBase: c.specBase,
    instruction: run.input.instruction ?? null,
    check: c.check ? { script: c.check.script } : null,
    prepare: run.agent.needsRepository ? c.prepare : null,
    secrets,
    repository,
  };
}

type AbortDecision =
  | { kind: 'cancel' }
  | { kind: 'shutdown' }
  | { kind: 'limit'; error: string }
  | { kind: 'secret'; error: string }
  | { kind: 'infra'; error: string }
  | { kind: 'continue' };

/** What a run that ended gives. The stop reason comes first, then the thrown error. */
export function decideAbort(
  reason: AbortReason | null,
  thrown: unknown,
  hasResult: boolean,
  step: Pick<PipelineStep, 'maxSeconds' | 'maxCostUsd'>,
): AbortDecision {
  if (reason === 'stop') return { kind: 'cancel' };
  if (reason === 'shutdown') return { kind: 'shutdown' };
  if (reason === 'time_limit')
    return { kind: 'limit', error: `The step went above the time limit of ${step.maxSeconds} s.` };
  if (reason === 'cost_limit')
    return { kind: 'limit', error: `The step went above the cost limit of $${step.maxCostUsd}.` };
  if (thrown instanceof SecretError) return { kind: 'secret', error: thrown.message };
  if (thrown || !hasResult) return { kind: 'infra', error: `Infrastructure error: ${errorMessage(thrown)}` };
  return { kind: 'continue' };
}

/** A blocked code run keeps its commits: the person decides about the spec later. */
const keepsWork = (result: AgentResult) => result.outcome === 'succeeded' || result.outcome === 'blocked';

function protectedFinding(bad: string[]): Finding {
  return {
    source: 'factory',
    severity: 'blocking',
    title: 'The agent changed protected files',
    detail:
      `Remove the changes in these files from the branch: ${bad.join(', ')}. ` +
      `The agents must not change ${PROTECTED_PATHS.join(' or ')}.`,
  };
}

/** Starts the workspace, runs the agent and the check, and always removes the workspace. */
async function executeInWorkspace(
  runner: Runner,
  spec: WorkspaceSpec,
  agentInput: AgentInput,
  agent: Agent,
  check: PipelineCheck | null,
  control: RunControl,
  exec: Execution,
  branch: string,
): Promise<void> {
  const { emit, signal } = control;
  const workspace = await runner.start(spec, emit, control.signal);
  try {
    const result = await agent.run(agentInput, { runner, workspace, emit, signal });
    exec.result = result;
    if (check && result.outcome === 'succeeded' && !signal.aborted) {
      const o = {
        baseSha: exec.baseSha ?? '',
        branch,
        round: agentInput.round,
        issueBody: agentInput.issue.body,
        signal,
        emit,
      };
      exec.checkResult = await runCheck(runner, workspace, check, o);
    } else if (agentInput.step.role === 'code' && !check && result.outcome === 'succeeded') {
      emit('factory', {
        type: 'log',
        level: 'info',
        text: 'The pipeline has no check. The factory uses the result of the agent.',
      });
    }
  } finally {
    await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
    emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
  }
}

/** The comment on the issue for a new state, or null. */
function statusComment(state: TaskState, error: string | undefined, url: string): string | null {
  switch (state) {
    case 'failed': {
      const detail = (error ?? 'No detail.').replace(/\n/g, '\n> ');
      return `AI Factory: the task failed.\n\n> ${detail}\n\nThe task page has the log and a "Retry" button: ${url}`;
    }
    case 'spec_review':
      return `AI Factory: the spec waits for a review. Open the task page to comment and approve: ${url}#spec`;
    case 'needs_spec_change':
      return (
        'AI Factory: the developer agent found a problem in the approved spec. ' +
        `A person must decide: ${url}#problem`
      );
    case 'cancelled':
      return `AI Factory: the task is cancelled. The branch stays. Task page: ${url}`;
    default:
      return null;
  }
}

function splitBlocksSafe(markdown: string) {
  try {
    return splitBlocks(markdown);
  } catch {
    return [];
  }
}

/** The findings of out/check.json. A value that is not correct gives a warning and no findings. */
export function parseCheckFindings(raw: Uint8Array, emit: Emit): Finding[] {
  const findings: Finding[] = [];
  try {
    const list = JSON.parse(dec.decode(raw)) as Partial<Finding>[];
    for (const f of Array.isArray(list) ? list : []) {
      if (typeof f.title !== 'string') continue;
      findings.push({
        source: 'check',
        severity: f.severity === 'major' || f.severity === 'minor' || f.severity === 'info' ? f.severity : 'blocking',
        title: f.title,
        detail: typeof f.detail === 'string' ? f.detail : undefined,
        file: typeof f.file === 'string' ? f.file : undefined,
        line: typeof f.line === 'number' ? f.line : undefined,
      });
    }
  } catch {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: 'out/check.json is not correct JSON. The factory ignores it.',
    });
  }
  return findings;
}

/** Runs the script of the check in the workspace, with the time limit. A time limit gives the exit code -1. */
function execCheck(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: { baseSha: string; branch: string; round: number; issueBody: string; signal: AbortSignal; emit: Emit },
): Promise<ExecWithTimeoutResult> {
  const sim = runner.type === 'simulated' ? simulatedCheck(o.issueBody, o.round) : null;
  return execWithTimeout(
    runner,
    workspace,
    ['sh', '-c', 'rm -f /work/out/check.json; mkdir -p /work/out; cd /work/repo && exec /work/check/check.sh'],
    {
      maxSeconds: check.maxSeconds,
      signal: o.signal,
      emit: o.emit,
      prefix: 'check',
      tailLines: CHECK_TAIL_LINES,
      env: { FACTORY_BASE_SHA: o.baseSha, FACTORY_BRANCH: o.branch, FACTORY_ROUND: String(o.round) },
      simulate: sim ? { durationMs: 1500, stdout: sim.stdout, exitCode: sim.exitCode } : undefined,
    },
  );
}

/**
 * Runs the check of the project in the workspace of the code run.
 * The factory copies its own copy of the script from the default branch. It does not run a file of the task branch.
 */
async function runCheck(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: { baseSha: string; branch: string; round: number; issueBody: string; signal: AbortSignal; emit: Emit },
): Promise<CheckResult> {
  const { emit } = o;
  emit('factory', {
    type: 'log',
    level: 'info',
    text: `Running the check of the project (${check.source}, limit ${check.maxSeconds} s).`,
  });
  // Executable: the "#!" line of the script selects the interpreter, for example bash.
  await runner.copyIn(workspace, { 'check/check.sh': enc.encode(check.script) }, 0o755);
  const { exitCode, timedOut, tail, seconds } = await execCheck(runner, workspace, check, o);
  if (exitCode === 0) {
    emit('factory', { type: 'log', level: 'info', text: `The check passed in ${seconds} s.` });
    return { passed: true, findings: [] };
  }

  let findings: Finding[] = [];
  if (!timedOut) {
    const out = await runner.copyOut(workspace, ['out/check.json']).catch(() => ({}) as Record<string, Uint8Array>);
    const raw = out['out/check.json'];
    if (raw) findings = parseCheckFindings(raw, emit);
  }
  const summary: Finding = {
    source: 'check',
    severity: 'blocking',
    title: timedOut
      ? `The check went above the time limit of ${check.maxSeconds} s`
      : `The check failed with exit code ${exitCode}`,
    detail: `The last lines of the output:\n${tail.join('\n')}`,
  };
  findings.unshift(summary);
  for (const f of findings) emit('factory', { type: 'finding', finding: f });
  emit('factory', { type: 'log', level: 'warn', text: `${summary.title} after ${seconds} s.` });
  return { passed: false, findings };
}
