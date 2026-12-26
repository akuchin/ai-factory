import {
  type Emit,
  type PipelineCheck,
  type PipelineStep,
  type ResolvedStep,
  resolvePipeline,
  scriptRef,
  type WithSelection,
  shortSha,
  writesSpec,
} from '@ai-factory/shared';
import type { Agent, AgentInput, ShallowInfo, RepositoryInput, WithCheckoutInput } from '../agent/types';
import type { RepoConfig, WithRepoConfig } from '../config';
import { compilePattern } from '../domain/commit-message';
import { branchOf } from '../domain/branches';
import { type PrReviewInput, type PrTestCase, prTestCases } from '../domain/pr';
import { commitPrefix, type Task } from '../domain/task';
import { originRef, tipIfMirrored } from '../git/mirror';
import type { MirrorRepo } from '../git/git-mirror';
import { type StepMcp, describeMcp, NO_MCP, resolveStepMcp } from '../mcp';
import { describeSecrets, NO_SECRETS, resolveStepSecrets, secretValues } from '../secrets';
import { type BaseInfo, baseOf, dec, type Deps, taskSettings } from './deps';
import { errorMessage } from '../util';
import { retryCommentTranslations } from '../translation/comments';
import { type EpicContext, epicContext } from './story';
import { leadSettings, storedCheck } from '../task-repo';
import type { StepInput } from './step-types';
import type { IssueAttachments } from './issue-attachments';
import { ROLE_INPUTS, specModeOf } from './role-inputs';
import { isCodeInput, isPlanInput } from './step-roles';

const instructionOf = (input: StepInput): string | null =>
  (isCodeInput(input) || isPlanInput(input) ? input.instruction : null) ?? null;

export interface RunContext {
  input: StepInput;
  task: Task;
  repo: RepoConfig;
  agent: Agent;
  base: Pick<AgentInput, 'taskId' | 'runId' | 'round' | 'attempt' | 'previousOutcomes' | 'issue'> & {
    step: ResolvedStep;
  };
  modelTier: NonNullable<PipelineStep['model']>;
  model: string | null;
}

interface CollectedInputs {
  checkpoint: { version: number; content: Uint8Array } | null;
  spec: { version: number; content: string } | null;
  comments: { id: number; blockText: string; body: string; author: string }[];
  problem: string | null;
  specBase: { old: string; current: string } | null;
  check: PipelineCheck | null;
  prepare: AgentInput['prepare'];
  prReview: PrReviewInput | null;
  ciFailures: string | null;
  prTests: PrTestCase[];
  epic: EpicContext | null;
  withSelection: WithSelection;
}

export function describeCheckout(
  f: { defaultBranch: string; baseSha: string; tip: string | null; bundle: Uint8Array; shallow?: ShallowInfo },
  branch: string,
): string {
  const tip = f.tip ? `at ${shortSha(f.tip)}` : '(new)';
  const mb = (f.bundle.length / 1024 / 1024).toFixed(1);
  const head = `${f.defaultBranch} at ${shortSha(f.baseSha)}, branch ${branch} ${tip}.`;
  if (f.shallow)
    return `${head} Shallow from ${shortSha(f.shallow.root)} (${f.shallow.commits} commits). Size: ${mb} MB.`;
  return `${head} Bundle: ${mb} MB.`;
}

async function descriptionOf(
  deps: Deps,
  task: Task,
  repo: RepoConfig,
  w: WithRepoConfig,
  emit: Emit,
): Promise<string | null> {
  if (w.description) return w.description;
  try {
    return await taskSettings(deps, task).codeHost.repositoryDescription(leadSettings(repo, w.repo));
  } catch (err) {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: `Cannot read the GitHub description of ${w.repo}: ${errorMessage(err)}`,
    });
    return null;
  }
}

