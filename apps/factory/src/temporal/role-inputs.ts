import type { StepRole } from '@ai-factory/shared';
import { isCodeInput, isSpecInput } from './step-roles';
import type { SpecMode, StepInput } from './step-types';

type Rule = (input: StepInput) => boolean;

interface RoleInputs {
  spec: Rule;
  problem: Rule;
  specBase: Rule;
  check: Rule;
  prepare: Rule;
  prReview: Rule;
  prTests: Rule;
  ciFailures: Rule;
  epic: Rule;
}

export const specModeOf = (input: StepInput): SpecMode | undefined => (isSpecInput(input) ? input.specMode : undefined);

const always: Rule = () => true;
const never: Rule = () => false;
const inMode =
  (mode: SpecMode): Rule =>
  (input) =>
    (specModeOf(input) ?? 'new') === mode;
const notInMode =
  (mode: SpecMode): Rule =>
  (input) =>
    !inMode(mode)(input);
const withPrReview: Rule = (input) => isCodeInput(input) && !!input.prReview;

export const ROLE_INPUTS: Record<StepRole, RoleInputs> = {
  spec: {
    spec: notInMode('new'),
    problem: inMode('problem'),
    specBase: always,
    check: never,
    prepare: always,
    prReview: inMode('pr_feedback'),
    prTests: never,
    ciFailures: never,
    epic: always,
  },
  plan: {
    spec: notInMode('new'),
    problem: never,
    specBase: always,
    check: never,
    prepare: never,
    prReview: never,
    prTests: never,
    ciFailures: never,
    epic: always,
  },
  code: {
    spec: always,
    problem: never,
    specBase: never,
    check: always,
    prepare: always,
    prReview: withPrReview,
    prTests: never,
    ciFailures: always,
    epic: always,
  },
  review: {
    spec: always,
    problem: never,
    specBase: never,
    check: never,
    prepare: always,
    prReview: never,
    prTests: never,
    ciFailures: never,
    epic: always,
  },
  qa: {
    spec: always,
    problem: never,
    specBase: never,
    check: never,
    prepare: always,
    prReview: never,
    prTests: always,
    ciFailures: never,
    epic: always,
  },
  triage: {
    spec: always,
    problem: never,
    specBase: never,
    check: never,
    prepare: never,
    prReview: always,
    prTests: never,
    ciFailures: always,
    epic: never,
  },
};
