import type { TaskState } from './states';

export type StepRole = 'spec' | 'code' | 'review' | 'qa' | 'triage' | 'plan';

export const writesSpec = (role: StepRole | 'onboarding') => role === 'spec' || role === 'plan';

export const MODEL_TIERS = ['x-strong', 'strong', 'base', 'light'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
export const SPEC_APPROVAL_MODES = ['manual', 'auto', 'questions'] as const;
type SpecApprovalMode = (typeof SPEC_APPROVAL_MODES)[number];

export interface PipelineStep {
  name: string;
  role: StepRole;
  agent: string;
  model?: ModelTier;
  state: TaskState;
  maxSeconds: number;
  maxCostUsd: number;
  instructions?: string;
  extraInstructions?: string;
  secrets?: string[];
  mcp?: string[];
}

export interface PipelineCheck {
  script: string;
  source: string;
  sha?: string;
  maxSeconds: number;
}

export const scriptRef = (c: Pick<PipelineCheck, 'source' | 'sha'>) => (c.sha ? `${c.source}@${c.sha}` : c.source);

export interface Pipeline {
  spec: PipelineStep;
  code: PipelineStep;
  checks: PipelineStep[];
  triage?: PipelineStep;
  plan?: PipelineStep;
  epic?: Partial<EpicSettings>;
  maxFixRounds: number;
  specApproval: SpecApprovalMode;
  questionTimeoutMinutes?: number;
  specPath: string;
  commitSpec?: boolean;
  baselineCheck?: boolean;
  withSelection?: WithSelection;
  history?: HistoryMode;
  maxSpecChanges: number;
  maxPrRounds?: number;
  prClosedDays?: number;
  maxConflictRounds?: number;
  prConflict?: PrConflictMode;
  prChecks?: PrChecksMode;
  maxCiRounds?: number;
  prChecksIgnore?: string[];
  prChecksTimeoutMinutes?: number;
  prChecksNoCheckMinutes?: number;
  check: PipelineCheck | null;
  prepare: PipelineCheck | null;
  source: string;
}

export interface EpicSettings {
  maxParallelStories: number;
  storySpecApproval: SpecApprovalMode;
  maxConflictRounds: number;
  storyPr: StoryPrMode;
  autoSplit: boolean;
  commitStorySpecs: boolean;
  planApproval: SpecApprovalMode;
}

export const WITH_SELECTIONS = ['all', 'spec'] as const;
export type WithSelection = (typeof WITH_SELECTIONS)[number];
export const HISTORY_MODES = ['full', 'shallow'] as const;
export type HistoryMode = (typeof HISTORY_MODES)[number];

export const PR_CONFLICT_MODES = ['button', 'auto'] as const;
type PrConflictMode = (typeof PR_CONFLICT_MODES)[number];

export const PR_CHECKS_MODES = ['off', 'button', 'auto'] as const;
export type PrChecksMode = (typeof PR_CHECKS_MODES)[number];

export const STORY_PR_MODES = ['on_problem', 'always'] as const;
type StoryPrMode = (typeof STORY_PR_MODES)[number];

export const LEGACY_PIPELINE = {
  model: 'base' as ModelTier,
  questionTimeoutMinutes: 180,
  maxSpecChanges: 3,
  maxPrRounds: 3,
  prClosedDays: 14,
  epic: {
    maxParallelStories: 3,
    storySpecApproval: 'auto',
    maxConflictRounds: 2,
    storyPr: 'on_problem',
    autoSplit: true,
  } as Omit<EpicSettings, 'commitStorySpecs' | 'planApproval'>,
  triage: (agent: string): PipelineStep => ({
    name: 'triage',
    role: 'triage',
    agent,
    model: 'light',
    state: 'coding',
    maxSeconds: 600,
    maxCostUsd: 0.5,
  }),
  plan: (agent: string): PipelineStep => ({
    name: 'plan',
    role: 'plan',
    agent,
    model: 'strong',
    state: 'spec_running',
    maxSeconds: 1800,
    maxCostUsd: 3,
  }),
} as const;

export type ResolvedStep = PipelineStep & { model: ModelTier };

export interface ResolvedPipeline
  extends Omit<
    Pipeline,
    | 'spec'
    | 'code'
    | 'checks'
    | 'triage'
    | 'plan'
    | 'epic'
    | 'questionTimeoutMinutes'
    | 'maxPrRounds'
    | 'prClosedDays'
    | 'maxConflictRounds'
    | 'prChecks'
    | 'maxCiRounds'
    | 'prChecksIgnore'
    | 'prChecksTimeoutMinutes'
    | 'prChecksNoCheckMinutes'
    | 'commitSpec'
    | 'baselineCheck'
    | 'withSelection'
    | 'history'
  > {
  spec: ResolvedStep;
  code: ResolvedStep;
  checks: ResolvedStep[];
  triage: ResolvedStep;
  plan: ResolvedStep;
  epic: EpicSettings;
  questionTimeoutMinutes: number;
  maxPrRounds: number;
  prClosedDays: number;
  maxConflictRounds: number;
  prChecks: PrChecksMode;
  maxCiRounds: number;
  prChecksIgnore: string[];
  prChecksTimeoutMinutes: number;
  prChecksNoCheckMinutes: number;
  commitSpec: boolean;
  baselineCheck: boolean;
  withSelection: WithSelection;
  history: HistoryMode;
}

export const resolveStep = (s: PipelineStep): ResolvedStep => ({ ...s, model: s.model ?? LEGACY_PIPELINE.model });

export function resolvePipeline(p: Pipeline): ResolvedPipeline {
  return {
    ...p,
    spec: resolveStep(p.spec),
    code: resolveStep(p.code),
    checks: p.checks.map(resolveStep),
    triage: resolveStep(p.triage ?? LEGACY_PIPELINE.triage(p.code.agent)),
    plan: resolveStep(p.plan ?? LEGACY_PIPELINE.plan(p.spec.agent)),
    epic: {
      ...LEGACY_PIPELINE.epic,
      autoSplit: false,
      commitStorySpecs: true,
      planApproval: 'manual',
      ...p.epic,
    },
    questionTimeoutMinutes: p.questionTimeoutMinutes ?? LEGACY_PIPELINE.questionTimeoutMinutes,
    maxPrRounds: p.maxPrRounds ?? LEGACY_PIPELINE.maxPrRounds,
    prClosedDays: p.prClosedDays ?? LEGACY_PIPELINE.prClosedDays,
    commitSpec: p.commitSpec ?? true,
    baselineCheck: p.baselineCheck ?? false,
    withSelection: p.withSelection ?? 'all',
    history: p.history ?? 'full',
    maxConflictRounds: p.maxConflictRounds ?? LEGACY_PIPELINE.epic.maxConflictRounds,
    prChecks: p.prChecks ?? 'off',
    maxCiRounds: p.maxCiRounds ?? 0,
    prChecksIgnore: p.prChecksIgnore ?? [],
    prChecksTimeoutMinutes: p.prChecksTimeoutMinutes ?? 60,
    prChecksNoCheckMinutes: p.prChecksNoCheckMinutes ?? 5,
  };
}

export const PROTECTED_DIRS = ['.ai-factory/', '.github/workflows/'] as const;

export const MAX_SETUP_MINUTES = 60;
export const MAX_IMAGE_BUILD_MINUTES = 120;

export const BASELINE_STEP = 'baseline';

export const RUN_KINDS = ['agent', 'sync', 'baseline'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const isRunOfTask = (run: { kind: RunKind }, taskStep: string | null | undefined): boolean =>
  run.kind !== 'baseline' || taskStep === BASELINE_STEP;
