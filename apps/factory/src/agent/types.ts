import {
  type Emit,
  type EventBody,
  type Finding,
  type ModelTier,
  type ResolvedStep,
  type RunOutcome,
  type RunState,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { EpicPlan } from '@ai-factory/shared';
import type { IssueSnapshot } from '../domain/issue';
import type { PrReviewInput, PrTestCase, TriageResult } from '../domain/pr';
import type { FileBundle, Runner, Workspace } from '../runner/types';
import type { StepSecrets } from '../secrets';

/** The step name of the sync with the base branch before a push: the run records and FACTORY_STEP. */
export const SYNC_STEP = 'sync';

export interface RepositoryInput {
  /** A git bundle, so the container needs no GitHub token. It has the full history of the base branch and of the task branch, if it exists. */
  bundle: Uint8Array;
  defaultBranch: string;
  baseSha: string;
  /** For example factory/14. */
  branch: string;
  /** The commit of the task branch before the run. null: the branch does not exist yet. */
  branchTip: string | null;
  /** A story: the default branch of the repository, also in the bundle. Its base branch is the epic branch. */
  mainBranch?: string | null;
  gitAuthor: { name: string; email: string };
  /** Each one is a checkout in /work/repo/<path> on the same task branch. */
  with: WithCheckoutInput[];
}

export interface WithCheckoutInput {
  /** owner/name */
  repo: string;
  /** The folder in /work/repo. */
  path: string;
  bundle: Uint8Array;
  defaultBranch: string;
  baseSha: string;
  /** null: the task branch does not exist yet. */
  branchTip: string | null;
}

export interface AgentInput {
  taskId: number;
  runId: string;
  step: ResolvedStep;
  /** The fix round. 0 is the first code step. */
  round: number;
  /** From 1. */
  attempt: number;
  previousOutcomes: RunState[];
  issue: IssueSnapshot;
  /** The notes of the last successful run. The factory does not read the content. */
  checkpoint: Uint8Array | null;
  /** The blocking findings of the last review round. Only the code step gets them. */
  findings: Finding[];
  /** null before the spec step. */
  spec: string | null;
  /** Spec step: the open review comments. */
  comments: { id: number; blockText: string; body: string; author: string }[];
  /** Spec step: the problem report of "Change the spec". */
  problem: string | null;
  /** Spec step: the commit of the last spec version and the current base commit, if they are different. */
  specBase: { old: string; current: string } | null;
  /** Code step: the instruction of a person after "Continue". */
  instruction: string | null;
  /**
   * The "Request changes" review of the PR: for the triage, for the spec run of the route "spec",
   * and for the first code run of a PR round.
   */
  prReview?: PrReviewInput | null;
  /** QA step of a PR round: the remarks of the kind "test". Each one is a required test case. */
  prTests?: PrTestCase[] | null;
  /** Plan step of a task with epic.autoSplit: one story keeps the task a task. */
  splitCheck?: boolean;
  /** Code step of a conflict round. */
  mergeBase?: boolean;
  /** A story, and a plan run after the start of the epic: the plan and the state of each story. */
  epic?: unknown;
  /** Code step: the check of the project. The agent can run it. The factory runs its own copy after the run. */
  check: { script: string } | null;
  /** It runs after the repository setup, before the agent. */
  prepare: { script: string; source: string; maxSeconds: number } | null;
  /** The prepare script and the agent get them. Empty for the spec step. */
  secrets?: StepSecrets;
  /** Only for agents with usesRepository. */
  repository?: RepositoryInput;
}

export interface AgentContext {
  runner: Runner;
  workspace: Workspace;
  emit: Emit;
  /** The factory aborts the signal after "Stop", a limit, or a worker shutdown. */
  signal: AbortSignal;
}

export interface AgentResult {
  outcome: RunOutcome;
  summary: string;
  /** null keeps the last checkpoint. */
  checkpoint: Uint8Array | null;
  /** Result files, for example spec.md. */
  outputs: FileBundle;
  findings: Finding[];
  usage: Usage;
  /** The model that the agent reports, for example "claude-opus-5-5". Empty: not known. */
  model?: string;
  error?: string;
  /** Only the new commits of the task branch. */
  branchBundle?: Uint8Array;
  /** The new commits in the "with" repositories, by owner/name. */
  withBundles?: Record<string, Uint8Array>;
  /** Spec step: one reply for each review comment. Code step of a PR round: one reply for each review thread. */
  replies?: { id: number; reply: string }[];
  /** Code step with the outcome "blocked": the problem report. */
  problem?: string;
  /** Triage step. The factory gives the kind "code" to a remark that it does not contain. */
  triage?: TriageResult;
  /** Plan step: the stories of plan.json. The factory checks them before it saves the plan. */
  plan?: EpicPlan;
}

export function failedResult(
  error: string,
  opts: { summary?: string; usage?: Usage; outputs?: FileBundle; model?: string } = {},
): AgentResult {
  return {
    outcome: 'failed',
    summary: opts.summary ?? 'The agent run failed.',
    error,
    checkpoint: null,
    outputs: opts.outputs ?? {},
    findings: [],
    usage: opts.usage ?? ZERO_USAGE,
    model: opts.model,
  };
}

export interface Agent {
  readonly id: string;
  /** The run goes only to a runner of this type. null: any runner. */
  readonly requiredRunnerType: 'docker' | null;
  /** true: the factory gives the agent the repository as a bundle, and commitSpec commits the spec to the task branch. */
  readonly usesRepository: boolean;
  /** true: the factory loads the project secrets and gives the prepare script. */
  readonly usesWorkspaceInputs: boolean;
  /** Old name. Use the three fields above. */
  readonly needsRepository?: boolean;
  /** The container image when the repository has no environment in factory.yaml. */
  readonly defaultImage: string;
  /** null: the agent uses its default model. */
  modelFor(tier: ModelTier): string | null;
  run(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
  /**
   * The check of a merge commit of the sync before a push: the setup and the prepare script run, then it ends.
   * No agent process, no finish.sh. The prepare script gets FACTORY_STEP=sync.
   * An agent without it gets run().
   */
  prepareForCheck?(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
}

export function agentTraits(agent: Partial<Agent>): {
  requiredRunnerType: 'docker' | null;
  usesRepository: boolean;
  usesWorkspaceInputs: boolean;
} {
  // The agents of .ai-factory/gates/harness.ts (a person changes that file) still declare only needsRepository.
  const legacy = agent.needsRepository === true;
  let requiredRunnerType: 'docker' | null = legacy ? 'docker' : null;
  if (agent.requiredRunnerType !== undefined) requiredRunnerType = agent.requiredRunnerType;
  return {
    requiredRunnerType,
    usesRepository: agent.usesRepository ?? legacy,
    usesWorkspaceInputs: agent.usesWorkspaceInputs ?? legacy,
  };
}

export interface AgentStreamResult {
  isError: boolean;
  /** A short error kind or an exit code. */
  subtype: string;
  /** The last answer of the agent, or the error message. */
  text: string;
}

export interface AgentStream {
  push(line: string): EventBody[];
  readonly result: AgentStreamResult | null;
  readonly model: string | null;
  usage(): Usage;
}
