import type { Finding, PipelineCheck, PrRoute, ResolvedStep, RunOutcome } from '@ai-factory/shared';

interface StepResultBase {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
  neededRepos?: string[];
}

export interface SpecStepResult extends StepResultBase {
  specVersion?: number;
  mermaidErrors?: number;
  openQuestions?: number | null;
}

export interface PlanStepResult extends SpecStepResult {
  planStories?: number;
}

export interface CodeStepResult extends StepResultBase {
  checkFailed?: boolean;
  noCommits?: boolean;
  tips?: Record<string, string>;
}

export interface TriageStepResult extends StepResultBase {
  prRoute?: PrRoute;
}

type CheckStepResult = StepResultBase;

export type StepResult = SpecStepResult | PlanStepResult | CodeStepResult | TriageStepResult | CheckStepResult;

export type SpecMode = 'new' | 'revise' | 'problem' | 'pr_feedback' | 'replan' | 'split';

export interface BaseStepInput {
  taskId: number;
  step: ResolvedStep;
  round: number;
  prRound?: number;
  findings: Finding[];
}

export interface SpecStepInput extends BaseStepInput {
  specMode?: SpecMode;
}

export interface PlanStepInput extends SpecStepInput {
  instruction?: string;
}

export interface CodeStepInput extends BaseStepInput {
  instruction?: string | null;
  check?: PipelineCheck | null;
  prReview?: boolean;
  mergeBase?: boolean;
  scriptsNote?: string | null;
}

export type StepInput = SpecStepInput | PlanStepInput | CodeStepInput | BaseStepInput;
