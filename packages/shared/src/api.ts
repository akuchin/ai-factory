import type { OnboardingReport } from './onboarding';
import type { TrackerKind } from './issue';
import type { EpicDto, EpicPlan, EpicStory, StateLogEntryDto, StoryRefDto } from './epic';
import type { EnvironmentCheckReport } from './environment-check';
import type { Finding, Usage } from './events';
import type { Pipeline, RunKind, StepRole, WithSelection } from './pipeline';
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

export type TaskKind = 'task' | 'epic' | 'story';

export interface TaskDto {
  id: number;
  kind: TaskKind;
  epicId: number | null;
  storyKey: string;
  storyPlan: { dependsOn: string[]; areas: string[]; skipped: boolean } | null;
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
  title: string;
  issueUrl: string;
  workflowId: string;
  state: TaskState;
  step: string | null;
  stepState: TaskState | null;
  round: number;
  note: string | null;
  error: string | null;
  labelPresent: boolean;
  costUsd: number;
  totalCostUsd: number;
  runMs: number;
  inputTokens: number;
  outputTokens: number;
  activeRunId: string | null;
  activeRunStartedAt: string | null;
  activeRunWaitingFor: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  branch: string | null;
  targetBranch: string | null;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  prRepo: string | null;
  withPrs: WithPrDto[];
  statusLabel: string | null;
  labeledAt: string | null;
  prMergedAt: string | null;
  prClosedAt: string | null;
  prRound: number;
  prConflictBase: string | null;
  prChecksFailed: string[] | null;
}

export interface FinishedTasksDto {
  tasks: TaskDto[];
  done: number;
  cancelled: number;
  total: number;
}

export interface WithPrDto {
  repo: string;
  number: number;
  url: string;
}

export interface RunDto {
  neededRepos: string[] | null;
  id: string;
  taskId: number;
  step: string;
  role: StepRole;
  kind: RunKind;
  round: number;
  prRound: number;
  attempt: number;
  agent: string;
  modelTier: string | null;
  model: string | null;
  runner: string | null;
  waitingFor: string | null;
  state: RunState;
  summary: string | null;
  error: string | null;
  findings: Finding[];
  evidence: string | null;
  usage: Usage;
  startedAt: string;
  finishedAt: string | null;
}

export type SpecCommentState = 'open' | 'answered' | 'resolved';

export interface SpecCommentDto {
  id: number;
  version: number;
  blockId: string;
  blockText: string;
  body: string;
  bodyOriginal: string | null;
  lang: string | null;
  translated: boolean;
  author: string;
  state: SpecCommentState;
  reply: string | null;
  replyVersion: number | null;
  createdAt: string;
  mine: boolean;
}

export const isGeneralComment = (c: Pick<SpecCommentDto, 'blockId'>): boolean => c.blockId === '';

export interface SpecVersionDto {
  version: number;
  content: string;
  baseSha: string | null;
  runId: string;
  createdAt: string;
  mermaidErrors: MermaidError[];
  questions: SpecQuestion[] | null;
  answers: SpecAnswer[];
  plan: EpicPlan | null;
  repos: string[] | null;
}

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

export interface WithChoiceDto {
  repo: string;
  path: string;
  always: boolean;
  hasBranch: boolean;
}

export const ATTENTION_REASONS = [
  'failed',
  'blocking_findings',
  'spec_review',
  'spec_questions',
  'needs_spec_change',
  'epic_blocked',
  'stopped',
  'pr_review',
] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

export interface AttentionDto {
  reason: AttentionReason;
  details: string[];
}

export const ATTENTION_TITLES: Record<AttentionReason, string> = {
  failed: 'The task failed',
  blocking_findings: 'The PR has blocking findings',
  spec_review: 'The spec waits for approval',
  spec_questions: 'Spec has open questions',
  needs_spec_change: 'The spec has a blocking problem',
  epic_blocked: 'The epic is blocked',
  stopped: 'The task is stopped',
  pr_review: 'The PR waits for review',
};

