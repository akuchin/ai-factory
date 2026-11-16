import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import {
  type EventBody,
  type EventSource,
  type Finding,
  type MermaidError,
  type Pipeline,
  type PipelineCheck,
  type PipelineStep,
  type RunOutcome,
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
import type { Runner, Workspace } from '../runner/types';
import { agentFor, type Config } from '../config';
import type { Store } from '../db/store';
import { Redactor, RunEventLog, runLogPath } from '../events/log';
import type { GitMirror } from '../git/mirror';
import type { GitHubClient } from '../github/github';
import { prBody, prEvidence } from '../github/pr';
import type { RunnerPool } from '../runner/pool';
import { describeSecrets, grantedSecrets, NO_SECRETS, resolveStepSecrets, SecretError, secretValues } from '../secrets';
import { errorMessage, log } from '../util';
import { splitBlocks } from '@ai-factory/shared';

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
/** The maximum length of the evidence of one run. A GitHub PR body has a limit of 65536 characters. */
const EVIDENCE_MAX = 20_000;

type AbortReason = 'stop' | 'shutdown' | 'time_limit' | 'cost_limit';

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
    async loadPipeline(input: { taskId: number }): Promise<{ ok: true; pipeline: Pipeline } | { ok: false; error: string }> {
      const task = await store.getTask(input.taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${input.taskId} does not exist.`);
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
      const task = await store.getTask(input.taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${input.taskId} does not exist.`);
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== input.version) {
        throw ApplicationFailure.nonRetryable(`Spec v${input.version} is not the last version (v${latest?.version ?? 0}).`);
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
    async recordDecision(input: { taskId: number; action: SpecProblemAction; instruction: string | null; specChanges: number }): Promise<void> {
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
      const task = await store.getTask(input.taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${input.taskId} does not exist.`);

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
      const codeSummaries = runs.filter((r) => r.role === 'code' && r.state === 'succeeded').map((r) => ({ round: r.round, summary: r.summary ?? '' }));
      const evidence = prEvidence(runs);
      const spec = await approvedSpecLink(task.id, task.repo, task.branch);
      const instructions = (await store.listProblems(task.id)).filter((p) => p.action === 'continue' && p.instruction).map((p) => p.instruction!);
      const opened: { repo: string; number: number; url: string; created: boolean }[] = [];

      // First the "with" repositories, so the PR of the main repository can list them.
      for (const w of repo.with) {
        if (!withBranches.some((x) => x.repo === w.repo)) continue;
        const settings = { repo: w.repo, tokenEnv: w.tokenEnv, label: repo.label };
        const { defaultBranch } = await mirror.fetch(settings);
        const commits = await mirror.log(w.repo, `refs/remotes/origin/${defaultBranch}`, branch);
        if (!commits.length) continue;
        await mirror.push(settings, branch);
        const pr = await github.upsertPullRequest(settings, {
          head: branch,
          base: defaultBranch,
          title: task.title,
          draft: input.draft,
          body: prBody({
            issueNumber: task.issueNumber,
            partOf: `${task.repo}#${task.issueNumber}`,
            taskUrl: taskUrl(task.id),
            draft: input.draft,
            codeSummaries,
            findings: [],
            spec,
            instructions,
            commits,
          }),
        });
        await store.setTaskRepoPr(task.id, w.repo, pr.number, pr.url);
        opened.push({ repo: w.repo, ...pr });
      }

      let main: { number: number; url: string; created: boolean } | null = null;
      if (task.branch) {
        const { defaultBranch } = await mirror.fetch(repo);
        const commits = await mirror.log(repo.repo, `refs/remotes/origin/${defaultBranch}`, task.branch);
        await mirror.push(repo, task.branch);
        main = await github.upsertPullRequest(repo, {
          head: task.branch,
          base: defaultBranch,
          title: task.title,
          draft: input.draft,
          body: prBody({
            issueNumber: task.issueNumber,
            taskUrl: taskUrl(task.id),
            draft: input.draft,
            codeSummaries,
            findings: input.findings,
            spec,
            instructions,
            commits,
            evidence,
            related: opened.map((o) => ({ repo: o.repo, number: o.number, url: o.url })),
          }),
        });
      }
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
      try {
        await github.setStatusLabel(repo, task.issueNumber, TASK_STATE_INFO.pr_ready.label);
        await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
        const created = all.filter((x) => x.created);
        if (created.length) {
          const kind = input.draft ? 'draft PR' : 'PR';
          const list = created.map((x) => `- ${x.repo}: ${x.url}`).join('\n');
          await github.comment(
            repo,
            task.issueNumber,
            created.length === 1 && created[0]!.repo === task.repo
              ? `AI Factory opened ${input.draft ? 'a draft PR' : 'a PR'}: ${created[0]!.url}\n\nTask page: ${taskUrl(task.id)}`
              : `AI Factory opened a ${kind} in each changed repository:\n\n${list}\n\nTask page: ${taskUrl(task.id)}`,
          );
        }
      } catch (err) {
        log('github', `task ${task.id}: cannot publish the PR status: ${errorMessage(err)}`);
      }
      const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
      const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${input.draft ? blocking : 0}. Review notes: ${notes}.`;
      log('pr', `task ${task.id}: ${note}`);
      return { note };
    },

    /** One agent run in one workspace. */
    async runAgentStep(input: StepInput): Promise<StepResult> {
      const ctx = Context.current();
      const { taskId, step, round } = input;

      const task = await store.getTask(taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
      const repo = repoOf(task.repo);
      const environment = repo.environment ? config.environments[repo.environment] : undefined;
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
      const abort = new AbortController();
      let reason: AbortReason | null = null;
      const stopWith = (r: AbortReason) => {
        if (!abort.signal.aborted) {
          reason = r;
          abort.abort(r);
        }
      };
      ctx.cancellationSignal.addEventListener('abort', () =>
        stopWith(ctx.cancellationDetails?.cancelRequested ? 'stop' : 'shutdown'),
      );
      const heartbeat = setInterval(() => ctx.heartbeat({ runId }), 2000);
      const timeLimit = setTimeout(() => stopWith('time_limit'), step.maxSeconds * 1000);

      let lastUsage: Usage = ZERO_USAGE;
      const emit = (source: EventSource, body: EventBody) => {
        events.emit(source, body);
        if (body.type === 'usage') {
          lastUsage = body.usage;
          if (body.usage.costUsd > step.maxCostUsd) stopWith('cost_limit');
        }
      };

      let result: AgentResult | null = null;
      let checkResult: { passed: boolean; findings: Finding[] } | null = null;
      let currentBase: string | null = null;
      let sentComments: number[] = [];
      let thrown: unknown = null;
      let lease: Awaited<ReturnType<RunnerPool['acquire']>> | null = null;
      try {
        // The factory gets the repository from GitHub. The container gets only a bundle and no GitHub token.
        let repository: RepositoryInput | undefined;
        if (agent.needsRepository) {
          const { defaultBranch, baseSha } = await mirror.fetch(repo);
          const branch = branchFor(task.issueNumber);
          const branchTip = await mirror.tip(repo.repo, branch);
          const refs = [`refs/remotes/origin/${defaultBranch}`, ...(branchTip ? [`refs/heads/${branch}`] : [])];
          const bundle = await mirror.bundle(repo.repo, refs);
          const withCheckouts: WithCheckoutInput[] = [];
          for (const w of repo.with) {
            const f = await mirror.fetch(w);
            const tip = await mirror.tip(w.repo, branch);
            const wRefs = [`refs/remotes/origin/${f.defaultBranch}`, ...(tip ? [`refs/heads/${branch}`] : [])];
            const wBundle = await mirror.bundle(w.repo, wRefs);
            withCheckouts.push({ repo: w.repo, path: w.path, bundle: wBundle, defaultBranch: f.defaultBranch, baseSha: f.baseSha, branchTip: tip });
            emit('factory', {
              type: 'log',
              level: 'info',
              text: `With ${w.repo} in /work/repo/${w.path}: ${f.defaultBranch} at ${f.baseSha.slice(0, 7)}, branch ${branch} ${
                tip ? `at ${tip.slice(0, 7)}` : '(new)'
              }. Bundle: ${(wBundle.length / 1024 / 1024).toFixed(1)} MB.`,
            });
          }
          repository = { bundle, defaultBranch, baseSha, branch, branchTip, gitAuthor: repo.gitAuthor ?? config.gitAuthor, with: withCheckouts };
          currentBase = baseSha;
          emit('factory', {
            type: 'log',
            level: 'info',
            text: `Repository: ${defaultBranch} at ${baseSha.slice(0, 7)}, branch ${branch} ${
              branchTip ? `at ${branchTip.slice(0, 7)}` : '(new)'
            }. Bundle: ${(bundle.length / 1024 / 1024).toFixed(1)} MB.`,
          });
        }

        // The project secrets of the step. The factory reads them in each run, so a new file works with no restart.
        const secrets = agent.needsRepository ? resolveStepSecrets(config, repo, step) : NO_SECRETS;
        for (const f of secrets.files) redactor.add(secretValues(new TextDecoder().decode(f.content)));
        for (const v of Object.values(secrets.env)) redactor.add(secretValues(v));
        if (secrets.files.length || Object.keys(secrets.env).length) {
          emit('factory', { type: 'log', level: 'info', text: `Project secrets: ${describeSecrets(secrets)}.` });
        }

        emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
        lease = await pool.acquire(
          abort.signal,
          () => ctx.heartbeat({ runId }),
          (r) => (agent.needsRepository ? r.type === 'docker' : true),
        );
        const runner = lease.runner;
        await store.setRunRunner(runId, runner.name);
        emit('factory', { type: 'run.started', step: step.name, role: step.role, agent: agent.id, runner: runner.name, round, attempt, modelTier, model });

        const checkpoint = await store.latestCheckpoint(taskId);
        const specs = await store.listSpecVersions(taskId);
        const lastSpec = specs.at(-1) ?? null;
        // A new spec run gets no spec. A revision gets the last version. Other steps get the approved spec.
        const spec = step.role === 'spec' && (input.specMode ?? 'new') === 'new' ? null : lastSpec;
        const comments = step.role === 'spec' && input.specMode === 'revise' ? await store.openComments(taskId) : [];
        sentComments = comments.map((c) => c.id);
        await store.markCommentsSent(sentComments, runId);
        const problem = step.role === 'spec' && input.specMode === 'problem' ? ((await store.latestProblem(taskId))?.content ?? null) : null;
        const specBase =
          step.role === 'spec' && spec && lastSpec?.baseSha && currentBase && lastSpec.baseSha !== currentBase
            ? { old: lastSpec.baseSha, current: currentBase }
            : null;
        const check = step.role === 'code' ? (input.check ?? null) : null;
        // The pipeline of the task, as loadPipeline saved it. A task from before the prepare setting has no value.
        const prepare = (await store.getTaskExtra(taskId)).pipeline?.prepare ?? null;
        emit('factory', {
          type: 'log',
          level: 'info',
          text: `Input: issue text, ${checkpoint ? `checkpoint v${checkpoint.version}` : 'no checkpoint'}, ${
            spec ? `spec v${spec.version}` : 'no spec'
          }${input.findings.length ? `, ${input.findings.length} findings` : ''}${comments.length ? `, ${comments.length} comments` : ''}${
            problem ? ', problem report' : ''
          }${input.instruction ? ', instruction of a person' : ''}${check ? `, check (${check.source})` : ''}${
            prepare ? `, prepare (${prepare.source})` : ''
          }${
            specBase ? `, base moved from ${specBase.old.slice(0, 7)}` : ''
          }.`,
        });

        const workspace = await runner.start(
          {
            taskId,
            runId,
            image: environment?.image ?? agent.defaultImage,
            env: {},
            volumes: environment?.volumes ?? [],
            docker: environment?.docker ?? false,
          },
          emit,
        );
        try {
          const agentInput: AgentInput = {
            taskId,
            runId,
            step,
            round,
            attempt,
            previousOutcomes,
            issue,
            checkpoint: checkpoint?.content ?? null,
            findings: input.findings,
            spec: spec?.content ?? null,
            comments: comments.map((c) => ({ id: c.id, blockText: c.blockText, body: c.body, author: c.author })),
            problem,
            specBase,
            instruction: input.instruction ?? null,
            check: check ? { script: check.script } : null,
            prepare: agent.needsRepository ? prepare : null,
            secrets,
            repository,
          };
          result = await agent.run(agentInput, { runner, workspace, emit, signal: abort.signal });
          if (check && result.outcome === 'succeeded' && !abort.signal.aborted) {
            checkResult = await runCheck(runner, workspace, check, {
              baseSha: currentBase ?? '',
              branch: branchFor(task.issueNumber),
              round,
              issueBody: issue.body,
              signal: abort.signal,
              emit,
            });
          } else if (step.role === 'code' && !check && result.outcome === 'succeeded') {
            emit('factory', { type: 'log', level: 'info', text: 'The pipeline has no check. The factory uses the result of the agent.' });
          }
        } finally {
          await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
          emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
        }
      } catch (err) {
        thrown = err;
      } finally {
        clearInterval(heartbeat);
        clearTimeout(timeLimit);
        await lease?.release();
      }

      const durationMs = Date.now() - started;
      const finish = async (
        state: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
        outcome: RunOutcome | 'interrupted',
        r: { summary?: string; error?: string; findings?: Finding[]; usage?: Usage; evidence?: string },
      ) => {
        const usage = r.usage ?? lastUsage;
        await store.finishRun(runId, {
          state,
          summary: r.summary,
          error: r.error,
          findings: r.findings ?? [],
          usage,
          durationMs,
          evidence: r.evidence,
          model: result?.model,
        });
        emit('factory', { type: 'run.finished', outcome, durationMs, usage, error: r.error });
      };

      const why = reason as AbortReason | null;
      if (why === 'stop') {
        await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
        throw new CancelledFailure('Stopped by a person.');
      }
      if (why === 'shutdown') {
        await finish('interrupted', 'interrupted', { error: 'The factory stopped during the run.' });
        throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
      }
      if (why === 'time_limit' || why === 'cost_limit') {
        const error =
          why === 'time_limit'
            ? `The step went above the time limit of ${step.maxSeconds} s.`
            : `The step went above the cost limit of $${step.maxCostUsd}.`;
        // The factory saves nothing from a run above a limit.
        await finish('failed', 'failed', { error });
        return { step: step.name, outcome: 'failed', summary: error, findings: [], error };
      }
      if (thrown instanceof SecretError) {
        // A problem of factory.yaml or of a secret file. A repeat gives the same error: a person fixes it and uses Retry.
        await finish('failed', 'failed', { error: thrown.message });
        return { step: step.name, outcome: 'failed', summary: thrown.message, findings: [], error: thrown.message };
      }
      if (thrown || !result) {
        // An infrastructure error. Temporal starts the step again.
        await finish('failed', 'failed', { error: `Infrastructure error: ${errorMessage(thrown)}` });
        throw thrown;
      }

      // A blocked code run keeps its commits: the person decides about the spec later.
      const keepsWork = result.outcome === 'succeeded' || result.outcome === 'blocked';
      const findings = [...result.findings];
      let specVersion: number | undefined;
      let mermaidErrors: MermaidError[] = [];
      try {
        // The main repository and each "with" repository that has new commits.
        const imports = keepsWork
          ? [
              { m: repo as { repo: string; tokenEnv: string }, prefix: '', bundle: result.branchBundle, main: true },
              ...repo.with.map((w) => ({ m: w, prefix: `${w.path}/`, bundle: result.withBundles?.[w.repo], main: false })),
            ].filter((x) => x.bundle)
          : [];
        const bad: string[] = [];
        for (const x of imports) {
          const branch = branchFor(task.issueNumber);
          const head = await mirror.importBranch(x.m.repo, x.bundle!, branch);
          if (x.main) await store.setTaskBranch(taskId, branch, head);
          else await store.setTaskRepoBranch(taskId, x.m.repo, branch, head);
          emit('factory', { type: 'log', level: 'info', text: `Took the commits of the agent: ${branch} of ${x.m.repo} is at ${head.slice(0, 7)}.` });
          const { defaultBranch } = await mirror.fetch(x.m);
          const changed = await mirror.changedFiles(x.m.repo, `refs/remotes/origin/${defaultBranch}`, branch);
          bad.push(...changed.filter((f) => PROTECTED_PATHS.some((p) => f.startsWith(p))).map((f) => `${x.prefix}${f}`));
        }
        if (bad.length) {
          const f: Finding = {
            source: 'factory',
            severity: 'blocking',
            title: 'The agent changed protected files',
            detail: `Remove the changes in these files from the branch: ${bad.join(', ')}. The agents must not change ${PROTECTED_PATHS.join(' or ')}.`,
          };
          findings.push(f);
          emit('factory', { type: 'finding', finding: f });
        }
        if (checkResult && !checkResult.passed) findings.push(...checkResult.findings);

        const specFile = result.outputs['out/spec.md'];
        if (result.outcome === 'succeeded' && step.role === 'spec' && specFile) {
          const content = dec.decode(specFile);
          try {
            mermaidErrors = await checkMermaid(content);
          } catch (err) {
            emit('factory', { type: 'log', level: 'warn', text: `Cannot check the Mermaid diagrams: ${errorMessage(err)}` });
          }
          specVersion = await store.saveSpec(taskId, runId, content, { baseSha: currentBase, mermaidErrors });
          const replies = new Map((result.replies ?? []).map((r) => [r.id, r.reply]));
          await store.applyReplies(runId, specVersion, replies);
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
          emit('factory', {
            type: 'log',
            level: mermaidErrors.length ? 'warn' : 'info',
            text: `Saved spec v${specVersion}.${mermaidErrors.length ? ` ${mermaidErrors.length} Mermaid diagrams are not correct. The factory added comments.` : ''}`,
          });
        }
        if (result.outcome === 'blocked' && step.role === 'code') {
          await store.addProblem(taskId, runId, result.problem ?? result.error ?? 'The agent gave no report.');
          emit('factory', { type: 'log', level: 'warn', text: 'Saved the problem report. The task needs a decision about the spec.' });
        }
      } catch (err) {
        await finish('failed', 'failed', { error: `Cannot save the result: ${errorMessage(err)}` });
        throw err;
      }

      if (keepsWork && result.checkpoint) {
        const version = await store.saveCheckpoint(taskId, runId, result.checkpoint);
        emit('factory', { type: 'log', level: 'info', text: `Saved checkpoint v${version}.` });
      }
      // The evidence of a code run or a QA run goes to the PR. The log rules for secrets apply to it too.
      const evidenceFile = step.role === 'code' || step.role === 'qa' ? result.outputs['out/evidence.md'] : undefined;
      let evidence: string | undefined;
      if (evidenceFile) {
        const text = redactor.redact(dec.decode(evidenceFile));
        evidence = text.length > EVIDENCE_MAX ? `${text.slice(0, EVIDENCE_MAX)}\n\n(The factory cut the evidence at ${EVIDENCE_MAX} characters.)` : text;
      }
      await finish(result.outcome === 'succeeded' ? 'succeeded' : 'failed', result.outcome, {
        summary: result.summary,
        error: result.error,
        findings,
        usage: result.usage,
        evidence,
      });
      return {
        step: step.name,
        outcome: result.outcome,
        summary: result.summary,
        findings,
        error: result.error,
        checkFailed: checkResult ? !checkResult.passed : undefined,
        specVersion,
        mermaidErrors: specVersion !== undefined ? mermaidErrors.length : undefined,
      };
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;

/** The comment on the issue for a new state, or null. */
function statusComment(state: TaskState, error: string | undefined, url: string): string | null {
  switch (state) {
    case 'failed':
      return `AI Factory: the task failed.\n\n> ${(error ?? 'No detail.').replace(/\n/g, '\n> ')}\n\nThe task page has the log and a "Retry" button: ${url}`;
    case 'spec_review':
      return `AI Factory: the spec waits for a review. Open the task page to comment and approve: ${url}#spec`;
    case 'needs_spec_change':
      return `AI Factory: the developer agent found a problem in the approved spec. A person must decide: ${url}#problem`;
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

