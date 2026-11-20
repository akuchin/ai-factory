import type {
  BaseStepInput,
  CodeStepResult,
  CodeStepInput,
  SpecStepInput,
  SpecStepResult,
  StepResult,
  TriageStepResult,
} from '../../src/temporal/deps';

/** A test reads the field of any role: it knows the role from the step that it starts. */
export type AnyStepInput = BaseStepInput &
  Pick<SpecStepInput, 'specMode'> &
  Pick<CodeStepInput, 'instruction' | 'check' | 'prReview' | 'mergeBase'>;
export type AnyStepResult = StepResult &
  Partial<SpecStepResult & CodeStepResult & TriageStepResult> & { planStories?: number };
