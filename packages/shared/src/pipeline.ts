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
/** The level of a step with no level, for example a step of a task from before the levels. */
export const DEFAULT_MODEL_TIER: ModelTier = 'base';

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
  model: ModelTier;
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
   * A task from before the triage has no value. The workflow then uses defaultTriageStep().
   */
  triage?: PipelineStep;
  /** The splitter of an epic. A task from before the epics has no value. The workflow then uses defaultPlanStep(). */
  plan?: PipelineStep;
  /** A task from before the epics has no value. */
  epic?: EpicSettings;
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
}

export const STORY_PR_MODES = ['on_problem', 'always'] as const;
export type StoryPrMode = (typeof STORY_PR_MODES)[number];

export const DEFAULT_EPIC_SETTINGS: EpicSettings = {
  maxParallelStories: 2,
  storySpecApproval: 'auto',
  maxConflictRounds: 2,
  storyPr: 'on_problem',
  autoSplit: false,
};

export const DEFAULT_SPEC_PATH = 'docs/specs/{issue}-{slug}.md';

/**
 * For a repository with no pipeline.yaml. docs/PIPELINE.md shows these values. Update it when you change them.
 */
export function defaultPipeline(agent: string): Pipeline {
  return {
    spec: {
      name: 'spec',
      role: 'spec',
      agent,
      model: 'strong',
      state: 'spec_running',
      maxSeconds: 1800,
      maxCostUsd: 2,
    },
    code: { name: 'code', role: 'code', agent, model: 'base', state: 'coding', maxSeconds: 3600, maxCostUsd: 5 },
    checks: [
      { name: 'review', role: 'review', agent, model: 'base', state: 'reviewing', maxSeconds: 1800, maxCostUsd: 2 },
      { name: 'qa', role: 'qa', agent, model: 'base', state: 'reviewing', maxSeconds: 1800, maxCostUsd: 2 },
    ],
    triage: defaultTriageStep(agent),
    plan: defaultPlanStep(agent),
    epic: { ...DEFAULT_EPIC_SETTINGS },
    maxFixRounds: 3,
    specApproval: 'manual',
    questionTimeoutMinutes: DEFAULT_QUESTION_TIMEOUT_MINUTES,
    specPath: DEFAULT_SPEC_PATH,
    maxSpecChanges: DEFAULT_MAX_SPEC_CHANGES,
    maxPrRounds: DEFAULT_MAX_PR_ROUNDS,
    prClosedDays: DEFAULT_PR_CLOSED_DAYS,
    check: null,
    prepare: null,
    source: 'default',
  };
}

export function defaultTriageStep(agent: string): PipelineStep {
  return { name: 'triage', role: 'triage', agent, model: 'light', state: 'coding', maxSeconds: 600, maxCostUsd: 0.5 };
}

export function defaultPlanStep(agent: string): PipelineStep {
  return { name: 'plan', role: 'plan', agent, model: 'strong', state: 'spec_running', maxSeconds: 1800, maxCostUsd: 3 };
}

export const PROTECTED_DIRS = ['.ai-factory/', '.github/workflows/'] as const;

export const DEFAULT_MAX_SPEC_CHANGES = 3;

export const DEFAULT_QUESTION_TIMEOUT_MINUTES = 180;

export const DEFAULT_MAX_PR_ROUNDS = 3;

export const DEFAULT_PR_CLOSED_DAYS = 14;