/**
 * Runs the check of the project in the workspace of the code run.
 * The factory copies its own copy of the script from the default branch. It does not run a file of the task branch.
 */
async function runCheck(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: { baseSha: string; branch: string; round: number; issueBody: string; signal: AbortSignal; emit: (s: EventSource, b: EventBody) => void },
): Promise<{ passed: boolean; findings: Finding[] }> {
  const { emit } = o;
  emit('factory', { type: 'log', level: 'info', text: `Running the check of the project (${check.source}, limit ${check.maxSeconds} s).` });
  // Executable: the "#!" line of the script selects the interpreter, for example bash.
  await runner.copyIn(workspace, { 'check/check.sh': new TextEncoder().encode(check.script) }, 0o755);
  const lines: string[] = [];
  const keep = (level: 'info' | 'warn') => (line: string) => {
    emit('runner', { type: 'log', level, text: `[check] ${line}` });
    lines.push(line);
    if (lines.length > CHECK_TAIL_LINES) lines.shift();
  };
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, check.maxSeconds * 1000);
  const onParent = () => ac.abort();
  o.signal.addEventListener('abort', onParent, { once: true });
  let exitCode: number;
  const started = Date.now();
  try {
    const sim = runner.type === 'simulated' ? simulatedCheck(o.issueBody, o.round) : null;
    ({ exitCode } = await runner.exec(
      workspace,
      ['sh', '-c', 'rm -f /work/out/check.json; mkdir -p /work/out; cd /work/repo && exec /work/check/check.sh'],
      {
        signal: ac.signal,
        env: { FACTORY_BASE_SHA: o.baseSha, FACTORY_BRANCH: o.branch, FACTORY_ROUND: String(o.round) },
        onStdout: keep('info'),
        onStderr: keep('warn'),
        ...(sim ? { simulate: { durationMs: 1500, stdout: sim.stdout, exitCode: sim.exitCode } } : {}),
      },
    ));
  } catch (err) {
    if (o.signal.aborted) throw err;
    if (!timedOut) throw err;
    exitCode = -1;
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener('abort', onParent);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  if (timedOut) exitCode = -1;
  if (exitCode === 0) {
    emit('factory', { type: 'log', level: 'info', text: `The check passed in ${seconds} s.` });
    return { passed: true, findings: [] };
  }

  const findings: Finding[] = [];
  if (!timedOut) {
    const out = await runner.copyOut(workspace, ['out/check.json']).catch(() => ({}) as Record<string, Uint8Array>);
    const raw = out['out/check.json'];
    if (raw) {
      try {
        const list = JSON.parse(new TextDecoder().decode(raw)) as Partial<Finding>[];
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
        emit('factory', { type: 'log', level: 'warn', text: 'out/check.json is not correct JSON. The factory ignores it.' });
      }
    }
  }
  const summary: Finding = {
    source: 'check',
    severity: 'blocking',
    title: timedOut ? `The check went above the time limit of ${check.maxSeconds} s` : `The check failed with exit code ${exitCode}`,
    detail: `The last lines of the output:\n${lines.join('\n')}`,
  };
  findings.unshift(summary);
  for (const f of findings) emit('factory', { type: 'finding', finding: f });
  emit('factory', { type: 'log', level: 'warn', text: `${summary.title} after ${seconds} s.` });
  return { passed: false, findings };
}
