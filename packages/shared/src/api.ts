import type { EpicDto, EpicPlan, EpicStory, StoryRefDto } from './epic';
import type { Finding, Usage } from './events';
import type { Pipeline, StepRole } from './pipeline';
import type {
  MermaidError,
  SpecAnswer,
  SpecApprovalKind,
  SpecProblemAction,
  SpecQuestion,
  TranslationLang,
} from './spec';
import type { RunState, TaskState } from './states';
import type { PrRoute, PrRouteOverride, TriageKind } from './triage';

/** "epic": the issue has the epic label. "story": a part of an epic, with no issue of its own. */
export type TaskKind = 'task' | 'epic' | 'story';

export interface TaskDto {
  id: number;
  kind: TaskKind;
  /** The epic of a story. */
  epicId: number | null;
  /** Empty for a task and an epic. */
  storyKey: string;
  /** What the board needs to tell why a queued story waits. null for a task, an epic, and a story with no plan story. */
  storyPlan: { dependsOn: string[]; areas: string[]; skipped: boolean } | null;
  repo: string;
  /** A story has the issue number of its epic. */
  issueNumber: number;
  title: string;
  issueUrl: string;
  workflowId: string;
  state: TaskState;
  step: string | null;
  /** The last working state before failed, stopped or cancelled. The board takes the stage from it. */
  stepState: TaskState | null;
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
  /** "No runners (labels: ...)" while the active run waits for a runner that matches its repository. */
  activeRunWaitingFor: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** For example factory/14. null before the first code step. */
  branch: string | null;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  /** The PR of the main repository is not here. It is in prNumber and prUrl. */
  withPrs: WithPrDto[];
  /** The label that the factory set last, not the label that GitHub shows now. */
  statusLabel: string | null;
  /** The time of the label "factory" on the issue, from GitHub. null if the factory did not read it yet. */
  labeledAt: string | null;
  /** The factory follows the PR of the main repository after pr_ready until it merges or closes. */
  prMergedAt: string | null;
  /** Closed with no merge. */
  prClosedAt: string | null;
  /** The number of rework rounds after a "Request changes" review of the PR. 0 before the first one. */
  prRound: number;
  /** The base branch that the PR of the main repository has a conflict with. Always null outside pr_ready. */
  prConflictBase: string | null;
}

/** GET /api/tasks/finished. The counts are top rows (a task or an epic) that match the repository and the text. */
export interface FinishedTasksDto {
  /** The top tasks of the page in board order, then all stories of the epics on the page. */
  tasks: TaskDto[];
  done: number;
  cancelled: number;
  /** All tasks that the user can see, with no filter. */
  total: number;
}

export interface WithPrDto {
  repo: string;
  number: number;
  url: string;
}

export interface RunDto {
  id: string;
  taskId: number;
  step: string;
  role: StepRole;
  round: number;
  /** 0 before the first "Request changes" review of the PR. */
  prRound: number;
  attempt: number;
  agent: string;
  /** null for a run from before the levels. */
  modelTier: string | null;
  /**
   * The model of the run. At the start it is the name from factory.yaml, for example "opus".
   * When the agent reports the model, it is the full model ID. null: the default model of the agent, or not known.
   */
  model: string | null;
  runner: string | null;
  waitingFor: string | null;
  state: RunState;
  summary: string | null;
  error: string | null;
  findings: Finding[];
  /** Code and QA runs: /work/out/evidence.md of the agent, for example a table of checks. The PR shows it. */
  evidence: string | null;
  usage: Usage;
  startedAt: string;
  finishedAt: string | null;
}

export type SpecCommentState = 'open' | 'answered' | 'resolved';

/** `blockId` is empty for a comment on the whole spec. */
export interface SpecCommentDto {
  id: number;
  version: number;
  blockId: string;
  blockText: string;
  body: string;
  /** The Russian text that the person wrote. Null: the comment has one text only. */
  bodyOriginal: string | null;
  /** False: `body` is still Russian, because the translation failed. */
  translated: boolean;
  /** "you" in the login mode "none", or "factory" for an automatic comment. */
  author: string;
  state: SpecCommentState;
  reply: string | null;
  /** The spec version that the agent wrote with the reply. */
  replyVersion: number | null;
  createdAt: string;
  /** The request user wrote the comment. The identity itself does not go to the browser. */
  mine: boolean;
}

export const isGeneralComment = (c: Pick<SpecCommentDto, 'blockId'>): boolean => c.blockId === '';

