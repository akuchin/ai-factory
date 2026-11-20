import { type Emit, type PipelineCheck, type PipelineStep, shortSha, writesSpec } from '@ai-factory/shared';
import { type Agent, type AgentInput, agentTraits, type RepositoryInput, type WithCheckoutInput } from '../agent/types';
import type { RepoConfig } from '../config';
import { branchOf } from '../domain/branches';
import type { PrReviewInput, PrTestCase } from '../domain/pr';
import type { Task } from '../domain/task';
import { type MirrorRepo, originRef } from '../git/mirror';
import { describeSecrets, NO_SECRETS, resolveStepSecrets, secretValues } from '../secrets';
import { baseOf, dec, type Deps, type SpecMode, type StepInput, taskSettings } from './deps';
import { isCodeInput, isPlanInput, isSpecInput } from './step-roles';

export const specModeOf = (input: StepInput): SpecMode | undefined => (isSpecInput(input) ? input.specMode : undefined);

const instructionOf = (input: StepInput): string | null =>
  (isCodeInput(input) || isPlanInput(input) ? input.instruction : null) ?? null;
import { retryCommentTranslations } from '../translation/comments';
import { prTestCases } from './pr-review';
import { type EpicContext, epicContext } from './story';

export interface RunContext {
  input: StepInput;
  task: Task;
  repo: RepoConfig;
  agent: Agent;
  base: Pick<AgentInput, 'taskId' | 'runId' | 'step' | 'round' | 'attempt' | 'previousOutcomes' | 'issue'>;
  modelTier: NonNullable<PipelineStep['model']>;
  model: string | null;
}

export interface CollectedInputs {
  checkpoint: { version: number; content: Uint8Array } | null;
  spec: { version: number; content: string } | null;
  comments: { id: number; blockText: string; body: string; author: string }[];
  problem: string | null;
  specBase: { old: string; current: string } | null;
  check: PipelineCheck | null;
  prepare: AgentInput['prepare'];
  prReview: PrReviewInput | null;
  prTests: PrTestCase[];
  epic: EpicContext | null;
}

/** "main at abc1234, branch factory/5 (new). Bundle: 1.2 MB." */
function describeCheckout(
  f: { defaultBranch: string; baseSha: string; tip: string | null; bundle: Uint8Array },
  branch: string,
): string {
  const tip = f.tip ? `at ${shortSha(f.tip)}` : '(new)';
  const mb = (f.bundle.length / 1024 / 1024).toFixed(1);
  return `${f.defaultBranch} at ${shortSha(f.baseSha)}, branch ${branch} ${tip}. Bundle: ${mb} MB.`;
}

/** The container gets only a bundle and no GitHub token. */
export async function prepareRepository(
  deps: Deps,
  repo: RepoConfig,
  task: Task,
  emit: Emit,
): Promise<RepositoryInput> {
  const { mirror } = deps;
  const branch = branchOf(task);
  // defaultBranch of the input is the base branch: the epic branch for a story.
  const bundleFor = async (m: MirrorRepo) => {
    const base = await baseOf(mirror, m, task);
    const { baseBranch: defaultBranch, baseSha } = base;
    const tip = await mirror.tip(m.repo, branch);
    // A story also gets the default branch: a sync story merges it into the epic branch.
    const extra = defaultBranch !== base.defaultBranch ? [originRef(base.defaultBranch)] : [];
    const bundle = await mirror.bundle(m.repo, [
      originRef(defaultBranch),
      ...extra,
      ...(tip ? [`refs/heads/${branch}`] : []),
    ]);
    return { defaultBranch, baseSha, tip, bundle, mainBranch: extra.length ? base.defaultBranch : null };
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
    mainBranch: main.mainBranch,
    gitAuthor: taskSettings(deps, task).gitAuthor,
    with: withCheckouts,
  };
}

