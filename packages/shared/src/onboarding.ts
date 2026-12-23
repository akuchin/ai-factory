import type { EnvironmentCheckStep } from './environment-check';
import type { Usage } from './events';

export type OnboardingState = 'running' | 'passed' | 'unresolved' | 'error';

export type OnboardingPhase = 'agent' | 'commit' | 'smoke' | 'pr';

export interface OnboardingNote {
  title: string;
  detail: string;
}

export interface OnboardingRound {
  round: number;
  result: 'passed' | 'failed' | 'invalid' | 'error';
  sha: string | null;
  steps: EnvironmentCheckStep[];
  errors: string[];
}

export interface OnboardingCommand {
  command: string;
  ok: boolean | null;
}

export interface OnboardingReport {
  repo: string;
  state: OnboardingState;
  phase: OnboardingPhase;
  round: number;
  maxRounds: number;
  startedAt: string;
  finishedAt: string | null;
  rounds: OnboardingRound[];
  problems: OnboardingNote[];
  decisions: OnboardingNote[];
  commands: OnboardingCommand[];
  usage: Usage;
  pr: { number: number; url: string; draft: boolean } | null;
  error: string | null;
}
