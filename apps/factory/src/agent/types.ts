import type { Emit, Finding, PipelineStep, RunOutcome, RunState, Usage } from '@ai-factory/shared';
import type { FileBundle, Runner, Workspace } from '../runner/types';

/** The issue text that one run used. The factory saves it with the run. */
export interface IssueSnapshot {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  comments: { author: string; body: string; createdAt: string }[];
  readAt: string;
}

/** The repository of the task. The factory gives it as a git bundle, so the container needs no GitHub token. */
export interface RepositoryInput {
  /** The full history of the base branch and of the task branch, if it exists. */
  bundle: Uint8Array;
  defaultBranch: string;
  /** The commit of the base branch that this run uses. */
  baseSha: string;
  /** The task branch, for example factory/14. */
  branch: string;
  /** The commit of the task branch before the run, or null if the branch does not exist yet. */
  branchTip: string | null;
  gitAuthor: { name: string; email: string };
}

export interface AgentInput {
  taskId: number;
  runId: string;
  step: PipelineStep;
  /** The fix round. 0 is the first code step. */
  round: number;
  /** The number of this run for the step, from 1. */
  attempt: number;
  /** The states of the earlier runs of this step. A retry can use it. */
  previousOutcomes: RunState[];
  issue: IssueSnapshot;
  /** The notes of the last successful run. The factory does not read the content. */
  checkpoint: Uint8Array | null;
  /** The blocking findings of the last review round. Only the code step gets them. */
  findings: Finding[];
  /** The last spec version, or null before the spec step. */
  spec: string | null;
  /** Spec step: the open review comments. */
  comments: { id: number; blockText: string; body: string; author: string }[];
  /** Spec step: the problem report of "Change the spec". */
  problem: string | null;
  /** Spec step: the commit of the last spec version and the current base commit, if they are different. */
  specBase: { old: string; current: string } | null;
  /** Code step: the instruction of a person after "Continue". */
  instruction: string | null;
  /** Code step: the check of the project. The agent can run it. The factory runs its own copy after the run. */
  check: { script: string } | null;
  /** Only for agents with needsRepository. */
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
  /** The new checkpoint. null keeps the last checkpoint. */
  checkpoint: Uint8Array | null;
  /** Result files, for example spec.md. */
  outputs: FileBundle;
  findings: Finding[];
  usage: Usage;
  error?: string;
  /** The new commits of the task branch as a git bundle. The factory imports them. */
  branchBundle?: Uint8Array;
  /** Spec step: one reply for each review comment. */
  replies?: { id: number; reply: string }[];
  /** Code step with the outcome "blocked": the problem report. */
  problem?: string;
}

/**
 * A coding agent. Claude Code is the first real implementation.
 * The agent copies its input into the workspace, runs there, and copies the result out.
 */
export interface Agent {
  readonly id: string;
  /** true: the factory gives the agent the repository as a bundle. */
  readonly needsRepository: boolean;
  /** The container image when the repository has no environment in factory.yaml. */
  readonly defaultImage: string;
  run(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
}
