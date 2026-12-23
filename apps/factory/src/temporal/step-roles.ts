import type { Finding, PipelineCheck, PrRoute, ResolvedStep } from '@ai-factory/shared';
import type {
  BaseStepInput,
  CodeStepInput,
  CodeStepResult,
  PlanStepInput,
  PlanStepResult,
  SpecMode,
  SpecStepInput,
  SpecStepResult,
  StepInput,
  TriageStepResult,
} from './step-types';

interface Common {
  taskId: number;
  step: ResolvedStep;
  round: number;
  prRound: number;
}

const head = (c: Common, findings: Finding[]): BaseStepInput => ({
  taskId: c.taskId,
  step: c.step,
  round: c.round,
  ...(c.prRound ? { prRound: c.prRound } : {}),
  findings,
});

export const baseInput = (c: Common): BaseStepInput => head(c, []);

export const specInput = (c: Common, specMode: SpecMode): SpecStepInput => ({ ...head(c, []), specMode });

export const planInput = (c: Common, specMode: SpecMode, instruction: string | null | undefined): PlanStepInput => ({
  ...head(c, []),
  specMode,
  ...(instruction ? { instruction } : {}),
});

export const codeInput = (
  c: Common,
  x: {
    findings: Finding[];
    instruction: string | null;
    check: PipelineCheck | null;
    prReview: boolean;
    mergeBase: boolean;
    scriptsNote?: string | null;
  },
): CodeStepInput => ({
  ...head(c, x.findings),
  instruction: x.instruction,
  check: x.check,
  ...(x.prReview ? { prReview: true } : {}),
  ...(x.mergeBase ? { mergeBase: true } : {}),
  ...(x.scriptsNote ? { scriptsNote: x.scriptsNote } : {}),
});

export const isSpecInput = (i: StepInput): i is SpecStepInput => i.step.role === 'spec' || i.step.role === 'plan';
export const isPlanInput = (i: StepInput): i is PlanStepInput => i.step.role === 'plan';
export const isCodeInput = (i: StepInput): i is CodeStepInput => i.step.role === 'code';

export type SpecRun = Omit<SpecStepResult, 'specVersion' | 'mermaidErrors' | 'openQuestions'> & {
  specVersion: number;
  mermaidErrors: number;
  openQuestions: number | null;
};
type PlanRun = SpecRun & { planStories: number };
type CodeRun = Omit<CodeStepResult, 'checkFailed'> & { checkFailed: boolean };
type TriageRun = Omit<TriageStepResult, 'prRoute'> & { prRoute: PrRoute };

export const readSpec = (r: SpecStepResult): SpecRun => ({
  ...r,
  specVersion: r.specVersion ?? 0,
  mermaidErrors: r.mermaidErrors ?? 0,
  openQuestions: r.openQuestions ?? null,
});

export const readPlan = (r: PlanStepResult): PlanRun => ({ ...readSpec(r), planStories: r.planStories ?? 1 });

export const readCode = (r: CodeStepResult): CodeRun => ({ ...r, checkFailed: r.checkFailed ?? false });

export const readTriage = (r: TriageStepResult): TriageRun => ({ ...r, prRoute: r.prRoute ?? 'code' });