export interface SpecVersionDto {
  version: number;
  content: string;
  /** The commit of the default branch that the agent examined. null for the simulated agent. */
  baseSha: string | null;
  runId: string;
  createdAt: string;
  mermaidErrors: MermaidError[];
  /** null: the agent wrote no correct questions file, or the version is from before the questions. */
  questions: SpecQuestion[] | null;
  answers: SpecAnswer[];
  /** The plan step of an epic: the stories of this version. */
  plan: EpicPlan | null;
}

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
  approvedSpec: {
    version: number;
    path: string;
    sha: string;
    by: SpecApprovalKind | null;
    userName: string | null;
  } | null;
  /** The "Request changes" reviews of the PR that started a rework round. */
  prReviews: PrReviewDto[];
  prRounds: PrRoundDto[];
  epic: EpicDto | null;
  story: (StoryRefDto & { plan: EpicStory }) | null;
}

export interface PrRoundDto {
  prRound: number;
  /** null: the triage did not end yet. */
  route: PrRoute | null;
  override: PrRouteOverride | null;
}

/** null: the triage did not classify the remark, for example with the override "spec". */
interface TriageDto {
  kind: TriageKind | null;
  kindReason: string | null;
}

/** A GitHub review with the state "Request changes". */
export interface PrReviewDto extends TriageDto {
  /** The GitHub ID of the review. */
  id: number;
  /** The answer of the triage to a "no_change" review text. The comment of the PR round shows it. */
  reply: string | null;
  prRound: number;
  author: string;
  body: string;
  url: string | null;
  submittedAt: string | null;
  comments: PrReviewCommentDto[];
}

interface PrReviewCommentDto extends TriageDto {
  /** The GitHub ID of the first comment of the thread. The reply goes to this thread. */
  id: number;
  path: string | null;
  line: number | null;
  author: string;
  body: string;
  /** True for an open thread of an earlier review. */
  earlier: boolean;
  /** The reply of the code agent, or of the triage for a "no_change" thread. null: no reply yet. */
  reply: string | null;
  repliedAt: string | null;
}

export interface TaskStateDto {
  id: number;
  repo: string;
  issueNumber: number;
  state: TaskState;
  label: string;
  step: string | null;
  updatedAt: string;
}

export type RunnerPowerState = 'stopped' | 'starting' | 'ready' | 'stopping';

