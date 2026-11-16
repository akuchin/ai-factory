import type { Finding, Usage } from './events';
import type { Pipeline } from './pipeline';
import type { RunState, TaskState } from './states';

export interface TaskDto {
  id: number;
  repo: string;
  issueNumber: number;
  title: string;
  issueUrl: string;
  workflowId: string;
  state: TaskState;
  step: string | null;
  round: number;
  note: string | null;
  error: string | null;
  labelPresent: boolean;
  costUsd: number;
  runMs: number;
  inputTokens: number;
  outputTokens: number;
  activeRunId: string | null;
  activeRunStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** The task branch, for example factory/14. null before the first code step. */
  branch: string | null;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  /** The PRs in the "with" repositories of the task. The PR of the main repository is in prNumber and prUrl. */
  withPrs: WithPrDto[];
  /** The status label that the factory set on the issue last. */
  statusLabel: string | null;
  /** The time of the label "factory" on the issue, from GitHub. null if the factory did not read it yet. */
  labeledAt: string | null;
  /** The factory follows the PR of the main repository after pr_ready until it merges or closes. */
  prMergedAt: string | null;
  /** The time when the PR closed with no merge. */
  prClosedAt: string | null;
}

/** A PR in a "with" repository of a task. */
export interface WithPrDto {
  repo: string;
  number: number;
  url: string;
}

export interface RunDto {
  id: string;
  taskId: number;
  step: string;
  role: string;
  round: number;
  attempt: number;
  agent: string;
  /** The model level of the step. null for a run from before the levels. */
  modelTier: string | null;
  /**
   * The model of the run. At the start it is the name from factory.yaml, for example "opus".
   * When the agent reports the model, it is the full model ID. null: the default model of the agent, or not known.
   */
  model: string | null;
  runner: string | null;
  state: RunState;
  summary: string | null;
  error: string | null;
  findings: Finding[];
  /**
   * Code and QA runs: the evidence of the agent (/work/out/evidence.md), for example a table of checks. The PR shows
   * it.
   */
  evidence: string | null;
  usage: Usage;
  startedAt: string;
  finishedAt: string | null;
}

export type SpecCommentState = 'open' | 'answered' | 'resolved';

/** A comment on one Markdown block of one spec version, or on the whole spec when `blockId` is empty. */
export interface SpecCommentDto {
  id: number;
  version: number;
  blockId: string;
  blockText: string;
  body: string;
  /** "you" in the login mode "none", or "factory" for an automatic comment. */
  author: string;
  state: SpecCommentState;
  reply: string | null;
  /** The spec version that the agent wrote with the reply. */
  replyVersion: number | null;
  createdAt: string;
}

/** A general comment belongs to the whole spec. It has an empty block ID and an empty block text. */
export const isGeneralComment = (c: Pick<SpecCommentDto, 'blockId'>): boolean => c.blockId === '';

export interface SpecVersionDto {
  version: number;
  content: string;
  /** The commit of the default branch that the agent examined. null for the simulated agent. */
  baseSha: string | null;
  runId: string;
  createdAt: string;
  /** The Mermaid errors that the factory found in this version. */
  mermaidErrors: MermaidError[];
}

export interface MermaidError {
  /** The block ID of the diagram. */
  blockId: string;
  /** The number of the diagram in the spec, from 1. */
  index: number;
  message: string;
}

export type SpecProblemAction = 'change_spec' | 'continue' | 'cancel';