export interface TaskDetailDto extends TaskDto {
  attention: AttentionDto | null;
  withRepos: TaskRepoDto[];
  runs: RunDto[];
  checkpointVersion: number;
  spec: { version: number; content: string } | null;
  specVersions: SpecVersionDto[];
  comments: SpecCommentDto[];
  translationLangs: string[];
  problems: SpecProblemDto[];
  pipeline: Pipeline | null;
  specChanges: number;
  withSelection: WithSelection;
  withChoices: WithChoiceDto[];
  selectedRepos: string[] | null;
  approvedSpec: {
    version: number;
    path: string;
    sha: string;
    by: SpecApprovalKind | null;
    userName: string | null;
  } | null;
  prReviews: PrReviewDto[];
  prRounds: PrRoundDto[];
  epic: EpicDto | null;
  story: (StoryRefDto & { plan: EpicStory }) | null;
  history: StateLogEntryDto[];
}

export interface PrRoundDto {
  prRound: number;
  route: PrRoute | null;
  override: PrRouteOverride | null;
  kind: 'review' | 'ci';
  ciFailed: string[];
}

interface TriageDto {
  kind: TriageKind | null;
  kindReason: string | null;
}

export interface PrReviewDto extends TriageDto {
  id: number;
  reply: string | null;
  prRound: number;
  author: string;
  body: string;
  url: string | null;
  submittedAt: string | null;
  comments: PrReviewCommentDto[];
}

interface PrReviewCommentDto extends TriageDto {
  id: number;
  path: string | null;
  line: number | null;
  author: string;
  body: string;
  earlier: boolean;
  reply: string | null;
  repliedAt: string | null;
}

export interface TaskStateDto {
  id: number;
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
  state: TaskState;
  label: string;
  step: string | null;
  updatedAt: string;
}

export type RunnerPowerState = 'stopped' | 'starting' | 'ready' | 'stopping';

export interface AgentDto {
  name: string;
  type: string;
}

export interface RunnerDto {
  name: string;
  type: string;
  host: string;
  slots: number;
  labels: string[];
  busy: number;
  state: 'online' | 'offline';
  lastSeenAt: string | null;
  activeRuns: { runId: string; taskId: number; step: string }[];
  power: { state: RunnerPowerState; lastStartedAt: string | null; lastStoppedAt: string | null } | null;
  disk: { freePercent: number; low: boolean } | null;
}

export type CheckStatus = 'ok' | 'fail' | 'note' | 'unknown';

export interface RepoCheck {
  id:
    | 'token_valid'
    | 'token_access'
    | 'label_exists'
    | 'jira'
    | 'config_folder'
    | 'with_access'
    | 'secrets'
    | 'environment'
    | 'ci_read';
  title: string;
  status: CheckStatus;
  detail: string;
}

export interface RepositoryDto {
  repo: string;
  label: string;
  runsOn: string[];
  runners: string[];
  auth: string;
  authPresent: boolean;
  checks: RepoCheck[];
  environmentCheck: EnvironmentCheckReport | null;
  onboarding: OnboardingReport | null;
  checkedAt: string | null;
  lastPollAt: string | null;
  lastPollError: string | null;
}