export interface RunnerDto {
  name: string;
  type: string;
  host: string;
  slots: number;
  /** The configured labels. The name of the runner is also a label, but it is not in this list. */
  labels: string[];
  busy: number;
  state: 'online' | 'offline';
  lastSeenAt: string | null;
  activeRuns: { runId: string; taskId: number; step: string }[];
  power: { state: RunnerPowerState; lastStartedAt: string | null; lastStoppedAt: string | null } | null;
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
  /** The runner labels. A run uses only a runner that has all of them. */
  runsOn: string[];
  /** The names of the runners that match the labels. The type of the agent is not checked. */
  runners: string[];
  /** "token <variable>" or "app <name>". */
  auth: string;
  /** All variables of the access are set. */
  authPresent: boolean;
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

export interface MeDto {
  mode: 'none' | 'oidc';
  user: { providerId: string; name: string; email: string | null } | null;
  admin: boolean;
  repos: Record<string, 'viewer' | 'approver'>;
}

export type StreamMessage = { type: 'tasks' } | { type: 'runners' } | { type: 'repositories' };

/** null values when the list is empty. */
export interface TimeStats {
  count: number;
  medianMs: number | null;
  maxMs: number | null;
}

export interface ReportTaskRef {
  taskId: number;
  repo: string;
  issueNumber: number;
  title: string;
}

/** A merged PR. leadMs is from the label to the merge. */
export interface LeadTimeRow extends ReportTaskRef {
  prNumber: number | null;
  prUrl: string | null;
  mergedAt: string;
  leadMs: number;
  /** From the label to the state pr_ready. null if the state log has no pr_ready. */
  toPrMs: number | null;
  /** From the state pr_ready to the merge. */
  prWaitMs: number | null;
}

/**
 * The parts of the lead time, by the state of the task. The first parts are the work of the factory, the last parts
 * wait for a person.
 */
export const LEAD_STAGES = ['queue', 'spec', 'code', 'spec_review', 'blocked', 'pr_review'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_STAGE_TITLES: Record<LeadStage, string> = {
  queue: 'Queue',
  spec: 'Spec',
  code: 'Code, review & QA',
  spec_review: 'Spec review',
  blocked: 'Blocked',
  pr_review: 'PR review',
};

/** The medians of the PRs that merged in one bucket. A bucket with no merge has the count 0 and no times. */
export interface LeadTrendPoint {
  start: string;
  count: number;
  leadMs: number | null;
  toPrMs: number | null;
  prWaitMs: number | null;
}

export const REWORK_CAUSES = ['request_changes', 'spec_change', 'pr_review', 'retry_failed'] as const;
export type ReworkCause = (typeof REWORK_CAUSES)[number];

export const REWORK_CAUSE_TITLES: Record<ReworkCause, string> = {
  request_changes: 'Request changes',
  spec_change: 'Change the spec',
  pr_review: 'PR review',
  retry_failed: 'Retry after failed',
};

export const SPEC_APPROVAL_KINDS = [
  'person',
  'no_questions',
  'timeout',
  'auto',
] as const satisfies readonly SpecApprovalKind[];

export const SPEC_APPROVAL_TITLES: Record<SpecApprovalKind, { title: string }> = {
  person: { title: 'Approved by a person' },
  no_questions: { title: 'No open questions' },
  timeout: { title: 'Questions timeout' },
  auto: { title: 'Mode "auto"' },
};

export interface FlowReportDto {
  /** null: all repositories. */
  repo: string | null;
  from: string;
  to: string;
  /** The text of the start of the period: the "from" of the request or reports.defaultFrom. */
  fromText: string;
  /** The first entry of the state log. The spec facts and the stages have no data before this time. */
  stateLogSince: string | null;
  leadTime: {
    /** The PRs that merged in the period. */
    stats: TimeStats;
    toPr: TimeStats;
    prWait: TimeStats;
    /** The PRs that closed with no merge in the period. They are not in the lead time. */
    closedUnmerged: number;
    /** The PRs that the factory follows now: open, not merged, not closed. */
    openPrs: number;
    /** The longest lead times, to find the cause of a peak. */
    slowest: LeadTimeRow[];
    /** Buckets of the same length from the start of the period: 1 day, 7 days, or 30 days. */
    trend: { bucketDays: number; points: LeadTrendPoint[] };
    /**
     * The sum of the time in each stage, for the merged tasks with a full state log. A task from before the log has no
     * stages.
     */
    stages: { tasks: number; totalMs: Record<LeadStage, number> };
  };
  /** The tasks of the lead time: how often a person had to take part. */
  automation: {
    /** The approvals of the last spec version. "unknown": an approval from before this field. */
    specApprovals: Record<SpecApprovalKind | 'unknown', number>;
    /** The PR rounds of each task. */
    prRounds: { median: number | null; max: number | null; tasksWithRounds: number };
  };
  specReview: {
    /** The waits that ended in the period. */
    stats: TimeStats;
    waitingNow: number;
    longestWaitMs: number | null;
  };
  rework: {
    totals: Record<ReworkCause, number>;
    /** The tasks with one or more spec runs in the period. */
    tasksWithSpecRuns: number;
    tasksWithRework: number;
  };
  cost: {
    /** All runs that started in the period, also the runs of tasks with no merge. */
    spendUsd: number;
    /** The cost of each merged task, with the runs of its stories. */
    perMergedPr: { medianUsd: number | null; maxUsd: number | null; totalUsd: number };
  };
}

export type OkDto = { ok: true };

export interface NewCommentRequest {
  version: number;
  blockId: string;
  body: string;
  bodyOriginal?: string;
  translated?: boolean;
}

export interface TranslateCommentRequest {
  text: string;
}

export interface TranslateCommentResponse {
  text: string;
}

export interface AnswerQuestionsRequest {
  version: number;
  answers: { questionId: string; choice: number | null; text?: string }[];
}

export interface SpecTranslationDto {
  version: number;
  lang: TranslationLang;
  /** The hash of the English text (`textHash()`) to the translated text. */
  translations: Record<string, string>;
}

/**
 * The decisions of a person about an epic. "skip": the dependent stories can start. "restart": a new workflow of a
 * story that ended with no merge. "retry_sync": a person fixed the conflict of the sync. "resolve_sync": a sync story
 * merges the default branch. "replan": a new plan version for the stories that did not start.
 */
export const EPIC_ACTIONS = ['skip', 'restart', 'retry_sync', 'resolve_sync', 'replan'] as const;
export type EpicAction = (typeof EPIC_ACTIONS)[number];