export async function prepareRepository(
  deps: Deps,
  repo: RepoConfig,
  task: Task,
  emit: Emit,
  o: { scope: 'all' | 'selected'; bases?: Record<string, BaseInfo>; branch?: string },
): Promise<RepositoryInput> {
  const { mirror, store } = deps;
  const { scope, bases } = o;
  const branch = o.branch ?? branchOf(task);
  const extra = await store.tasks.getTaskExtra(task.id);
  const selected = scope === 'selected' ? extra.withRepos : null;
  const pipeline = extra.pipeline === null ? null : resolvePipeline(extra.pipeline);
  const describes = scope === 'all' && pipeline?.withSelection === 'spec';
  const shallow = pipeline?.history === 'shallow';
  const specBaseSha =
    shallow && scope === 'all' ? ((await store.spec.listSpecVersions(task.id)).at(-1)?.baseSha ?? null) : null;
  const bundleFor = async (m: MirrorRepo) => {
    const base = bases?.[m.repo] ?? (await baseOf(mirror, m, task));
    const { baseBranch: defaultBranch, baseSha } = base;
    const tip = await mirror.tip(m.repo, branch);
    const mainBranch = defaultBranch !== base.defaultBranch ? base.defaultBranch : null;
    const refs = [
      originRef(defaultBranch),
      ...(mainBranch ? [originRef(mainBranch)] : []),
      ...(tip ? [`refs/heads/${branch}`] : []),
    ];
    if (!shallow) {
      return { defaultBranch, baseSha, tip, bundle: await mirror.bundle(m.repo, refs), mainBranch };
    }
    const r = await mirror.shallowRepository(m.repo, refs, specBaseSha ? [specBaseSha] : []);
    if (r.kind === 'full') {
      emit('factory', { type: 'log', level: 'info', text: `${m.repo}: Full history: ${r.reason}.` });
      return { defaultBranch, baseSha, tip, bundle: r.bundle, mainBranch };
    }
    const shallowInfo = { root: r.root, commits: r.commits };
    return { defaultBranch, baseSha, tip, bundle: r.tar, shallow: shallowInfo, mainBranch };
  };
  const main = await bundleFor(repo);
  const withCheckouts: WithCheckoutInput[] = [];
  const missingWith: NonNullable<RepositoryInput['missingWith']> = [];
  for (const w of repo.with) {
    if (selected && !w.always && !selected.includes(w.path) && !(await tipIfMirrored(mirror, w.repo, branch))) {
      emit('factory', {
        type: 'log',
        level: 'info',
        text: `With ${w.repo} (${w.path}) is not in this run: not selected.`,
      });
      missingWith.push({ repo: w.repo, path: w.path, description: await descriptionOf(deps, task, repo, w, emit) });
      continue;
    }
    const f = await bundleFor(w);
    withCheckouts.push({
      repo: w.repo,
      path: w.path,
      bundle: f.bundle,
      ...(f.shallow ? { shallow: f.shallow } : {}),
      defaultBranch: f.defaultBranch,
      baseSha: f.baseSha,
      branchTip: f.tip,
      description: describes ? await descriptionOf(deps, task, repo, w, emit) : (w.description ?? null),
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
    ...(main.shallow ? { shallow: main.shallow } : {}),
    defaultBranch: main.defaultBranch,
    baseSha: main.baseSha,
    branch,
    branchTip: main.tip,
    mainBranch: main.mainBranch,
    gitAuthor: taskSettings(deps, task).gitAuthor,
    commitMessage: task.commitMessage
      ? {
          pattern: compilePattern(task.commitMessage.pattern).source,
          flags: compilePattern(task.commitMessage.pattern).flags,
          prefix: task.commitMessage.prefix,
        }
      : null,
    commitPrefix: commitPrefix(task),
    with: withCheckouts,
    missingWith,
  };
}

export function loadSecrets(
  { config, redactor }: Deps,
  repo: RepoConfig,
  step: PipelineStep,
  agent: Agent,
  emit: Emit,
) {
  const secrets = agent.usesWorkspaceInputs ? resolveStepSecrets(config, repo, step) : NO_SECRETS;
  for (const f of secrets.files) redactor.add(secretValues(dec.decode(f.content)));
  for (const v of Object.values(secrets.env)) redactor.add(secretValues(v));
  if (secrets.files.length || Object.keys(secrets.env).length) {
    emit('factory', { type: 'log', level: 'info', text: `Project secrets: ${describeSecrets(secrets)}.` });
  }
  return secrets;
}

export function loadMcp({ config, redactor }: Deps, repo: RepoConfig, step: PipelineStep, agent: Agent, emit: Emit) {
  const mcp = agent.usesWorkspaceInputs ? resolveStepMcp(config, repo, step) : NO_MCP;
  for (const v of Object.values(mcp.env)) redactor.add(secretValues(v));
  if (mcp.servers.length) emit('factory', { type: 'log', level: 'info', text: describeMcp(mcp) });
  for (const name of mcp.skipped) {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: `MCP server ${name} is skipped: the repository does not grant it.`,
    });
  }
  return mcp;
}

export async function sendComments(
  { store, translators }: Deps,
  { input, base, repo }: RunContext,
  emit: Emit,
): Promise<CollectedInputs['comments']> {
  const { taskId, runId, step } = base;
  if (!writesSpec(step.role) || !['revise', 'replan'].includes(specModeOf(input) ?? '')) return [];
  await retryCommentTranslations(store, translators?.forRepo(repo.repo) ?? null, taskId, emit);
  const comments = await store.comments.openComments(taskId);
  await store.comments.markCommentsSent(
    comments.map((c) => c.id),
    runId,
  );
  return comments;
}