export interface UiConfigDto {
  publicUrl: string;
  docsUrl: string | null;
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

export interface TimeStats {
  count: number;
  medianMs: number | null;
  maxMs: number | null;
}

export interface ReportTaskRef {
  taskId: number;
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
  title: string;
}

export interface LeadTimeRow extends ReportTaskRef {
  prNumber: number | null;
  prUrl: string | null;
  mergedAt: string;
  leadMs: number;
  toPrMs: number | null;
  prWaitMs: number | null;
}

export const LEAD_STAGES = ['queue', 'spec', 'code', 'spec_review', 'blocked', 'pr_review'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_STAGE_TITLES: Record<LeadStage, string> = {
  queue: 'Queue',
  spec: 'Spec',
  code: 'Code, review, QA & CI',
  spec_review: 'Spec review',
  blocked: 'Blocked',
  pr_review: 'PR review',
};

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

export const FIX_ROUND_CAUSES = ['review_qa', 'check'] as const;
export type FixRoundCause = (typeof FIX_ROUND_CAUSES)[number];

export const FIX_ROUND_CAUSE_TITLES: Record<FixRoundCause, string> = {
  review_qa: 'Review or QA',
  check: 'Failed check',
};

export const PR_ROUND_KINDS = ['code', 'spec', 'reply', 'conflict', 'fix_check', 'none'] as const;
export type PrRoundKind = (typeof PR_ROUND_KINDS)[number];

export const PR_ROUND_KIND_TITLES: Record<PrRoundKind, string> = {
  code: 'Code',
  spec: 'Spec',
  reply: 'Reply only',
  conflict: 'Conflict',
  fix_check: 'Failed check',
  none: 'No route',
};

export interface CountStats {
  tasks: number;
  mean: number | null;
  median: number | null;
  max: number | null;
}

export interface FlowReportDto {
  repo: string | null;
  from: string;
  to: string;
  fromText: string;
  stateLogSince: string | null;
  leadTime: {
    stats: TimeStats;
    toPr: TimeStats;
    prWait: TimeStats;
    closedUnmerged: number;
    openPrs: number;
    slowest: LeadTimeRow[];
    trend: { bucketDays: number; points: LeadTrendPoint[] };
    stages: { tasks: number; totalMs: Record<LeadStage, number> };
  };
  automation: {
    specApprovals: Record<SpecApprovalKind | 'unknown', number>;
    prRounds: { median: number | null; max: number | null; tasksWithRounds: number };
  };
  specReview: {
    stats: TimeStats;
    waitingNow: number;
    longestWaitMs: number | null;
  };
  rework: {
    totals: Record<ReworkCause, number>;
    tasksWithSpecRuns: number;
    tasksWithRework: number;
  };
  cost: {
    spendUsd: number;
    perMergedPr: { medianUsd: number | null; maxUsd: number | null; totalUsd: number };
  };
  reworkPerTask: {
    base: number;
    tasksWithLog: number;
    specIterations: CountStats & { firstRun: number };
    specReturns: CountStats & { tasksWithReturns: number };
    fixRounds: CountStats & {
      tasksWithRounds: number;
      byCause: Record<FixRoundCause, number>;
    };
    prRounds: CountStats & {
      tasksWithRounds: number;
      byKind: Record<PrRoundKind, number>;
    };
    noRework: number;
  };
}

export type OkDto = { ok: true };

export interface NewCommentRequest {
  version: number;
  blockId: string;
  body: string;
  bodyOriginal?: string;
  lang?: string;
  translated?: boolean;
}

export interface TranslateCommentRequest {
  text: string;
  lang: string;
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
  translations: Record<string, string>;
}

export const EPIC_ACTIONS = ['skip', 'restart', 'retry_sync', 'resolve_sync', 'replan'] as const;
export type EpicAction = (typeof EPIC_ACTIONS)[number];

export interface ApiTokenDto {
  id: string;
  name: string;
  prefix: string;
  repos: string[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  expired: boolean;
}

export interface ApiTokenListDto {
  tokens: ApiTokenDto[];
  dayChoices: number[];
  maxPerUser: number;
  neverExpires: boolean;
}

export interface ProfileDto {
  email: string | null;
  defaultEmail: string | null;
  repos: string[];
  viewableRepos: string[];
  emailEnabled: boolean;
}

export interface NewApiTokenDto extends ApiTokenDto {
  token: string;
}

export interface AdminApiTokenDto extends ApiTokenDto {
  owner: { providerId: string; sub: string; name: string };
}

export interface RepoChecksDto {
  repo: string;
  checkedAt: string | null;
  checks: RepoCheck[];
  environmentCheck: EnvironmentCheckReport | null;
}

export interface RunLogDto {
  runId: string;
  taskId: number;
  role: StepRole;
  finished: boolean;
  lines: string[];
  omitted?: number;
}

export interface BaselineDto {
  passed: boolean;
  findings: Finding[];
  logTail: string[];
  seconds: number;
  checkedAt: string;
}

export interface TaskFailureDto {
  taskId: number;
  repo: string;
  state: TaskState;
  failed: boolean;
  step: string | null;
  error: string | null;
  attention: AttentionDto | null;
  failedRun: { id: string; role: StepRole; error: string | null } | null;
  findings: (Finding & { runId: string })[];
  baseSha: string | null;
  baseline: BaselineDto | null;
}
