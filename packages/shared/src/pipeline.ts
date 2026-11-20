import type { TaskState } from './states';

export type StepRole = 'spec' | 'code' | 'review' | 'qa' | 'triage' | 'plan';

/** The plan step of an epic writes a spec version too: the plan. The spec review works for both. */
export const writesSpec = (role: StepRole) => role === 'spec' || role === 'plan';

/**
 * The model level of a step. The pipeline names a level, not a model, so a change of the agent
 * does not change the pipeline. factory.yaml gives the model of each level for each agent.
 */
export const MODEL_TIERS = ['x-strong', 'strong', 'base', 'light'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
/**
 * "auto" approves each spec version with no person.
 * "questions" approves a spec version with no open questions. With questions, it waits for the answers
 * until questionTimeoutMinutes.
 */
export const SPEC_APPROVAL_MODES = ['manual', 'auto', 'questions'] as const;
export type SpecApprovalMode = (typeof SPEC_APPROVAL_MODES)[number];

export interface PipelineStep {
  /** Unique in the pipeline. */
  name: string;
  role: StepRole;
  /** The agent ID, for example "simulated", "claude-code", or "copilot-cli". */
  agent: string;
  /** A saved step of a task from before the model levels has no value. resolveStep() sets it. */
  model?: ModelTier;
  /** The task state while the step runs. */
  state: TaskState;
  maxSeconds: number;
  maxCostUsd: number;
  /** Replaces the role text of the factory prompt. The contract part stays. */
  instructions?: string;
  /** The factory adds this text at the end of the prompt. */
  extraInstructions?: string;
  /**
   * The names of the project secrets that the step needs. The environment of the repository in factory.yaml
   * must grant them. Empty: the step gets no project secrets. The spec step never gets them.
   */
  secrets?: string[];
}

/**
 * A script of the project: the check after each successful code run, or the preparation before each run.
 */
export interface PipelineCheck {
  /** The text of the script from the default branch. The factory runs this copy, not the file in the task branch. */
  script: string;
  /** Where the script came from, for example ".ai-factory/check.sh" or "command". */
  source: string;
  maxSeconds: number;
}

/**
 * The pipeline that the workflow follows.
 * An activity reads it from .ai-factory/pipeline.yaml at the start, so the workflow stays deterministic.
 */
export interface Pipeline {
  spec: PipelineStep;
  code: PipelineStep;
  /** These steps run at the same time after each code step. */
  checks: PipelineStep[];
  /**
   * It classifies the remarks of a "Request changes" review before a PR round.
   * A task from before the triage has no value. resolvePipeline() then sets LEGACY_PIPELINE.triage().
   */
  triage?: PipelineStep;
  /** The splitter of an epic. A task from before the epics has no value. resolvePipeline() then sets LEGACY_PIPELINE.plan(). */
  plan?: PipelineStep;
  /** A task from before the epics has no value. The first epic version saved only some fields. */
  epic?: Partial<EpicSettings>;
  maxFixRounds: number;
  specApproval: SpecApprovalMode;
  /**
   * "questions" mode: after this time with no answer, the factory takes the recommended options and approves the spec.
   * 0: wait with no limit. A task from before this setting has no value.
   */
  questionTimeoutMinutes?: number;
  /** The path of the approved spec in the task branch. {issue} and {slug} are replaced. */
  specPath: string;
  /** The maximum number of returns to "needs_spec_change" with a new spec. */
  maxSpecChanges: number;
  /** The maximum number of rework rounds after a "Request changes" review of the PR. A task from before has no value. */
  maxPrRounds?: number;
  /** After a close with no merge, the task waits this number of days for a reopen. A task from before has no value. */
  prClosedDays?: number;
  /** The conflict rounds before the push of a usual task. A task from before has no value. */
  maxConflictRounds?: number;
  /** A task from before has no value. The workflow and the dashboard treat each value other than "auto" as "button". */
  prConflict?: PrConflictMode;
  check: PipelineCheck | null;
  /**
   * The preparation of the workspace. The factory runs it in each run after the repositories are ready
   * and before the agent starts. It uses the time limit of the step.
   */
  prepare: PipelineCheck | null;
  /** "default" or ".ai-factory/pipeline.yaml@<commit>". */
  source: string;
}

export interface EpicSettings {
  maxParallelStories: number;
  /** The spec approval of each story. The person approves the plan, so the default is "auto". */
  storySpecApproval: SpecApprovalMode;
  /** The code runs that resolve a merge conflict of a story PR with the epic branch, before the story fails. */
  maxConflictRounds: number;
  /**
   * "on_problem": the factory merges a story branch into the epic branch with no PR, and opens a PR only when a
   * person must decide (open blocking findings). "always": each story has a PR.
   */
  storyPr: StoryPrMode;
  /**
   * true: a task with the task label first runs the plan step. One story: the task continues as usual.
   * More stories: the task becomes an epic.
   */
  autoSplit: boolean;
  /** false: only the plan of the epic goes to the repository. A story spec stays in the database. */
  commitStorySpecs: boolean;
}

export const PR_CONFLICT_MODES = ['button', 'auto'] as const;
export type PrConflictMode = (typeof PR_CONFLICT_MODES)[number];

export const STORY_PR_MODES = ['on_problem', 'always'] as const;
export type StoryPrMode = (typeof STORY_PR_MODES)[number];

/**
 * The values for a task with a saved pipeline from before a setting. The workflow cannot read the configuration:
 * a replay must give the same result. Do not change these values. The defaults of new tasks are in
 * apps/factory/factory.defaults.yaml.
 */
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
  } as Omit<EpicSettings, 'commitStorySpecs'>,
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
}

export const resolveStep = (s: PipelineStep): ResolvedStep => ({ ...s, model: s.model ?? LEGACY_PIPELINE.model });

/** Pure: the workflow calls it, and a replay must give the same result. */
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
      // The workflow did not split a task with no autoSplit value, so the old table value (true) does not apply.
      autoSplit: false,
      // A task from before the setting committed each story spec.
      commitStorySpecs: true,
      ...p.epic,
    },
    questionTimeoutMinutes: p.questionTimeoutMinutes ?? LEGACY_PIPELINE.questionTimeoutMinutes,
    maxPrRounds: p.maxPrRounds ?? LEGACY_PIPELINE.maxPrRounds,
    prClosedDays: p.prClosedDays ?? LEGACY_PIPELINE.prClosedDays,
    maxConflictRounds: p.maxConflictRounds ?? LEGACY_PIPELINE.epic.maxConflictRounds,
  };
}

export const PROTECTED_DIRS = ['.ai-factory/', '.github/workflows/'] as const;
