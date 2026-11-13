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
}

/**
 * A coding agent. Claude Code is the first real implementation (stage 2).
 * The agent copies its input into the workspace, runs there, and copies the result out.
 */
export interface Agent {
  readonly id: string;
  run(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
}
