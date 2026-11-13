import type { Finding, Usage } from './events';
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
  /** The status label that the factory set on the issue last. */
  statusLabel: string | null;
}

export interface RunDto {
  id: string;
  taskId: number;
  step: string;
  role: string;
  round: number;
  attempt: number;
  agent: string;
  runner: string | null;
  state: RunState;
  summary: string | null;
  error: string | null;
  findings: Finding[];
  usage: Usage;
  startedAt: string;
  finishedAt: string | null;
}

export interface TaskDetailDto extends TaskDto {
  runs: RunDto[];
  checkpointVersion: number;
  /** The last spec version. */
  spec: { version: number; content: string } | null;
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
  id: 'token_valid' | 'token_access' | 'label_exists' | 'config_folder';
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