export async function collectInputs(
  deps: Deps,
  run: RunContext,
  baseSha: string | null,
  comments: CollectedInputs['comments'],
): Promise<CollectedInputs> {
  const { store } = deps;
  const { input, base } = run;
  const { taskId, step } = base;
  const rules = ROLE_INPUTS[step.role];
  const checkpoint = await store.runs.latestCheckpoint(taskId);
  const lastSpec = (await store.spec.listSpecVersions(taskId)).at(-1) ?? null;
  const spec = rules.spec(input) ? lastSpec : null;
  const problem = rules.problem(input) ? ((await store.spec.latestProblem(taskId))?.content ?? null) : null;
  const specBase =
    rules.specBase(input) && spec && lastSpec?.baseSha && baseSha && lastSpec.baseSha !== baseSha
      ? { old: lastSpec.baseSha, current: baseSha }
      : null;
  const stored = (await store.tasks.getTaskExtra(taskId)).pipeline;
  const check = rules.check(input) ? storedCheck(stored, (isCodeInput(input) ? input.check : null) ?? null) : null;
  const prepare = rules.prepare(input) ? (stored?.prepare ?? null) : null;
  const prRound = input.prRound ?? 0;
  const prReview = rules.prReview(input) && prRound ? await store.prs.prReviewInput(taskId, prRound) : null;
  const prTests = rules.prTests(input) && prRound ? prTestCases(await store.prs.prReviewInput(taskId, prRound)) : [];
  const ciFailures = rules.ciFailures(input) && prReview ? await store.prs.prRoundCiFailures(taskId, prRound) : null;
  const epic = rules.epic(input) ? await epicContext(deps, run.task) : null;
  const withSelection = stored ? resolvePipeline(stored).withSelection : 'all';
  return {
    checkpoint,
    spec,
    comments,
    problem,
    specBase,
    check,
    prepare,
    prReview,
    ciFailures,
    prTests,
    epic,
    withSelection,
  };
}

export function describeInput(parts: string[]): string {
  return `Input: ${parts.join(', ')}.`;
}

export function inputParts(
  c: {
    checkpoint: { version: number } | null;
    spec: { version: number } | null;
    comments: unknown[];
    problem: string | null;
    specBase: { old: string } | null;
    check: Pick<PipelineCheck, 'source' | 'sha'> | null;
    prepare: Pick<PipelineCheck, 'source' | 'sha'> | null;
    prReview?: { comments: unknown[] } | null;
    ciFailures?: string | null;
    prTests?: unknown[];
    epic?: { stories: unknown[] } | null;
    attachments?: Pick<IssueAttachments, 'total' | 'missing'> | null;
  },
  input: { findings: unknown[]; instruction?: string | null },
): string[] {
  return [
    'issue text',
    ...(c.attachments?.total
      ? [
          `${c.attachments.total} attachments${c.attachments.missing ? ` (${c.attachments.missing} not available)` : ''}`,
        ]
      : []),
    c.checkpoint ? `checkpoint v${c.checkpoint.version}` : 'no checkpoint',
    c.spec ? `spec v${c.spec.version}` : 'no spec',
    ...(input.findings.length ? [`${input.findings.length} findings`] : []),
    ...(c.comments.length ? [`${c.comments.length} comments`] : []),
    ...(c.problem ? ['problem report'] : []),
    ...(input.instruction ? ['instruction of a person'] : []),
    ...(c.prReview ? [`PR review with ${c.prReview.comments.length} threads`] : []),
    ...(c.prTests?.length ? [`${c.prTests.length} tests of the PR review`] : []),
    ...(c.ciFailures ? ['CI failures'] : []),
    ...(c.epic ? [`epic with ${c.epic.stories.length} stories`] : []),
    ...(c.check ? [`check (${scriptRef(c.check)})`] : []),
    ...(c.prepare ? [`prepare (${scriptRef(c.prepare)})`] : []),
    ...(c.specBase ? [`base moved from ${shortSha(c.specBase.old)}`] : []),
  ];
}

export function buildAgentInput(
  run: RunContext,
  c: CollectedInputs,
  secrets: AgentInput['secrets'],
  mcp: StepMcp,
  repository: RepositoryInput | undefined,
  attachments: IssueAttachments | null = null,
): AgentInput {
  return {
    ...run.base,
    ...(attachments?.total
      ? { issue: attachments.issue, issueAttachments: { files: attachments.files, unshown: attachments.unshown } }
      : {}),
    checkpoint: c.checkpoint?.content ?? null,
    findings: run.input.findings,
    spec: c.spec?.content ?? null,
    comments: c.comments.map((x) => ({ id: x.id, blockText: x.blockText, body: x.body, author: x.author })),
    problem: c.problem,
    specBase: c.specBase,
    instruction: instructionOf(run.input),
    check: c.check ? { script: c.check.script } : null,
    prepare: run.agent.usesWorkspaceInputs ? c.prepare : null,
    prReview: c.prReview,
    ciFailures: c.ciFailures,
    prTests: c.prTests,
    epic: c.epic,
    ...(specModeOf(run.input) === 'split' ? { splitCheck: true } : {}),
    ...(isCodeInput(run.input) && run.input.mergeBase ? { mergeBase: true } : {}),
    secrets,
    mcp,
    repository,
    withSelection: c.withSelection,
  };
}