/** The report of a code run with the outcome "blocked". */
export interface SpecProblemDto {
  id: number;
  runId: string;
  content: string;
  action: SpecProblemAction | null;
  instruction: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** The task branch and the PR in a "with" repository of a task. */
export interface TaskRepoDto {
  repo: string;
  branch: string;
  headSha: string;
  prNumber: number | null;
  prUrl: string | null;
}

export interface TaskDetailDto extends TaskDto {
  /** The "with" repositories in which the task has a branch. The main repository is in the fields of TaskDto. */
  withRepos: TaskRepoDto[];
  runs: RunDto[];
  checkpointVersion: number;
  /** The last spec version. */
  spec: { version: number; content: string } | null;
  specVersions: SpecVersionDto[];
  comments: SpecCommentDto[];
  problems: SpecProblemDto[];
  /** The pipeline of the task. null before the first activity reads it. */
  pipeline: Pipeline | null;
  /** The number of returns to "needs_spec_change" that changed the spec. */
  specChanges: number;
  /** The approved version that the factory committed to the task branch. */
  approvedSpec: { version: number; path: string; sha: string } | null;
}

/** The small state answer for status badges and other tools. */
export interface TaskStateDto {
  id: number;
  repo: string;
  issueNumber: number;
  state: TaskState;
  label: string;
  step: string | null;
  updatedAt: string;
}

export interface RunnerDto {
  name: string;
  type: string;
  host: string;
  slots: number;
  busy: number;
  state: 'online' | 'offline';
  lastSeenAt: string | null;
  activeRuns: { runId: string; taskId: number; step: string }[];
}

export type CheckStatus = 'ok' | 'fail' | 'note' | 'unknown';

export interface RepoCheck {
  id: 'token_valid' | 'token_access' | 'label_exists' | 'config_folder' | 'with_access';
  title: string;
  status: CheckStatus;
  detail: string;
}

export interface RepositoryDto {
  repo: string;
  label: string;
  tokenEnv: string;
  tokenPresent: boolean;
  checks: RepoCheck[];
  checkedAt: string | null;
  lastPollAt: string | null;
  lastPollError: string | null;
}

export interface UiConfigDto {
  publicUrl: string;
  temporalUiUrl: string;
  temporalNamespace: string;
}

/** Messages on the board stream. */
export type StreamMessage = { type: 'tasks' } | { type: 'runners' } | { type: 'repositories' };

/** The median and the maximum of a list of times. null values when the list is empty. */
export interface TimeStats {
  count: number;
  medianMs: number | null;
  maxMs: number | null;
}

/** A task in a report table. */
export interface ReportTaskRef {
  taskId: number;
  repo: string;
  issueNumber: number;
  title: string;
}

/** A merged PR of a task. The lead time is labeledMs + prWaitMs. */
export interface LeadTimeRow extends ReportTaskRef {
  prNumber: number | null;
  prUrl: string | null;
  labeledAt: string;
  prReadyAt: string | null;
  mergedAt: string;
  leadMs: number;
  /** From the label to the state pr_ready. null if the state log has no pr_ready. */
  toPrMs: number | null;
  /** From the state pr_ready to the merge. */
  prWaitMs: number | null;
}

/** A PR that closed with no merge. */
export interface ClosedPrRow extends ReportTaskRef {
  prNumber: number | null;
  prUrl: string | null;
  closedAt: string;
}

export const REWORK_CAUSES = ['request_changes', 'spec_change', 'retry_failed'] as const;
export type ReworkCause = (typeof REWORK_CAUSES)[number];

export const REWORK_CAUSE_TITLES: Record<ReworkCause, string> = {
  request_changes: 'Request changes',
  spec_change: 'Change the spec',
  retry_failed: 'Retry after failed',
};

export interface ReworkRow extends ReportTaskRef {
  counts: Record<ReworkCause, number>;
  total: number;
}

/** The process facts of the factory for one period. */
export interface FlowReportDto {
  /** null: all repositories. */
  repo: string | null;
  from: string;
  to: string;
  /** The first entry of the state log. The spec facts have no data before this time. */
  stateLogSince: string | null;
  leadTime: {
    /** The PRs that merged in the period. */
    stats: TimeStats;
    toPr: TimeStats;
    prWait: TimeStats;
    rows: LeadTimeRow[];
    /** The PRs that closed with no merge in the period. They are not in the lead time. */
    closedUnmerged: ClosedPrRow[];
    /** The PRs that the factory follows now: open, not merged, not closed. */
    openPrs: number;
  };
  specReview: {
    /** The waits that ended in the period. */
    stats: TimeStats;
    /** The specs that wait now. */
    waitingNow: (ReportTaskRef & { since: string; waitMs: number })[];
  };
  rework: {
    totals: Record<ReworkCause, number>;
    /** The tasks with one or more spec runs in the period. */
    tasksWithSpecRuns: number;
    /** The tasks with rework in the period, most rework first. */
    rows: ReworkRow[];
  };
}