/** The factory reads the secrets in each run, so a new file works with no restart. */
export function loadSecrets(
  { config, redactor }: Deps,
  repo: RepoConfig,
  step: PipelineStep,
  agent: Agent,
  emit: Emit,
) {
  const secrets = agentTraits(agent).usesWorkspaceInputs ? resolveStepSecrets(config, repo, step) : NO_SECRETS;
  for (const f of secrets.files) redactor.add(secretValues(dec.decode(f.content)));
  for (const v of Object.values(secrets.env)) redactor.add(secretValues(v));
  if (secrets.files.length || Object.keys(secrets.env).length) {
    emit('factory', { type: 'log', level: 'info', text: `Project secrets: ${describeSecrets(secrets)}.` });
  }
  return secrets;
}

/** It marks the comments as sent. */
export async function collectInputs(
  deps: Deps,
  run: RunContext,
  baseSha: string | null,
  emit: Emit,
): Promise<CollectedInputs> {
  const { store } = deps;
  const { input, base } = run;
  const { taskId, step } = base;
  const checkpoint = await store.latestCheckpoint(taskId);
  const lastSpec = (await store.listSpecVersions(taskId)).at(-1) ?? null;
  // A new spec run gets no spec. A revision gets the last version. Other steps get the approved spec.
  const spec = writesSpec(step.role) && (specModeOf(input) ?? 'new') === 'new' ? null : lastSpec;
  const readsComments = writesSpec(step.role) && (specModeOf(input) === 'revise' || specModeOf(input) === 'replan');
  if (readsComments) await retryCommentTranslations(store, deps.translator, taskId, emit);
  const comments = readsComments ? await store.openComments(taskId) : [];
  await store.markCommentsSent(
    comments.map((c) => c.id),
    base.runId,
  );
  const problem =
    step.role === 'spec' && specModeOf(input) === 'problem'
      ? ((await store.latestProblem(taskId))?.content ?? null)
      : null;
  const specBase =
    writesSpec(step.role) && spec && lastSpec?.baseSha && baseSha && lastSpec.baseSha !== baseSha
      ? { old: lastSpec.baseSha, current: baseSha }
      : null;
  const check = step.role === 'code' ? ((isCodeInput(input) ? input.check : null) ?? null) : null;
  // A task from before the prepare setting has no value.
  const prepare = (await store.getTaskExtra(taskId)).pipeline?.prepare ?? null;
  const prRound = input.prRound ?? 0;
  const wantsReview =
    (isCodeInput(input) && input.prReview) ||
    step.role === 'triage' ||
    (step.role === 'spec' && specModeOf(input) === 'pr_feedback');
  const prReview = wantsReview && prRound ? await store.prReviewInput(taskId, prRound) : null;
  const prTests = step.role === 'qa' && prRound ? prTestCases(await store.prReviewInput(taskId, prRound)) : [];
  // The plan step gets the states only after the start of the epic: for a new plan version.
  const epic = step.role === 'triage' ? null : await epicContext(deps, run.task);
  return { checkpoint, spec, comments, problem, specBase, check, prepare, prReview, prTests, epic };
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
    check: { source: string } | null;
    prepare: { source: string } | null;
    prReview?: { comments: unknown[] } | null;
    prTests?: unknown[];
    epic?: { stories: unknown[] } | null;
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
    ...(c.prReview ? [`PR review with ${c.prReview.comments.length} threads`] : []),
    ...(c.prTests?.length ? [`${c.prTests.length} tests of the PR review`] : []),
    ...(c.epic ? [`epic with ${c.epic.stories.length} stories`] : []),
    ...(c.check ? [`check (${c.check.source})`] : []),
    ...(c.prepare ? [`prepare (${c.prepare.source})`] : []),
    ...(c.specBase ? [`base moved from ${shortSha(c.specBase.old)}`] : []),
  ];
}

export function buildAgentInput(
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
    instruction: instructionOf(run.input),
    check: c.check ? { script: c.check.script } : null,
    prepare: agentTraits(run.agent).usesWorkspaceInputs ? c.prepare : null,
    prReview: c.prReview,
    prTests: c.prTests,
    epic: c.epic,
    ...(specModeOf(run.input) === 'split' ? { splitCheck: true } : {}),
    ...(isCodeInput(run.input) && run.input.mergeBase ? { mergeBase: true } : {}),
    secrets,
    repository,
  };
}
